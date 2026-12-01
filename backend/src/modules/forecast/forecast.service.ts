import { stampTaskChanges } from '../../common/task-changes/stamp';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { RealtimeService } from '../realtime/realtime.service';
import { VelocityRepository } from '../velocity/velocity.repository';
import { computeForecast, computeOverload } from './forecast.calculator';
import { ForecastRepository } from './forecast.repository';
import { IntegrationOutboxService } from '../integrations/outbox/integration-outbox.service';
import { NotificationCenter } from '../notifications/center.service';

const DAY_MS = 86_400_000;

@Injectable()
export class ForecastService {
  constructor(
    private readonly repo: ForecastRepository,
    private readonly velocity: VelocityRepository,
    private readonly realtime: RealtimeService,
    private readonly outbox: IntegrationOutboxService,
    private readonly center: NotificationCenter,
  ) {}

  /** Детерминированный пересчёт прогноза/риска задачи + эмиссия task.risk_changed (internal). */
  async recomputeTask(tenantId: string, taskId: string) {
    const task = await this.repo.getTask(tenantId, taskId);
    if (!task) return null;

    // без исполнителя или работа уже сдана (тестирование, проверка, готово) — риска срыва нет (21.10)
    if (!task.assignee_id || (task.stage && task.stage !== 'work')) {
      await this.repo.writeForecast(tenantId, taskId, null, null, 'green');
      return { taskId, predictedFinish: null, riskPct: null, level: 'green' as const };
    }

    const estimate = Number(task.estimate_hours ?? 0);
    const queueAhead = await this.velocity.openQueueHours(tenantId, task.assignee_id, taskId);
    const weekly = Number((await this.velocity.weeklyCapacity(tenantId, task.assignee_id))?.weekly_capacity_hours ?? 40);
    const now = new Date();
    const absenceDaysAhead = await this.velocity.absenceDays(tenantId, task.assignee_id, now, new Date(now.getTime() + 30 * DAY_MS));

    const f = computeForecast({
      estimateHours: estimate,
      queueAheadHours: queueAhead,
      weeklyCapacityHours: weekly,
      absenceDaysAhead,
      deadline: task.deadline_at ? new Date(task.deadline_at) : null,
      now,
    });

    await this.repo.writeForecast(tenantId, taskId, f.predictedFinish, f.riskPct, f.level);
    this.realtime.emitInternal(tenantId, task.project_id, 'task.risk_changed', {
      id: taskId,
      project_id: task.project_id,
      predicted_finish_at: f.predictedFinish,
      risk_pct: f.riskPct,
      risk_level: f.level,
    });
    return { taskId, predictedFinish: f.predictedFinish, riskPct: f.riskPct, level: f.level };
  }

  /** Назначение с синхронным guard перегруза (Шаг 4.3). */
  async assign(tenantId: string, taskId: string, assigneeId: string, actorId: string, confirmOverload: boolean) {
    const task = await this.repo.getTask(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    if (String(task.assignee_id ?? '') !== String(assigneeId)) {
      const u = await this.repo.userActive(tenantId, assigneeId);
      if (!u) throw AppException.validation('Исполнитель не найден в организации');
      if (!u.is_active) throw AppException.validation(`${u.full_name} отключён(а) в команде — выберите другого исполнителя`);
    }

    const estimate = Number(task.estimate_hours ?? 0);
    const currentQueue = await this.velocity.openQueueHours(tenantId, assigneeId, taskId);
    const weekly = Number((await this.velocity.weeklyCapacity(tenantId, assigneeId))?.weekly_capacity_hours ?? 40);
    const now = new Date();
    const absence = await this.velocity.absenceDays(tenantId, assigneeId, now, new Date(now.getTime() + 30 * DAY_MS));
    const threshold = await this.repo.tenantRiskThreshold(tenantId);

    const f = computeForecast({
      estimateHours: estimate,
      queueAheadHours: currentQueue,
      weeklyCapacityHours: weekly,
      absenceDaysAhead: absence,
      deadline: task.deadline_at ? new Date(task.deadline_at) : null,
      now,
    });
    const overload = computeOverload({
      currentQueueHours: currentQueue,
      newEstimateHours: estimate,
      weeklyCapacityHours: weekly,
      riskPct: f.riskPct,
      threshold,
    });

    if (overload.warn && !confirmOverload) {
      this.realtime.emitInternal(tenantId, task.project_id, 'overload.warned', {
        taskId,
        assigneeId,
        riskPct: f.riskPct,
        projectedHours: overload.projectedHours,
        capacityHours: overload.capacityHours,
      });
      return {
        assigned: false,
        warning: true,
        riskPct: f.riskPct,
        riskLevel: f.level,
        projectedHours: overload.projectedHours,
        capacityHours: overload.capacityHours,
        reasons: overload.reasons,
        hint: 'передайте confirm_overload=true для принудительного назначения',
      };
    }

    await this.repo.assign(tenantId, taskId, assigneeId);
    // новый исполнитель узнаёт из центра, прежний — что задачу передали (#4655)
    if (String(task.assignee_id ?? '') !== String(assigneeId)) {
      // 01.12 (#5120 п. 3): смена исполнителя раньше не попадала в «Историю» задачи
      const [was, now] = await Promise.all([
        task.assignee_id ? this.repo.userActive(tenantId, String(task.assignee_id)) : null,
        this.repo.userActive(tenantId, assigneeId),
      ]);
      await this.repo.logActivity(tenantId, taskId, actorId, 'assignee_changed', {
        from: task.assignee_id ? String(task.assignee_id) : null, fromName: was?.full_name ?? null,
        to: String(assigneeId), toName: now?.full_name ?? null, overloadConfirmed: overload.warn && confirmOverload,
      }).catch(() => undefined);
      void this.center.task({
        tenantId, taskId: String(taskId), kind: 'assignee', actorId, targets: [String(assigneeId)],
        previous: task.assignee_id ? String(task.assignee_id) : null, suffix: `a${assigneeId}:${Date.now()}`,
      });
    }
    await stampTaskChanges(this.repo.dbHandle, tenantId, taskId, actorId, 'MANUAL').catch(() => undefined);
    await this.repo.auditAssignment({
      tenantId,
      taskId,
      assigneeId,
      actorId,
      riskPct: f.riskPct,
      overloadConfirmed: overload.warn && confirmOverload,
    });
    await this.outbox.enqueueForTask(tenantId, taskId, 'task.update'); // исполнитель → во внешнюю систему
    const fc = await this.recomputeTask(tenantId, taskId);
    return { assigned: true, warning: false, overloadConfirmed: overload.warn && confirmOverload, forecast: fc };
  }

  async getForecast(tenantId: string, taskId: string, role: string) {
    const task = await this.repo.getTask(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    const isClient = role === 'client';
    // client видит честную дату и цвет, но НЕ risk_pct/внутренние метрики (фича №8/№9)
    return {
      taskId,
      predicted_finish_at: task.predicted_finish_at,
      risk_level: task.risk_level,
      ...(isClient ? {} : { risk_pct: task.risk_pct, deadline_at: task.deadline_at }),
    };
  }

  async setEstimateDeadline(
    tenantId: string, taskId: string,
    patch: { estimate?: number | null; deadline?: string | null },
    actorId: string | null = null,
  ) {
    // прежний срок — чтобы не звать участников, когда срок сохранили тем же
    const before = patch.deadline !== undefined ? await this.repo.getTask(tenantId, taskId) : null;
    const res = await this.repo.setEstimateDeadline(tenantId, taskId, patch);
    if (before && !sameMoment(before.deadline_at, patch.deadline ?? null)) {
      const deadline = patch.deadline ? new Date(patch.deadline).toISOString() : null;
      void this.center.task({
        tenantId, taskId: String(taskId), kind: 'deadline', actorId, suffix: `d${deadline ?? 'none'}:${Date.now()}`,
        details: { deadline },
      });
    }
    if (actorId) await stampTaskChanges(this.repo.dbHandle, tenantId, taskId, actorId, 'MANUAL').catch(() => undefined);
    // Снятый срок внешней системе тоже важен: там задача иначе останется просроченной.
    if (patch.deadline !== undefined) await this.outbox.enqueueForTask(tenantId, taskId, 'task.update');
    return res;
  }
}

/** Тот же ли это момент: строка из формы и дата из базы сравниваются по времени, а не по записи. */
function sameMoment(a: Date | string | null, b: string | null): boolean {
  if (!a || !b) return !a && !b;
  return new Date(a).getTime() === new Date(b).getTime();
}
