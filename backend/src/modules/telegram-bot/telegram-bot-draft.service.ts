import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbService } from '../../database/db.service';
import { zonedParts, zonedToUtc } from '../calendar/find-time';
import { ForecastService } from '../forecast/forecast.service';
import { pickDue } from '../nl/due';
import { matchUserInText } from '../nl/nl.match';
import { NlService } from '../nl/nl.service';
import { OrgService } from '../org/org.service';
import { TasksService } from '../tasks/tasks.service';
import { TelegramSender } from '../telegram/telegram.sender';
import { WorkloadGuardService } from '../workload/workload.service';
import { clockReply, onlyWhen, yesNo } from './reply-rules';
import { DraftData, nextStep, Person, priorityFromText, priorityOf, Step, view } from './draft-rules';
import * as T from './bot-texts';
import { TelegramBotWorkRepository, WINDOW_LIVE as LIVE } from './telegram-bot-work.repository';

interface Own { tenantId: string; userId: string }
interface Row {
  id: string; telegram_user_id: string; tenant_id: string; user_id: string; data: DraftData;
  status: 'queued' | 'open' | 'creating' | 'created' | 'cancelled'; task_id: string | null; message_id: string | null;
}
const COLS = `id::text, telegram_user_id::text, tenant_id::text, user_id::text, data, status, task_id::text, message_id::text`;

/**
 * Постановка задачи в Telegram через черновик (#5574, #5575, #5576).
 *
 * Чего человек не сказал — спрашиваем кнопками по одному; потом итог с «Создать» и «Изменить».
 * До «Создать» задачи на доске нет и исполнителю ничего не приходит. Весь разговор — в одном
 * сообщении: бот его переписывает, а не засыпает чат новыми.
 */
@Injectable()
export class TelegramBotDraftService {
  private readonly log = new Logger('TelegramBotDraft');
  private readonly base: string;

  constructor(
    config: ConfigService,
    private readonly db: DbService,
    private readonly work: TelegramBotWorkRepository,
    private readonly sender: TelegramSender,
    private readonly nl: NlService,
    private readonly org: OrgService,
    private readonly tasks: TasksService,
    private readonly forecast: ForecastService,
    private readonly workload: WorkloadGuardService,
  ) {
    this.base = (config.get<string>('APP_BASE_URL') || 'https://app.qevo.one').replace(/\/+$/, '');
  }

  /** Новые черновики. В сообщении несколько задач — разбираем по очереди, а не всё разом. */
  async start(own: Own, tgId: string, chatId: string, list: DraftData[], messageId: string | null = null): Promise<void> {
    await this.db.query(`DELETE FROM telegram_task_drafts WHERE telegram_user_id = $1 AND created_at < now() - interval '30 days'`, [tgId]);
    const busy = await this.db.one<{ id: string }>(
      `SELECT id::text FROM telegram_task_drafts WHERE telegram_user_id = $1 AND status = 'queued' AND ${LIVE} LIMIT 1`, [tgId]);
    for (const [i, d] of list.entries()) {
      const row = await this.db.one<Row>(
        `INSERT INTO telegram_task_drafts (telegram_user_id, tenant_id, user_id, data, status) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING ${COLS}`,
        [tgId, own.tenantId, own.userId, JSON.stringify(d), i || busy ? 'queued' : 'open']);
      // разговор продолжается в том же окне, где нажали «Задача»
      if (!i && !busy) { if (messageId) await this.work.setWindow(row!.id, messageId); row!.message_id = messageId; await this.show(row!, chatId, nextStep(d)); }
    }
    // в очереди уже кто-то ждал — значит, перед ним есть открытый; открытого нет — начинаем с первого ждущего
    if (busy) await this.next(tgId, chatId);
  }

  /** Кнопка черновика: arg — «<номер>.<действие>[.<значение>]». */
  async button(own: Own, tgId: string, chatId: string, arg: string, messageId: number | null): Promise<void> {
    const [id, op = '', val = ''] = arg.split('.');
    const row = /^\d{1,18}$/.test(id) ? await this.byId(id, tgId, own) : null;
    if (!row || row.status === 'cancelled') { await this.clear(chatId, messageId ? String(messageId) : null); return this.say(chatId, T.DRAFT_GONE); }
    if (messageId) row.message_id = String(messageId);
    const d = row.data;
    const created = row.status === 'created';
    // задачу удалили или уже ведут без нас — менять нечего
    if (created && !(await this.mine(row, own))) return this.say(chatId, T.TASK_GONE);
    await this.work.take(tgId, 'draft');
    switch (op) {
      case 'w': {
        const who = (await this.people(row)).find((p) => p.id === val);
        if (!who) return this.show(row, chatId, 'who');
        return this.change(row, chatId, { assigneeId: who.id, assigneeName: who.name, who: true, note: null });
      }
      case 'wp': return this.show(row, chatId, 'who', { page: Math.max(0, Number(val) || 0), editing: d.who });
      case 'd': return this.change(row, chatId, { ...(await this.dayOf(own, val)), due: true, note: null });
      case 'dx': return this.show(row, chatId, 'pick', { editing: d.due });
      case 'p': return this.change(row, chatId, { priority: priorityOf(val) ?? d.priority, prio: true });
      case 'e': return this.show(row, chatId, 'edit');
      case 'ew': return this.show(row, chatId, 'who', { editing: true });
      case 'ed': return this.show(row, chatId, 'due', { editing: true });
      case 'ep': return this.show(row, chatId, 'prio', { editing: true });
      case 'et': return this.show(row, chatId, 'title', { editing: true });
      case 'k': return this.show(row, chatId, created ? 'done' : nextStep(d));
      case 'x': return created ? undefined : this.drop(row, chatId);
      case 'c': return created ? this.show(row, chatId, 'done') : this.create(row, own, chatId);
    }
  }

  /**
   * Ответ текстом вместо кнопки: «завтра в 15», «Глебу», «срочно» или новое название.
   * false — это не ответ на вопрос, а новое сообщение: дальше обычным путём.
   */
  async reply(own: Own, tgId: string, chatId: string, text: string): Promise<boolean> {
    const p = await this.work.take(tgId, 'draft');
    const row = p?.id ? await this.byId(String(p.id), tgId, own) : null;
    if (!row || row.status === 'cancelled' || (row.status === 'created' && !(await this.mine(row, own)))) return false;
    const short = text.trim().split(/\s+/).length <= 8;
    // ответ пришёл новым сообщением — следующий вопрос показываем под ним, а не выше по переписке
    const below = async () => { await this.clear(chatId, row.message_id); row.message_id = null; };
    const word = row.status === 'open' ? yesNo(text) : null;
    if (word === 'no' && p.step !== 'title') { await below(); await this.drop(row, chatId); return true; }
    switch (p.step as Step) {
      case 'sum': {
        // итог на экране, а человек пишет «да» или другое время — это про него, а не новая задача
        if (word === 'yes') { await below(); await this.create(row, own, chatId); return true; }
        if (!onlyWhen(text)) return false;
        const w = await this.dueFrom(own, text, row.data.date);
        if (!w) return false;
        await below();
        await this.change(row, chatId, { ...w, due: true, note: null });
        return true;
      }
      case 'title': {
        const title = text.replace(/\s+/g, ' ').trim().slice(0, 255);
        if (title.length < 3) { await below(); await this.show(row, chatId, 'title', { editing: true }); return true; }
        await below();
        await this.change(row, chatId, { title });
        return true;
      }
      case 'due':
      case 'pick': {
        const none = /^(?:без срока|не важно|неважно|когда угодно)[.!]?$/i.test(text.trim());
        const w = none || !short ? null : await this.dueFrom(own, text, row.data.date);
        if (none || w) {
          await below();
          await this.change(row, chatId, { date: w?.date ?? null, at: w?.at ?? null, due: true, note: null });
          return true;
        }
        // бот попросил написать дату — это ответ на вопрос; под кнопками «Сегодня / Завтра» — новое сообщение
        const unclear = short && pickDue(text, new Date(), await this.work.tzOf(own.tenantId, own.userId)).unclear;
        if (p.step !== 'pick' && !unclear) return false;
        await below();
        row.data.note = unclear ? 'Это время уже прошло или я его не понял.' : 'Не понял дату.';
        await this.show(row, chatId, 'pick', { editing: row.data.due });
        row.data.note = null;
        return true;
      }
      case 'who': {
        if (!short) return false;
        const people = await this.people(row);
        const id = /^(?:мне|я|себе|на\s+меня|на\s+себя)[.!]?$/i.test(text.trim()) ? own.userId : matchUserInText(text, people);
        const who = people.find((x) => x.id === id);
        if (!who || text.trim().split(/\s+/).length > 3) return false;
        await below();
        await this.change(row, chatId, { assigneeId: who.id, assigneeName: who.name, who: true, note: null });
        return true;
      }
      case 'prio': {
        const priority = priorityFromText(text);
        if (!priority) return false;
        await below();
        await this.change(row, chatId, { priority, prio: true });
        return true;
      }
    }
    return false;
  }

  // ───────────── внутри ─────────────

  /** Срок из ответа. Назвали одно время, а день уже есть — день не меняем. */
  private async dueFrom(own: Own, text: string, day: string | null): Promise<{ date: string; at: string | null } | null> {
    const tz = await this.work.tzOf(own.tenantId, own.userId);
    const now = new Date();
    const clock = clockReply(text, false);
    if (clock && day) {
      const [y, m, d] = day.split('-').map(Number);
      const at = zonedToUtc(y, m, d, Number(clock.slice(0, 2)), Number(clock.slice(3)), tz);
      if (at > now.getTime()) return { date: day, at: new Date(at).toISOString() };
    }
    let due = pickDue(clock ? `в ${clock}` : text, now, tz);
    if (!due.date && !due.unclear) due = pickDue(`в ${text}`, now, tz);
    return due.date ? { date: due.date, at: due.at } : null;
  }

  private byId(id: string, tgId: string, own: Own): Promise<Row | null> {
    return this.db.one<Row>(
      `SELECT ${COLS} FROM telegram_task_drafts WHERE id = $1 AND telegram_user_id = $2 AND tenant_id = $3 AND user_id = $4 AND ${LIVE}`,
      [id, tgId, own.tenantId, own.userId]);
  }

  private async mine(row: Row, own: Own): Promise<boolean> {
    const card = row.task_id ? await this.work.taskCard(own.tenantId, row.task_id) : null;
    return !!card && String(card.created_by ?? '') === own.userId;
  }

  /** Кому можно поставить: видят проект; сам человек — первым. */
  private async people(row: Row): Promise<Person[]> {
    const projectId = String(row.data.task.projectId ?? '');
    const seers = (await this.org.seers(row.tenant_id, [projectId])).get(projectId) ?? new Set<string>();
    const all = await this.db.many<Person>(`SELECT id::text, full_name AS name FROM users WHERE tenant_id = $1 AND is_active = TRUE ORDER BY full_name`, [row.tenant_id]);
    return all.filter((p) => seers.has(p.id));
  }

  /** «Сегодня», «Завтра», день из списка, «Без срока». */
  private async dayOf(own: Own, val: string): Promise<{ date: string | null; at: string | null }> {
    const n = /^\d$/.test(val) ? Number(val) : null;
    if (n === null) return { date: null, at: null };
    const tz = await this.work.tzOf(own.tenantId, own.userId);
    const p = zonedParts(Date.now(), tz);
    const date = new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
    // «Сегодня» вечером: конец рабочего дня уже прошёл — ставим на конец суток
    const late = n === 0 && Date.parse(await this.workload.deadlineOfDate(own.tenantId, date)) <= Date.now();
    return { date, at: late ? new Date(zonedToUtc(p.y, p.m, p.d, 23, 59, tz)).toISOString() : null };
  }

  /** Записать ответ; задача уже создана — поменять и её. */
  private async change(row: Row, chatId: string, patch: Partial<DraftData>): Promise<void> {
    if (row.status === 'created' && row.task_id) {
      try {
        const upd: Record<string, unknown> = {};
        if (patch.title !== undefined) upd.title = patch.title;
        if (patch.assigneeId !== undefined) upd.assigneeId = patch.assigneeId;
        if (patch.priority !== undefined) upd.priority = patch.priority;
        if (Object.keys(upd).length) await this.tasks.update(row.tenant_id, row.task_id, upd as never, row.user_id);
        if (patch.due) {
          const deadline = patch.at ?? (patch.date ? await this.workload.deadlineOfDate(row.tenant_id, patch.date) : null);
          await this.forecast.setEstimateDeadline(row.tenant_id, row.task_id, { deadline }, row.user_id);
        }
      } catch (e) {
        return this.say(chatId, this.why(e));
      }
    }
    row.data = { ...row.data, ...patch };
    await this.db.query(`UPDATE telegram_task_drafts SET data = $2::jsonb, updated_at = now() WHERE id = $1`, [row.id, JSON.stringify(row.data)]);
    await this.show(row, chatId, row.status === 'created' ? 'done' : nextStep(row.data));
  }

  private async create(row: Row, own: Own, chatId: string): Promise<void> {
    const d = row.data;
    const step = nextStep(d);
    if (step !== 'sum') return this.show(row, chatId, step);
    // два нажатия подряд — одна задача
    const got = await this.db.one(`UPDATE telegram_task_drafts SET status = 'creating', updated_at = now() WHERE id = $1 AND status = 'open' RETURNING id`, [row.id]);
    if (!got) return;
    try {
      const tagIds = (d.task.autoTags ?? []).map((x: { id: string }) => String(x.id));
      const res: any = await this.nl.apply(own.tenantId, own.userId, {
        intent: 'create_task',
        task: {
          ...d.task, auto: true, voice: d.voice === true, title: d.title, assigneeId: d.assigneeId, priority: d.priority,
          deadline: d.date, deadlineAt: d.at, tagIds, suggestedTagIds: tagIds, assigneeWhy: null, noLeadFor: null,
        },
      }, { confirm: false }); // итог человек уже проверил — «Задача поставлена, проверьте» не нужно
      row.task_id = String(res.task.id);
      row.status = 'created';
      await this.db.query(`UPDATE telegram_task_drafts SET status = 'created', task_id = $2, updated_at = now() WHERE id = $1`, [row.id, row.task_id]);
      await this.show(row, chatId, 'done');
    } catch (e) {
      await this.db.query(`UPDATE telegram_task_drafts SET status = 'open' WHERE id = $1 AND status = 'creating'`, [row.id]);
      return this.say(chatId, this.why(e));
    }
    await this.next(row.telegram_user_id, chatId);
  }

  private async drop(row: Row, chatId: string): Promise<void> {
    await this.db.query(`UPDATE telegram_task_drafts SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status <> 'created'`, [row.id]);
    await this.put(row, chatId, { text: `Не создаю: «${row.data.title}».`, markup: { inline_keyboard: [] } });
    await this.next(row.telegram_user_id, chatId);
  }

  /** Следующая задача из того же сообщения. Предыдущая ещё не закончена — подождёт. */
  private async next(tgId: string, chatId: string): Promise<void> {
    const row = await this.db.one<Row>(
      `UPDATE telegram_task_drafts SET status = 'open', updated_at = now()
        WHERE id = (SELECT id FROM telegram_task_drafts WHERE telegram_user_id = $1 AND status = 'queued' AND ${LIVE} ORDER BY id LIMIT 1)
          AND NOT EXISTS (SELECT 1 FROM telegram_task_drafts WHERE telegram_user_id = $1 AND data->>'kind' IS NULL AND status IN ('open', 'creating') AND updated_at > now() - interval '1 hour')
        RETURNING ${COLS}`, [tgId]);
    if (row) await this.show(row, chatId, nextStep(row.data));
  }

  private async show(row: Row, chatId: string, step: Step, o: { page?: number; editing?: boolean } = {}): Promise<void> {
    const tz = await this.work.tzOf(row.tenant_id, row.user_id);
    const v = view(step, row.data, {
      id: row.id, tz, me: row.user_id, people: step === 'who' ? await this.people(row) : [], page: o.page, editing: o.editing,
      created: row.status === 'created', taskId: row.task_id, base: this.base,
      today: new Date().toLocaleDateString('sv-SE', { timeZone: tz }),
    });
    // на вопрос можно ответить и текстом
    if (['who', 'due', 'pick', 'prio', 'title', 'sum', 'edit'].includes(step)) await this.work.setDraft(row.telegram_user_id, row.id, step === 'edit' ? 'sum' : step);
    await this.put(row, chatId, v);
  }

  /** Переписать сообщение черновика; не вышло или его ещё нет — новое. */
  private async put(row: Row, chatId: string, v: { text: string; markup: T.Keyboard }): Promise<void> {
    const body = { chat_id: chatId, text: v.text.slice(0, 4096), reply_markup: v.markup, link_preview_options: { is_disabled: true } };
    if (row.message_id) {
      const r = await this.sender.callFull('editMessageText', { ...body, message_id: Number(row.message_id) });
      if (r.ok || /not modified/i.test(r.description ?? '')) return;
    }
    const m = await this.sender.call<{ message_id?: number }>('sendMessage', body);
    row.message_id = m?.message_id ? String(m.message_id) : null;
    await this.db.query(`UPDATE telegram_task_drafts SET message_id = $2 WHERE id = $1`, [row.id, row.message_id]);
  }

  private async clear(chatId: string, messageId: string | null): Promise<void> {
    if (messageId) await this.sender.call('editMessageReplyMarkup', { chat_id: chatId, message_id: Number(messageId), reply_markup: { inline_keyboard: [] } });
  }

  private async say(chatId: string, text: string): Promise<void> {
    await this.sender.call('sendMessage', { chat_id: chatId, text });
  }

  private why(e: unknown): string {
    if (e instanceof HttpException && e.getStatus() < 500) return e.message;
    this.log.warn(`черновик задачи: ${(e as Error).message}`);
    return T.SOMETHING_WRONG;
  }
}
