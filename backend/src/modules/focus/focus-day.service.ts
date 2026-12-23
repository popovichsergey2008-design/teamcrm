import { emitFocusPlanAccepted } from './focus-hooks';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { TasksService } from '../tasks/tasks.service';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { RealtimeService } from '../realtime/realtime.service';
import { localParts } from '../assistant/ping-rules';
import { FocusDayRepository, ItemLive, ItemRow, PlanRow } from './focus-day.repository';
import { Candidate, pickTop3, SCORE_VERSION, Scored, scoreCandidate } from './rule-of-3';
import { closeDayAvailable, nextWorkStart, tomorrowOf, zonedTime } from './close-day';
import { PresenceService } from '../presence/presence.service';
import { DecisionQueueService } from '../decision-queue/decision-queue.service';
import { descriptionText } from '../before-after/before-after.rules';

export type Viewer = { tenantId: string; userId: string; role: string };

/** Пункт тройки так, как его видит экран (и брифинг, ТЗ-27). */
export type FocusTopItem = ReturnType<typeof present>;

/**
 * Брифинг (ТЗ-27) подключается к экрану снаружи, из своего модуля: ему нужны задачи,
 * ИИ и файлы, а «Фокус дня» нужен им самим — прямой импорт замкнул бы модули в кольцо.
 */
export type BriefHook = (v: Viewer, ctx: { planDate: string; tz: string; top: FocusTopItem[]; critical: { key: string; title: string } | null }) => Promise<unknown>;

/** Статусы, после которых план считается принятым: молча его не меняем (п. 37, 75). */
const ACCEPTED = ['accepted', 'modified', 'in_progress', 'completed', 'closed'];

export const CHANGE_REASONS = ['not_relevant', 'wrong_priority', 'done', 'blocked', 'other'] as const;

/**
 * «Фокус дня» как дневной план (ТЗ-16, волна 2).
 *
 * План собирается при первом открытии за день (п. 30) — отдельной утренней очереди по
 * поясам в первой версии нет: человек, который не открыл фокус, плана и не ждёт, а
 * открывший получает его сразу, без пустого экрана до 08:30. Один план в день — по
 * уникальному ключу (организация, человек, дата), гонка двух вкладок дублей не даёт.
 *
 * Принятый план система больше не перестраивает сама: новая срочная задача приходит
 * ПРЕДЛОЖЕНИЕМ «это важнее вашего #3» (п. 38, 128), решает человек.
 */
@Injectable()
export class FocusDayService {
  constructor(
    private readonly repo: FocusDayRepository,
    private readonly realtime: RealtimeService,
    private readonly presence: PresenceService,
    private readonly queue: DecisionQueueService,
    private readonly moduleRef: ModuleRef,
    private readonly db: DbService,
  ) {}

  private briefHook: BriefHook | null = null;
  attachBrief(fn: BriefHook) { this.briefHook = fn; }

  private async context(v: Viewer, now: Date) {
    const tz = await this.repo.timezone(v.tenantId, v.userId);
    const today = localParts(now, tz).date;
    return { tz, today };
  }

  private async scored(v: Viewer, now: Date, tz: string, today: string) {
    const raw = await this.repo.candidates(v.tenantId, v.userId, today);
    return raw.map((c) => ({ ...scoreCandidate(c, now, tz), createdAt: c.createdAt }));
  }

  /** Собрать тройку в план: закрепления уже в плане остаются, их места не трогаем. */
  private async fill(v: Viewer, planId: string, scored: Scored[], keep: ItemRow[], source: 'ai' | 'legacy' = 'ai') {
    const taken = new Set(keep.map(keyOfItem));
    const free = [1, 2, 3].filter((r) => !keep.some((i) => i.rank === r));
    const pickFrom = scored.filter((c) => !taken.has(c.key));
    // Закреплённое в плане уже занимает места — добираем только оставшиеся.
    const picks = pickTop3(pickFrom).slice(0, free.length);
    for (let k = 0; k < picks.length; k++) {
      const c = picks[k];
      await this.repo.insertItem(v.tenantId, planId, {
        type: c.kind, taskId: c.taskId, approvalId: c.approvalId, rank: free[k], title: c.title,
        score: c.score, deadline: c.deadlineScore, unlock: c.unlockScore, meeting: c.meetingScore,
        base: c.baseScore, penalty: c.penalty, reasons: c.reasons,
        // «В сегодня», поставленное по-старому, — это решение человека: закрепляем (п. 123)
        source: c.pinned ? 'legacy' : source, pinned: c.pinned,
      });
    }
  }

  /** Главный экран одним запросом (п. 114–115). */
  async today(v: Viewer, now = new Date(), opts: { brief?: boolean } = {}) {
    const enabled = await this.repo.enabled(v.tenantId);
    // Новый фокус выключен — ничего не собираем: старый экран живёт как жил, а
    // планы не копятся у тех, кто их не видит.
    if (!enabled) return { enabled: false as const };
    const { plan, scored } = await this.ensurePlan(v, now);
    return this.aggregate(v, plan, scored, enabled, now, opts.brief !== false);
  }

  private async ensurePlan(v: Viewer, now: Date) {
    const { tz, today } = await this.context(v, now);
    let plan = await this.repo.plan(v.tenantId, v.userId, today);
    const scored = await this.scored(v, now, tz, today);
    if (!plan) {
      const { id, created } = await this.repo.createPlan(v.tenantId, v.userId, today, tz, 'first_open', SCORE_VERSION);
      if (created) await this.fill(v, id, scored, []);
      plan = await this.repo.plan(v.tenantId, v.userId, today);
    }
    return { plan: plan!, scored, tz, today };
  }

  /**
   * Тройка для брифинга (ТЗ-27, п. 17): тот же план, что на экране, — собирается здесь
   * же, если его ещё нет. Брифинг объясняет выбор движка, а не выбирает сам.
   */
  async planForBrief(v: Viewer, now = new Date()) {
    if (!(await this.repo.enabled(v.tenantId))) return null;
    const { plan, tz, today } = await this.ensurePlan(v, now);
    const boss = v.role === 'owner' || v.role === 'manager';
    const [items, live, work] = await Promise.all([
      this.repo.items(plan.id),
      this.repo.live(v.tenantId, { userId: v.userId, boss }, plan.id),
      this.repo.workDay(v.tenantId),
    ]);
    const liveBy = new Map(live.map((l) => [String(l.item_id), l]));
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
    return {
      tz, today,
      dayOff: work.weekendDays.includes(dow) || work.holidays.includes(today),
      top: items.map((i) => present(i, liveBy.get(String(i.id)))),
    };
  }

  /**
   * «Взять в работу» (ТЗ-27, п. 24): пункт плана отмечается начатым. Доску и статус
   * присутствия двигает модуль брифинга — здесь только сам план. Возвращает задачу.
   */
  async markStarted(v: Viewer, itemId: string, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const item = (await this.repo.items(plan.id)).find((i) => String(i.id) === String(itemId));
    if (!item) throw AppException.notFound('Такого действия в плане нет');
    if (item.item_type !== 'task' || !item.task_id) throw AppException.validation('Взять в работу можно только задачу');
    await this.repo.markStarted(plan.id, item.id);
    if (plan.status === 'proposed') await this.repo.setPlan(plan.id, { status: 'in_progress', accepted: true });
    else if (plan.status === 'accepted' || plan.status === 'modified') await this.repo.setPlan(plan.id, { status: 'in_progress' });
    this.changed(v);
    return { taskId: String(item.task_id), title: item.title_snapshot };
  }

  private async aggregate(v: Viewer, plan: PlanRow, scored: (Scored & { createdAt: Date })[], enabled: boolean, now: Date, withBrief = true) {
    const boss = v.role === 'owner' || v.role === 'manager';
    const [items, live] = await Promise.all([
      this.repo.items(plan.id),
      this.repo.live(v.tenantId, { userId: v.userId, boss }, plan.id),
    ]);
    const liveBy = new Map(live.map((l) => [String(l.item_id), l]));

    // Сделанное отмечаем сами: задачу закрыли, работу приняли, согласование решили.
    for (const i of items) {
      const l = liveBy.get(String(i.id));
      if (i.status === 'active' && l && isDone(i, l)) {
        await this.repo.setItemStatus(plan.id, i.id, 'done');
        i.status = 'done';
      }
    }
    const active = items.filter((i) => i.status === 'active');
    // Вся тройка сделана — план выполнен. Закрытый день не трогаем: «закрыт» важнее.
    if (items.length && !active.length && !plan.completed_at && ['proposed', 'accepted', 'modified', 'in_progress'].includes(plan.status)) {
      await this.repo.setPlan(plan.id, { status: 'completed' });
      plan.status = 'completed';
    }

    const inPlan = new Set(items.map(keyOfItem));
    const rest = scored.filter((c) => !inPlan.has(c.key));
    // #4890, п. 13: «Ждут вашего решения» — одно число на все экраны, из одной функции
    const [work, workday, waitingReview, waitingDecision] = await Promise.all([
      this.repo.workDay(v.tenantId), this.repo.workdayState(v.tenantId, v.userId), this.repo.waitingReview(v.tenantId, v.userId),
      this.queue.count(v),
    ]);
    const doneTop = items.filter((i) => i.status === 'done').length;

    const top = items.map((i) => present(i, liveBy.get(String(i.id))));
    const critical = this.critical(plan, items, rest);
    // брифинг не должен ронять экран: тройка важнее текста (п. 31)
    const brief = this.briefHook && withBrief
      ? await this.briefHook(v, { planDate: plan.focus_date, tz: plan.timezone, top, critical: critical && { key: critical.key, title: critical.title } }).catch(() => null)
      : null;

    return {
      enabled,
      brief,
      plan: {
        id: String(plan.id), date: plan.focus_date, timezone: plan.timezone, status: plan.status,
        scoreVersion: plan.score_version, acceptedAt: plan.accepted_at, completedAt: plan.completed_at,
        closedAt: plan.closed_at, feedback: plan.feedback,
      },
      top,
      // #4704: решения считаются отдельной строкой — здесь только задачи, иначе два списка совпадают
      backlogCount: rest.filter((c) => c.kind === 'task').length,
      waitingDecision,
      /** ТЗ-30: моя сданная работа ждёт проверки — не просрочка и не в тройке */
      waitingReview,
      criticalCandidate: critical,
      huddle: await this.huddle(v, plan, items, rest),
      // «Завершить день» — после всей тройки или к концу рабочего дня (п. 78–80)
      closeDay: {
        available: !plan.closed_at && closeDayAvailable(now, plan.timezone, work, doneTop, items.length),
        closedAt: plan.closed_at,
        workdayClosedUntil: workday.closedUntil,
        workEnd: work.workEnd,
      },
    };
  }

  /** Итоги дня для окна «Завершить день» (п. 81–83). */
  async closeSummary(v: Viewer, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const boss = v.role === 'owner' || v.role === 'manager';
    const [items, live] = await Promise.all([this.repo.items(plan.id), this.repo.live(v.tenantId, { userId: v.userId, boss }, plan.id)]);
    const liveBy = new Map(live.map((l) => [String(l.item_id), l]));
    const from = zonedTime(plan.focus_date, '00:00', plan.timezone);
    const to = new Date(from.getTime() + 24 * 3_600_000);
    const [stats, workday] = await Promise.all([
      this.repo.daySummary(v.tenantId, v.userId, from, to),
      this.repo.workdayState(v.tenantId, v.userId),
    ]);
    const { tz, today } = await this.context(v, now);
    const backlog = (await this.scored(v, now, tz, today)).filter((c) => !items.some((i) => keyOfItem(i) === c.key));
    return {
      topDone: items.filter((i) => i.status === 'done').length,
      topTotal: items.length,
      remaining: items.filter((i) => i.status === 'active').map((i) => present(i, liveBy.get(String(i.id)))),
      secondaryLeft: backlog.filter((c) => c.worthy).length,
      ...stats,
      quietDefault: workday.quiet,
    };
  }

  /**
   * Завершить день (п. 82–87). Хвосты НЕ получают «на завтра» скопом (п. 84): всё
   * возвращается в общий список, утром тройка соберётся заново; «закрепить на
   * завтра» — только то, что человек выбрал сам, и только своя задача.
   */
  async close(v: Viewer, input: { tomorrow: string[]; quiet: boolean }, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const items = await this.repo.items(plan.id);
    const date = tomorrowOf(now, plan.timezone);
    for (const id of input.tomorrow) {
      const it = items.find((i) => String(i.id) === String(id));
      if (it?.task_id && it.item_type === 'task') await this.repo.pinTomorrow(v.tenantId, v.userId, it.task_id, date);
    }
    await this.repo.closePlan(plan.id);
    const work = await this.repo.workDay(v.tenantId);
    await this.repo.setWorkday(v.tenantId, v.userId, nextWorkStart(now, plan.timezone, work), input.quiet);
    this.presence.changed(v.tenantId, v.userId);
    // телефон и вторая вкладка узнают сразу и тоже затихают (п. 134)
    this.realtime.emitToUsers(v.tenantId, [v.userId], 'workday.closed', {});
    this.changed(v);
    return this.today(v, now);
  }

  /** «Я ещё поработаю» — день снова открыт, тишина снимается (п. 87). */
  async reopen(v: Viewer, now = new Date()) {
    await this.repo.setWorkday(v.tenantId, v.userId, null);
    this.presence.changed(v.tenantId, v.userId);
    this.realtime.emitToUsers(v.tenantId, [v.userId], 'workday.closed', {});
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * «Появилась новая критичная задача — она может заменить #3» (п. 38, 128).
   *
   * Только для принятого плана (непринятый проще пересчитать), только то, что
   * появилось ПОСЛЕ сборки плана, и только если оно весомее слабейшего в тройке.
   * От чего человек уже отказался, второй раз не предлагаем.
   */
  private critical(plan: PlanRow, items: ItemRow[], rest: (Scored & { createdAt: Date })[]) {
    if (!ACCEPTED.includes(plan.status) || plan.closed_at) return null;
    const active = items.filter((i) => i.status === 'active');
    const weakest = active.length < 3 ? null : active.reduce((a, b) => (Number(a.priority_score) <= Number(b.priority_score) ? a : b));
    const dismissed = new Set(plan.dismissed ?? []);
    const fresh = rest
      // поручения со встреч предлагает блок «созвон → фокус», не дублируем
      .filter((c) => !c.meetingId)
      .filter((c) => c.worthy && !dismissed.has(c.key) && new Date(c.createdAt).getTime() > new Date(plan.created_at).getTime())
      .filter((c) => c.priority === 'urgent' || c.deadlineScore >= 95 || c.meetingScore >= 85)
      .filter((c) => !weakest || c.score > Number(weakest.priority_score))
      .sort((a, b) => b.score - a.score)[0];
    if (!fresh) return null;
    return {
      key: fresh.key, kind: fresh.kind, taskId: fresh.taskId, approvalId: fresh.approvalId,
      title: fresh.title, projectName: fresh.projectName, reasons: fresh.reasons, score: fresh.score,
      replaceRank: weakest ? weakest.rank : ([1, 2, 3].find((r) => !active.some((i) => i.rank === r)) ?? 3),
    };
  }

  /**
   * Созвон → фокус (п. 71–77). После встречи у человека появились поручения — показываем
   * их по встречам: одно — «важнее вашего #3?», несколько — «3 новых действия, 1 срочное».
   * Задачи создаёт прежний разбор встреч; здесь только предложение, и принятый план
   * без согласия не меняется (п. 75). Отказ («В список») запоминается на встречу.
   */
  private async huddle(v: Viewer, plan: PlanRow, items: ItemRow[], rest: (Scored & { createdAt: Date })[]) {
    if (plan.closed_at) return [];
    const dismissed = new Set(plan.dismissed ?? []);
    const active = items.filter((i) => i.status === 'active');
    const weakest = active.length < 3 ? null : active.reduce((a, b) => (Number(a.priority_score) <= Number(b.priority_score) ? a : b));
    const freeRank = [1, 2, 3].find((r) => !active.some((i) => i.rank === r)) ?? null;
    const byMeeting = new Map<string, { meetingId: string; title: string; items: (Scored & { createdAt: Date })[] }>();
    for (const c of rest) {
      if (!c.meetingId || dismissed.has(`huddle:${c.meetingId}`) || dismissed.has(c.key)) continue;
      const g = byMeeting.get(c.meetingId) ?? { meetingId: c.meetingId, title: c.meetingTitle ?? 'Созвон', items: [] };
      g.items.push(c);
      byMeeting.set(c.meetingId, g);
    }
    const drafts = await this.repo.pendingMeetingDrafts(v.tenantId, v.userId).catch(() => []);
    for (const d of drafts) {
      const id = String(d.meeting_id);
      if (dismissed.has(`huddle:${id}`)) continue;
      if (!byMeeting.has(id)) byMeeting.set(id, { meetingId: id, title: d.title, items: [] });
    }
    return [...byMeeting.values()].map((g) => {
      const sorted = [...g.items].sort((a, b) => b.score - a.score);
      const top = sorted[0];
      const urgent = sorted.filter((c) => c.priority === 'urgent' || c.deadlineScore >= 95).length;
      return {
        meetingId: g.meetingId,
        title: g.title,
        urgent,
        regular: sorted.length - urgent,
        pendingDrafts: Number(drafts.find((d) => String(d.meeting_id) === g.meetingId)?.n ?? 0),
        items: sorted.slice(0, 10).map((c) => ({
          key: c.key, taskId: c.taskId, title: c.title, deadlineAt: c.deadlineAt, priority: c.priority,
          reasons: c.reasons, score: c.score,
        })),
        // одно поручение весомее слабейшего в тройке — предлагаем поставить его на это место
        suggestRank: top && (freeRank ?? (weakest && top.score > Number(weakest.priority_score) ? weakest.rank : null)),
      };
    });
  }

  /** Остальные действия по очкам — раскрываются по нажатию (п. 39, 143). */
  async waitingReviewList(v: { tenantId: string; userId: string; role: string }) {
    const rows = await this.repo.waitingReviewList(v.tenantId, v.userId);
    return rows.map((r) => ({ id: r.id, title: r.title, projectId: r.project_id, projectName: r.project_name, column: r.column_name, since: r.since?.toISOString() ?? null }));
  }

  async backlog(v: Viewer, now = new Date()) {
    const { tz, today } = await this.context(v, now);
    const plan = await this.repo.plan(v.tenantId, v.userId, today);
    const inPlan = new Set(plan ? (await this.repo.items(plan.id)).map(keyOfItem) : []);
    const scored = await this.scored(v, now, tz, today);
    return scored
      .filter((c) => !inPlan.has(c.key))
      .sort((a, b) => b.score - a.score)
      .slice(0, 100)
      .map((c) => ({
        key: c.key, kind: c.kind, taskId: c.taskId, approvalId: c.approvalId, title: c.title,
        projectId: c.projectId ?? null, projectName: c.projectName, deadlineAt: c.deadlineAt, priority: c.priority,
        score: c.score, reasons: c.reasons, blocked: c.isBlocked,
      }));
  }

  private async requirePlan(v: Viewer, now: Date) {
    const { today } = await this.context(v, now);
    const plan = await this.repo.plan(v.tenantId, v.userId, today);
    if (!plan) throw AppException.notFound('План на сегодня ещё не собран — откройте «Фокус дня»');
    return plan;
  }

  private changed(v: Viewer) {
    // второе устройство человека перечитает план (п. 133)
    this.realtime.emitToUsers(v.tenantId, [v.userId], 'focus.day.updated', {});
  }

  async accept(v: Viewer, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    if (plan.status === 'proposed' || plan.status === 'modified') {
      await this.repo.setPlan(plan.id, { status: plan.status === 'modified' ? 'modified' : 'accepted', accepted: true });
      // #4892, п. 8: принятый план — это те же блоки в календаре
      const taskIds = (await this.repo.items(plan.id)).filter((i) => i.task_id && i.status === 'active').map((i) => String(i.task_id));
      await emitFocusPlanAccepted({ tenantId: v.tenantId, userId: v.userId, role: v.role, taskIds, date: (await this.context(v, now)).today });
    }
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * «Пересчитать» — пока план не принят. Принятый план целиком не перестраиваем
   * (п. 37): только замены по одной, которые человек делает сам.
   */
  async recalculate(v: Viewer, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    if (ACCEPTED.includes(plan.status) && plan.status !== 'modified') {
      throw AppException.conflict('План уже принят — меняйте задачи по одной');
    }
    const { tz, today } = await this.context(v, now);
    await this.repo.dropUnpinned(plan.id);
    const keep = (await this.repo.items(plan.id)).filter((i) => i.status === 'active' || i.status === 'done');
    await this.fill(v, plan.id, await this.scored(v, now, tz, today), keep);
    await this.repo.setPlan(plan.id, { source: 'recalc' });
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * «Пересмотреть с ИИ» (#1532) — работает и после принятия плана.
   *
   * Сделанное уходит из тройки (статус `cleared`: в истории дня оно остаётся, на экране
   * больше не занимает место), освободившиеся места добираются лучшими кандидатами.
   * Раньше сделанные задачи стояли в тройке до конца дня, а убрать их или заменить
   * было нечем: «Пересчитать» жил только до принятия.
   *
   * Выбранное человеком (незакреплённое тоже) не трогаем, пока есть что освободить.
   * Если же все три места заняты делом, человек просит именно новых задач —
   * тогда меняем незакреплённые, как «Пересчитать» до принятия.
   */
  async refresh(v: Viewer, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const { tz, today } = await this.context(v, now);
    const before = await this.repo.items(plan.id);
    for (const i of before.filter((x) => x.status === 'done')) {
      await this.repo.setItemStatus(plan.id, String(i.id), 'cleared', 'done');
    }
    const accepted = ACCEPTED.includes(plan.status) && plan.status !== 'modified';
    const freed = before.some((x) => x.status === 'done');
    if (!accepted || !freed) await this.repo.dropUnpinned(plan.id);
    const keep = (await this.repo.items(plan.id)).filter((i) => i.status === 'active' || i.status === 'done');
    // уже сделанное и уже убранное сегодня заново не предлагаем
    const seen = new Set((await this.repo.allItems(plan.id)).map(keyOfItem));
    const scored = (await this.scored(v, now, tz, today)).filter((c) => !seen.has(c.key) || keep.some((k) => keyOfItem(k) === c.key));
    await this.fill(v, plan.id, scored, keep);
    if (accepted) await this.touched(plan);
    else await this.repo.setPlan(plan.id, { source: 'recalc' });
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * Добавить действие в тройку: на свободное место или вместо элемента на `rank`.
   * Добавлять можно только своё — то, что есть среди кандидатов человека.
   */
  async add(v: Viewer, input: { key: string; rank?: number; reason?: string }, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const { tz, today } = await this.context(v, now);
    const scored = await this.scored(v, now, tz, today);
    const c = scored.find((x) => x.key === input.key);
    if (!c) throw AppException.validation('Это действие нельзя добавить в ваш фокус');
    const items = await this.repo.items(plan.id);
    if (items.some((i) => keyOfItem(i) === c.key && i.status === 'active')) {
      throw AppException.conflict('Это уже в вашем фокусе');
    }
    const active = items.filter((i) => i.status === 'active');
    /*
      Куда ставить: названное место → совсем свободное → место сделанного (#1533).
      Раньше сделанное считалось занятым навсегда: при трёх сделанных «В фокус»
      предлагал «Вместо:» без единой кнопки, а новое ложилось вторым на тот же номер.
    */
    let rank = input.rank && [1, 2, 3].includes(input.rank) ? input.rank : [1, 2, 3].find((r) => !items.some((i) => i.rank === r));
    if (!rank) rank = items.find((i) => i.status === 'done')?.rank;
    if (!rank) throw AppException.conflict('В фокусе уже три действия — замените одно из них');
    const occupant = active.find((i) => i.rank === rank);
    if (occupant) {
      const reason = (CHANGE_REASONS as readonly string[]).includes(input.reason ?? '') ? input.reason! : null;
      await this.repo.setItemStatus(plan.id, occupant.id, 'replaced', reason);
    }
    // Место сделанного занимаем: сделанное уходит из тройки, в истории дня остаётся (п. 129).
    const doneOnRank = items.find((i) => i.rank === rank && i.status === 'done');
    if (doneOnRank) await this.repo.setItemStatus(plan.id, String(doneOnRank.id), 'cleared', 'done');
    await this.repo.insertItem(v.tenantId, plan.id, {
      type: c.kind, taskId: c.taskId, approvalId: c.approvalId, rank, title: c.title,
      score: c.score, deadline: c.deadlineScore, unlock: c.unlockScore, meeting: c.meetingScore,
      base: c.baseScore, penalty: c.penalty, reasons: c.reasons, source: 'user', pinned: true,
    });
    await this.touched(plan);
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * #5049: «Поменять через ИИ» у одной задачи тройки (и у главного результата). Место не
   * пустеет: на тот же номер встаёт лучшая из тех, что сегодня ещё не предлагались, —
   * убранное заново не вернётся. Подменить нечем — план не трогаем, говорим об этом.
   */
  async swap(v: Viewer, itemId: string, reason: string | undefined, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const { tz, today } = await this.context(v, now);
    const items = await this.repo.items(plan.id);
    const item = items.find((i) => String(i.id) === String(itemId) && (i.status === 'active' || i.status === 'done'));
    if (!item) throw AppException.notFound('Такого действия в плане нет');
    const seen = new Set((await this.repo.allItems(plan.id)).map(keyOfItem));
    const scored = (await this.scored(v, now, tz, today)).filter((c) => !seen.has(c.key));
    const next = pickTop3(scored)[0] ?? [...scored].sort((a, b) => b.score - a.score)[0];
    if (!next) throw AppException.conflict('Подменить нечем: других задач на сегодня нет');
    const r = (CHANGE_REASONS as readonly string[]).includes(reason ?? '') ? reason! : null;
    await this.repo.setItemStatus(plan.id, String(item.id), item.status === 'done' ? 'cleared' : 'replaced', item.status === 'done' ? 'done' : r);
    await this.repo.insertItem(v.tenantId, plan.id, {
      type: next.kind, taskId: next.taskId, approvalId: next.approvalId, rank: item.rank, title: next.title,
      score: next.score, deadline: next.deadlineScore, unlock: next.unlockScore, meeting: next.meetingScore,
      base: next.baseScore, penalty: next.penalty, reasons: next.reasons, source: 'ai', pinned: false,
    });
    await this.touched(plan);
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * #5115: «Добавить через ИИ» у свободного слота — рядом с «Добавить вручную». На этот
   * номер встаёт лучшая из задач, которых сегодня в фокусе ещё не было (как «Поменять
   * через ИИ», только без замены). Место занято активной задачей — говорим об этом;
   * сделанное на этом месте уходит из тройки, в истории дня остаётся.
   */
  async fillSlot(v: Viewer, rank: number, now = new Date()) {
    if (![1, 2, 3].includes(rank)) throw AppException.validation('Место в тройке — 1, 2 или 3');
    const plan = await this.requirePlan(v, now);
    const { tz, today } = await this.context(v, now);
    const items = await this.repo.items(plan.id);
    if (items.some((i) => i.rank === rank && i.status === 'active')) throw AppException.conflict('Это место уже занято — нажмите «Поменять через ИИ»');
    const seen = new Set((await this.repo.allItems(plan.id)).map(keyOfItem));
    const scored = (await this.scored(v, now, tz, today)).filter((c) => !seen.has(c.key));
    const next = pickTop3(scored)[0] ?? [...scored].sort((a, b) => b.score - a.score)[0];
    if (!next) throw AppException.conflict('Добавить нечего: других задач на сегодня нет');
    const doneOnRank = items.find((i) => i.rank === rank && i.status === 'done');
    if (doneOnRank) await this.repo.setItemStatus(plan.id, String(doneOnRank.id), 'cleared', 'done');
    await this.repo.insertItem(v.tenantId, plan.id, {
      type: next.kind, taskId: next.taskId, approvalId: next.approvalId, rank, title: next.title,
      score: next.score, deadline: next.deadlineScore, unlock: next.unlockScore, meeting: next.meetingScore,
      base: next.baseScore, penalty: next.penalty, reasons: next.reasons, source: 'ai', pinned: false,
    });
    await this.touched(plan);
    this.changed(v);
    return this.today(v, now);
  }

  async remove(v: Viewer, itemId: string, reason: string | undefined, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const r = (CHANGE_REASONS as readonly string[]).includes(reason ?? '') ? reason! : null;
    // #5300: «Уже сделано» у задачи — задача и правда сдаётся (как «Завершить»), а не только уходит из тройки
    if (r === 'done') {
      const item = (await this.repo.items(plan.id)).find((i) => String(i.id) === String(itemId));
      if (item?.item_type === 'task' && item.task_id) await this.finishFromFocus(v, String(item.task_id));
    }
    if (!(await this.repo.setItemStatus(plan.id, itemId, 'removed', r))) throw AppException.notFound('Такого действия в плане нет');
    await this.touched(plan);
    this.changed(v);
    return this.today(v, now);
  }

  /**
   * #5300: «Уже сделано» → постановщик я сам — в «Готово»; другой — в «На тестировании»
   * (нет такой колонки — в «Готово», там согласование постановщика сработает само).
   * Перенос — обычный TasksService.move: те же проверки сдачи (обязательный чек-лист не обойти).
   * В чат задачи — системная строка.
   */
  private async finishFromFocus(v: Viewer, taskId: string): Promise<void> {
    const t = await this.db.one<{ project_id: string; created_by: string | null; closed_at: Date | null; column_id: string }>(
      `SELECT project_id::text, created_by::text, closed_at, column_id::text FROM tasks WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL`,
      [v.tenantId, taskId]);
    if (!t || t.closed_at) return;
    const cols = await this.db.many<{ id: string; name: string; stage_type: string | null }>(
      `SELECT id::text, name, stage_type FROM board_columns WHERE project_id=$1 ORDER BY position`, [t.project_id]);
    const done = cols.find((c) => c.stage_type === 'done') ?? cols.find((c) => /^готов/i.test(c.name.trim()));
    const testing = cols.find((c) => /тестир|проверк/i.test(c.name));
    const mine = !t.created_by || t.created_by === String(v.userId);
    const target = mine ? done : (testing ?? done);
    if (!target || target.id === t.column_id) return;
    const tasks = this.moduleRef.get(TasksService, { strict: false });
    await tasks.move(v.tenantId, taskId, { columnId: target.id, position: 0, confirmGate: true, noAfterReason: 'Отмечено как сделанное из Фокуса дня' } as never, v.userId);
    await this.db.query(
      `INSERT INTO task_comments (tenant_id, task_id, author_id, body, is_client_visible, is_system)
       VALUES ($1, $2, $3, $4, false, true)`,
      [v.tenantId, taskId, v.userId, `Отмечено как сделанное из Фокуса дня → «${target.name}»`]);
  }

  async pin(v: Viewer, itemId: string, pinned: boolean, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    if (!(await this.repo.setPinned(plan.id, itemId, pinned))) throw AppException.notFound('Такого действия в плане нет');
    this.changed(v);
    return this.today(v, now);
  }

  /** Новый порядок: первое — главная миссия. Ровно те элементы, что в плане. */
  async reorder(v: Viewer, ids: string[], now = new Date()) {
    const plan = await this.requirePlan(v, now);
    const items = (await this.repo.items(plan.id)).filter((i) => i.status === 'active' || i.status === 'done');
    const known = new Set(items.map((i) => String(i.id)));
    const order = ids.map(String).filter((id) => known.has(id));
    if (order.length !== items.length || new Set(order).size !== order.length || order.length > 3) {
      throw AppException.validation('Порядок должен содержать все действия плана по одному разу');
    }
    await this.repo.reorder(plan.id, order);
    await this.touched(plan);
    this.changed(v);
    return this.today(v, now);
  }

  /** «Не сейчас» на предложение заменить #3 — больше этого не предлагаем. */
  async dismiss(v: Viewer, key: string, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    await this.repo.dismiss(plan.id, key.slice(0, 40));
    this.changed(v);
    return this.today(v, now);
  }

  /** «Полезный план?» 👍 / 👎 (п. 121). */
  async feedback(v: Viewer, value: 1 | -1, now = new Date()) {
    const plan = await this.requirePlan(v, now);
    await this.repo.setPlan(plan.id, { feedback: value });
    return { ok: true };
  }

  /** Человек поправил предложенный план — это «принят с изменениями» (п. 10). */
  private async touched(plan: PlanRow) {
    if (plan.status === 'proposed' || plan.status === 'accepted') {
      await this.repo.setPlan(plan.id, { status: 'modified', accepted: true });
    }
  }

  /**
   * Утренняя строка для сводки секретаря (решение заказчика: вместо россыпи
   * напоминаний — «ваш фокус готов»). План собирается здесь же, если ещё не собран:
   * человек откроет «Фокус дня» и увидит то же, что в сообщении. null — новый фокус
   * у организации выключен, сводка остаётся прежней.
   */
  async morningLine(tenantId: string, userId: string, now = new Date()): Promise<string | null> {
    if (!(await this.repo.enabled(tenantId))) return null;
    // без брифинга: роль здесь условная, а снимок брифинга собирается по настоящей
    const day = await this.today({ tenantId, userId, role: 'member' }, now, { brief: false });
    if (!('top' in day)) return null;
    const top = day.top.filter((i) => i.status === 'active' && i.title);
    if (!top.length) return 'На сегодня критичных задач нет — день свободен для своего.';
    const lines = top.map((i) => `${i.rank}. ${i.title}`);
    const tail = day.waitingDecision > 0 ? `\nЕщё ждут вашего решения: ${day.waitingDecision}.` : '';
    return `Ваш фокус на сегодня готов:\n${lines.join('\n')}${tail}\nОткройте «Фокус дня», чтобы принять или поправить.`;
  }

  async setEnabled(tenantId: string, on: boolean) {
    await this.repo.setEnabled(tenantId, on);
    return { enabled: on };
  }

  /** Включён ли новый фокус и как он работает — для руководства (п. 119–120). */
  async settings(tenantId: string, days = 14) {
    const [enabled, m] = await Promise.all([this.repo.enabled(tenantId), this.repo.metrics(tenantId, days)]);
    const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);
    const n = (k: string) => Number(m?.[k] ?? 0);
    return {
      enabled,
      days,
      plans: n('plans'),
      people: n('people'),
      // принят как есть — главный сигнал, что тройка угадана
      acceptedAsIs: pct(n('accepted_as_is'), n('plans')),
      corrected: pct(n('corrected'), n('plans')),
      rank1Kept: pct(n('rank1_kept'), n('rank1_total')),
      wrongPriority: n('wrong_priority'),
      topCompletion: pct(n('top_done'), n('top_total')),
      deepStart: pct(n('plans_with_focus'), n('plans')),
      deepCompletion: pct(n('sessions_done'), n('sessions')),
      sessions: n('sessions'),
      closeDay: pct(n('closed'), n('plans')),
      huddleInFocus: n('huddle_in_focus'),
      thumbsUp: n('thumbs_up'),
      thumbsDown: n('thumbs_down'),
    };
  }
}

function keyOfItem(i: Pick<ItemRow, 'item_type' | 'task_id' | 'approval_id'>): string {
  return i.item_type === 'approval' ? `approval:${i.approval_id}` : `${i.item_type}:${i.task_id}`;
}

function isDone(i: ItemRow, l: ItemLive): boolean {
  if (i.item_type === 'approval') return l.approval_pending === false;
  if (l.gone) return false;
  if (l.closed) return true;
  // проверку «сделали», когда задача ушла из колонки проверки (приняли или вернули)
  if (i.item_type === 'review') return l.in_review === false;
  return false;
}

/**
 * Первая содержательная строка описания — пояснение к названию в «Фокусе дня» (#4768:
 * «Проверить и принять: Важно внедрить после мита» — непонятно, что проверять; в описании
 * первой строкой «ВАУ-ФИЧА 1: Экран финала созвона…»). Повтор названия не показываем.
 */
export function aboutLine(description: string | null, title: string | null): string | null {
  const text = descriptionText(description);
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();
  const t = norm(title ?? '');
  for (const raw of text.split(/\n+/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    // #5509: «Сообщение в чате:» и другие заголовки с пустотой после двоеточия ничего не поясняют
    if (line.length < 8 || line.endsWith(':') || (t && norm(line) === t)) continue;
    return line.length > 160 ? `${line.slice(0, 157).trimEnd()}…` : line;
  }
  return null;
}

function present(i: ItemRow, l: ItemLive | undefined) {
  const gone = !!l?.gone;
  return {
    id: String(i.id),
    rank: i.rank,
    kind: i.item_type,
    status: i.status,
    taskId: gone ? null : i.task_id,
    approvalId: i.approval_id,
    projectId: l?.project_id ? String(l.project_id) : null,
    // Доступ пропал или задачу удалили — старое название не показываем (п. 130–131).
    title: gone ? null : i.item_type === 'review' && l?.task_title ? `Проверить и принять: ${l.task_title}`
      : i.item_type === 'approval' && l?.approval_subject ? `Согласовать: ${l.approval_subject}`
      : l?.task_title ?? i.title_snapshot,
    unavailable: gone,
    // #4768: название — как у задачи, а строкой ниже — суть из описания: «что проверять»
    about: gone ? null : aboutLine(l?.task_about ?? null, l?.task_title ?? null),
    projectName: gone ? null : l?.project_name ?? null,
    deadlineAt: gone ? null : l?.deadline_at ?? null,
    priority: gone ? null : l?.priority ?? null,
    assigneeName: gone ? null : l?.assignee_name ?? null,
    // #4767: из оценки — короткое решение или глубокая работа; нет оценки — null, точность не изображаем
    estimateMin: gone || l?.estimate_hours == null ? null : Math.round(Number(l.estimate_hours) * 60) || null,
    checklistTotal: l?.checklist_total ?? 0,
    // #4892, п. 8: когда задача стоит в календаре — сдвинули блок там, видно и здесь
    calendarBlock: gone ? null : l?.block ?? null,
    checklistDone: l?.checklist_done ?? 0,
    reasons: gone ? [] : i.reasons,
    score: Number(i.priority_score),
    parts: {
      deadline: Number(i.deadline_score), unlock: Number(i.unlock_score), meeting: Number(i.meeting_score),
      base: Number(i.base_priority_score), penalty: Number(i.penalty),
    },
    pinned: i.pinned_by_user,
    source: i.source,
    startedAt: i.started_at ?? null,
  };
}

export type { Candidate };
