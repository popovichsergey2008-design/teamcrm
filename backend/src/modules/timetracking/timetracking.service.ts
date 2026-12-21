import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { RealtimeService } from '../realtime/realtime.service';
import { EconomicsProducer } from '../economics/economics.producer';
import { TimeEntry, TimeGroup, TimeLogRow, TimeTrackingRepository } from './timetracking.repository';
import { buildCsv, buildXlsx, Cell } from '../../common/files/xlsx';
import { FocusService } from '../focus/focus.service';

/** #5421: отрезок длиннее — почти наверняка забытый таймер; столько же таймер идёт до автоостановки. */
const LONG_SEC = 10 * 3600;

@Injectable()
export class TimeTrackingService {
  constructor(
    private readonly repo: TimeTrackingRepository,
    private readonly realtime: RealtimeService,
    private readonly economics: EconomicsProducer,
    private readonly focus: FocusService,
  ) {}

  async start(tenantId: string, userId: string, taskId: string) {
    const tp = await this.repo.taskProject(tenantId, taskId);
    if (!tp) throw AppException.notFound('Task not found');

    const { started, closed } = await this.repo.start(tenantId, userId, taskId);

    // Взял задачу в работу — статус в профиле ставится сам. По ТЗ это Zero-Click:
    // руками статус не меняет почти никто, и коллеги всё равно спрашивают «ты занят?».
    //
    // Ждём завершения, а не отпускаем в фон: интерфейс читает статус сразу после
    // старта таймера, и в гонке человек видел прежний статус — «нажал, а не встало».
    // Ошибку метод глотает сам, так что задержать старт таймера это не может.
    await this.focus.fromTaskStart(tenantId, userId, taskId, tp.title);

    // событие старта (нефинансовое) в комнату проекта
    this.realtime.emit(tenantId, tp.project_id, 'time.started', {
      taskId,
      userId,
      timeLogId: started.id,
      startedAt: started.timestamp_start,
    });

    // если закрылся предыдущий таймер на другой задаче — событие + пересчёт той задачи
    if (closed && closed.task_id !== taskId) {
      const prev = await this.repo.taskProject(tenantId, closed.task_id);
      if (prev) {
        this.realtime.emit(tenantId, prev.project_id, 'time.stopped', {
          taskId: closed.task_id,
          userId,
          timeLogId: closed.id,
        });
      }
      await this.enqueueRecompute(tenantId, closed.task_id);
    }
    return this.view(started);
  }

  async stop(tenantId: string, userId: string, taskId: string) {
    const stopped = await this.repo.stop(tenantId, userId, taskId);
    if (!stopped) throw AppException.notFound('No active timer for this task');

    const tp = await this.repo.taskProject(tenantId, taskId);
    if (tp) {
      this.realtime.emit(tenantId, tp.project_id, 'time.stopped', {
        taskId,
        userId,
        timeLogId: stopped.id,
        stoppedAt: stopped.timestamp_end,
      });
    }
    // работу остановили — статус «занят задачей» снимаем сразу, как и ставили
    await this.focus.fromTaskStop(tenantId, userId, taskId);

    // закрытие записи → пересчёт себестоимости (Шаг 2.1/2.2)
    await this.enqueueRecompute(tenantId, taskId);
    return this.view(stopped);
  }

  taskTime(tenantId: string, userId: string, taskId: string) {
    return this.repo.taskTime(tenantId, userId, taskId);
  }

  async active(tenantId: string, userId: string) {
    const row = await this.repo.activeTimer(tenantId, userId);
    return row ? this.view(row) : null;
  }

  // ── #5406: учёт времени ──

  /** Карточка: всего, по людям, план/факт, записи (свои; руководителю — все). */
  async taskDetail(u: { tenantId: string; userId: string; role: string }, taskId: string) {
    const base = await this.repo.taskTime(u.tenantId, u.userId, taskId);
    const d = await this.repo.taskTimeDetail(u.tenantId, taskId);
    const team = u.role === 'owner' || u.role === 'manager';
    const totalSec = d.byUser.reduce((n, x) => n + x.sec, 0);
    return {
      ...base,
      totalSec: Math.max(base.totalSec, totalSec),
      byUser: d.byUser,
      estimateHours: d.estimateHours,
      canSeeTeam: team,
      entries: d.entries
        .filter((e) => team || String(e.user_id) === String(u.userId))
        .map((e) => ({
          id: e.id, userId: e.user_id, name: e.name, start: e.start, end: e.end,
          sec: Math.round(((e.end ? new Date(e.end).getTime() : Date.now()) - new Date(e.start).getTime()) / 1000),
          manual: e.manual, editedAt: e.edited_at, note: e.note, mine: String(e.user_id) === String(u.userId),
        })),
    };
  }

  private span(startIso: string, endIso: string) {
    const start = new Date(startIso); const end = new Date(endIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw AppException.validation('Укажите начало и конец отрезка');
    if (end <= start) throw AppException.validation('Конец отрезка должен быть позже начала');
    if (end.getTime() - start.getTime() > 16 * 3600_000) throw AppException.validation('Один отрезок — не больше 16 часов');
    if (end.getTime() > Date.now() + 5 * 60_000) throw AppException.validation('Время из будущего записать нельзя');
    if (start.getTime() < Date.now() - 366 * 86_400_000) throw AppException.validation('Можно записать не раньше чем за год');
    return { start, end };
  }

  /** Ручной отрезок задним числом — только себе, с пометкой «вручную». */
  async addEntry(u: { tenantId: string; userId: string }, taskId: string, dto: { start: string; end: string; note?: string | null }) {
    const tp = await this.repo.taskProject(u.tenantId, taskId);
    if (!tp) throw AppException.notFound('Задача не найдена');
    const { start, end } = this.span(dto.start, dto.end);
    const row = await this.repo.addManual(u.tenantId, taskId, u.userId, start, end, dto.note?.trim().slice(0, 500) || null);
    await this.enqueueRecompute(u.tenantId, taskId);
    this.realtime.emit(u.tenantId, tp.project_id, 'time.stopped', { taskId, userId: u.userId, timeLogId: row?.id });
    return { id: row?.id };
  }

  private async mineLog(u: { tenantId: string; userId: string }, id: string) {
    const log = await this.repo.log(u.tenantId, id);
    if (!log) throw AppException.notFound('Запись не найдена');
    if (String(log.user_id) !== String(u.userId)) throw AppException.forbidden('Править и удалять можно только своё время');
    if (!log.timestamp_end) throw AppException.validation('Таймер ещё идёт — сначала остановите его');
    return log;
  }

  async editEntry(u: { tenantId: string; userId: string }, id: string, dto: { start: string; end: string; note?: string | null }) {
    const log = await this.mineLog(u, id);
    const { start, end } = this.span(dto.start, dto.end);
    await this.repo.updateLog(u.tenantId, id, start, end, dto.note === undefined ? log.note ?? null : dto.note?.trim().slice(0, 500) || null);
    await this.enqueueRecompute(u.tenantId, String(log.task_id));
    return { ok: true };
  }

  async deleteEntry(u: { tenantId: string; userId: string }, id: string) {
    const log = await this.mineLog(u, id);
    await this.repo.deleteLog(u.tenantId, id);
    await this.enqueueRecompute(u.tenantId, String(log.task_id));
    return { deleted: true };
  }

  /** Отчёт «Время»: сотрудник — только своё; руководитель и владелец — команда. */
  async report(u: { tenantId: string; userId: string; role: string }, q: { from: string; to: string; group?: string; userId?: string; projectId?: string }) {
    const team = u.role === 'owner' || u.role === 'manager';
    const group: TimeGroup = (['user', 'project', 'task', 'tag', 'client'] as const).includes(q.group as TimeGroup) ? q.group as TimeGroup : team ? 'user' : 'project';
    if (q.from > q.to) throw AppException.validation('Дата «с» позже даты «по»');
    const tz = await this.repo.timezone(u.tenantId);
    const entries = await this.repo.entries(u.tenantId, { from: q.from, to: q.to, tz, userId: team ? q.userId || null : u.userId, projectId: q.projectId || null });
    const meta = group === 'tag' || group === 'client' ? await this.repo.taskMeta(u.tenantId, [...new Set(entries.map((e) => e.task_id))]) : null;
    const keysOf = (e: TimeEntry): [string, string][] => {
      switch (group) {
        case 'user': return [[e.user_id, e.user_name]];
        case 'project': return [[e.project_id ?? '-', e.project_name ?? 'Без проекта']];
        case 'task': return [[e.task_id, `#${e.task_id} ${e.task_title}`]];
        case 'client': { const c = meta!.clients.get(e.task_id); return [[c ?? '-', c ?? 'Без клиента']]; }
        case 'tag': { const t = meta!.tags.get(e.task_id) ?? []; return t.length ? t.map((x) => [x, x]) : [['-', 'Без тега']]; }
      }
    };
    const map = new Map<string, { key: string; label: string; sec: number; tasks: Set<string>; people: Set<string> }>();
    for (const e of entries) {
      for (const [key, label] of keysOf(e)) {
        const g = map.get(key) ?? { key, label, sec: 0, tasks: new Set<string>(), people: new Set<string>() };
        g.sec += e.sec; g.tasks.add(e.task_id); g.people.add(e.user_id);
        map.set(key, g);
      }
    }
    const rows = [...map.values()].sort((a, b) => b.sec - a.sec)
      .map((g) => ({ key: g.key, label: g.label, sec: g.sec, hours: Math.round(g.sec / 36) / 100, tasks: g.tasks.size, people: g.people.size }));
    const totalSec = entries.reduce((n, e) => n + e.sec, 0);
    // #5421 п. 4, 7: отрезки длиннее 10 часов — почти всегда забытый таймер; показываем их отдельно
    const long = entries.filter((e) => (e.fullSec ?? e.sec) > LONG_SEC)
      .map((e) => ({ id: e.id, taskId: e.task_id, title: e.task_title, projectId: e.project_id, user: e.user_name, start: e.start, end: e.end, sec: e.fullSec ?? e.sec, inPeriodSec: e.sec }));
    return { group, from: q.from, to: q.to, tz, team, rows, totalSec, totalHours: Math.round(totalSec / 36) / 100, entries, long };
  }

  /** Выгрузка: xlsx — «Итоги» и «Записи»; csv — записи. */
  async exportReport(u: { tenantId: string; userId: string; role: string }, q: { from: string; to: string; group?: string; userId?: string; projectId?: string; format?: string }) {
    const r = await this.report(u, q);
    const fmt = (d: Date) => new Intl.DateTimeFormat('ru-RU', { timeZone: r.tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(d));
    const hours = (sec: number) => Math.round(sec / 36) / 100;
    const groupTitle = { user: 'Сотрудник', project: 'Проект', task: 'Задача', tag: 'Тег', client: 'Клиент' }[r.group];
    const details: Cell[][] = [['Начало', 'Конец', 'Сотрудник', 'Проект', 'Задача', 'Часы', 'Вручную', 'Комментарий'],
      ...r.entries.map((e) => [fmt(e.start), e.end ? fmt(e.end) : 'идёт', e.user_name, e.project_name ?? '', `#${e.task_id} ${e.task_title}`, hours(e.sec), e.manual ? 'да' : '', e.note ?? ''])];
    const base = `Время ${r.from}–${r.to}`;
    if (q.format === 'csv') return { buffer: buildCsv(details), fileName: `${base}.csv`, type: 'text/csv; charset=utf-8' };
    const summary: Cell[][] = [[groupTitle, 'Часы', 'Задач', 'Сотрудников'], ...r.rows.map((x) => [x.label, x.hours, x.tasks, x.people]), ['Итого', r.totalHours, null, null]];
    return {
      buffer: buildXlsx([
        { name: 'Итоги', rows: summary, widths: [48, 10, 8, 12] },
        { name: 'Записи', rows: details, widths: [17, 17, 24, 24, 48, 8, 9, 40] },
      ]),
      fileName: `${base}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  /** #5421 п. 7: таймер дольше 10 часов подряд останавливается сам, человеку — уведомление. */
  async autoStopLongTimers(): Promise<number> {
    let n = 0;
    for (const r of await this.repo.autoStopLong()) {
      n += 1;
      this.realtime.emit(r.tenant_id, r.project_id, 'time.stopped', { taskId: r.task_id, userId: r.user_id, timeLogId: r.id, stoppedAt: r.timestamp_end });
      await this.focus.fromTaskStop(r.tenant_id, r.user_id, r.task_id).catch(() => undefined);
      await this.enqueueRecompute(r.tenant_id, r.task_id).catch(() => undefined);
      const row = await this.repo.notifyAutoStopped(r).catch(() => null);
      if (row) {
        this.realtime.emitToUsers(r.tenant_id, [r.user_id], 'inbox.item', {
          id: row.id, eventKey: 'time.auto_stopped', title: 'Таймер шёл 10 часов, проверьте время', body: `#${r.task_id} ${r.title}`, path: `/projects/${r.project_id}/task/${r.task_id}`, toast: true,
        });
      }
    }
    return n;
  }

  /** Напоминание «таймер всё ещё идёт» — одно на запись (планировщик раз в 10 минут). */
  async remindLongTimers(): Promise<number> {
    let n = 0;
    for (const r of await this.repo.longRunning()) {
      if (!(await this.repo.markNotified(r.id))) continue;
      const row = await this.repo.notifyStillRunning(r).catch(() => null);
      if (row) {
        n += 1;
        this.realtime.emitToUsers(r.tenant_id, [r.user_id], 'inbox.item', {
          id: row.id, eventKey: 'time.still_running', title: 'Таймер всё ещё идёт', body: `#${r.task_id} ${r.title}`, path: `/projects/${r.project_id}/task/${r.task_id}`, toast: true,
        });
      }
    }
    return n;
  }

  private enqueueRecompute(tenantId: string, taskId: string) {
    return this.economics.enqueue({
      kind: 'recompute_task',
      tenantId,
      taskId,
      reason: 'time_log_closed',
      dedupKey: `task:${taskId}`,
    });
  }

  private view(row: TimeLogRow) {
    return {
      id: row.id,
      taskId: row.task_id,
      userId: row.user_id,
      startedAt: row.timestamp_start,
      stoppedAt: row.timestamp_end,
    };
  }
}
