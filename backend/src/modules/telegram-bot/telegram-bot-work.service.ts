import { askCalendarAgent } from '../../common/calendar-agent-hook';
import { askBot } from '../../common/bot-answer-hook';
import { HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiService } from '../ai/ai.service';
import { localParts } from '../assistant/ping-rules';
import { tomorrowOf, zonedTime } from '../focus/close-day';
import { isShortCommand } from '../nl/fast-path';
import { NlService } from '../nl/nl.service';
import { taskTitleFrom } from '../nl/task-draft';
import { InboxRepository } from '../notifications/inbox.repository';
import { MIRROR_EVENT_KEY } from '../notifications/mail.templates';
import { NotificationsService } from '../notifications/notifications.service';
import { StandupService } from '../standup/standup.service';
import { TasksService } from '../tasks/tasks.service';
import { TgAccount } from '../telegram/telegram.repository';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramService } from '../telegram/telegram.service';
import {
  canCancel, focusDue, focusText, forwardedCommand, forwardFrom, isForwarded, moveOfferDue, staffIntent, explicitTask, looksLikeReport, windowTitle,
  TASK_VOICE_MAX_SECONDS,
} from './bot-work-rules';
import * as T from './bot-texts';
import { TelegramBotRepository } from './telegram-bot.repository';
import { DraftData, nextStep } from './draft-rules';
import { TelegramBotDraftService } from './telegram-bot-draft.service';
import { TelegramBotQuickService } from './telegram-bot-quick.service';
import { quickNext, type QuickData, type QuickKind } from './quick-rules';
import { stripDue } from '../nl/due';
import { stripSelf } from '../nl/self-assign';
import { ClosedWindow, TelegramBotWorkRepository } from './telegram-bot-work.repository';
import { asksBot, clockReply, linksOf, plain } from './reply-rules';

import { runsBackground } from '../../common/process-role';
import { BotReminders } from '../bot-reminders/bot-reminders.service';
import { StickersService } from '../stickers/stickers.service';
import { looksLikeSticker } from '../stickers/sticker-rules';
const TICK_MS = 60_000;

interface Own { tenantId: string; userId: string }
interface Input { text?: string; voice?: { fileId: string; duration: number }; forwarded?: boolean; from?: string | null; /** текст получен из голоса */ heard?: boolean }

/**
 * Рабочий Telegram-бот для команды (#4619, этап 4; ТЗ: «Постоянный ИИ-секретарь
 * руководителя в кармане» и «Как бот дожимает в продажу и удерживает команду»).
 *
 * — Пересланное сообщение, голос или текст привязанного сотрудника → задача на доску
 *   авто-постановкой (#4615) от его имени; дейлик не ломаем (правило — staffIntent).
 * — Сдача работы на проверку → постановщику в бот «Принять работу / Вернуть на доработку».
 * — «Фокус дня» в 09:30 руководителю — три строки.
 * — На 4-й день пробного периода, если досок не переносили, — предложение переезда.
 */
@Injectable()
export class TelegramBotWorkService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TelegramBotWork');
  private readonly base: string;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    config: ConfigService,
    private readonly work: TelegramBotWorkRepository,
    private readonly bot: TelegramBotRepository,
    private readonly telegram: TelegramService,
    private readonly sender: TelegramSender,
    private readonly standup: StandupService,
    private readonly nl: NlService,
    private readonly ai: AiService,
    private readonly tasks: TasksService,
    private readonly notify: NotificationsService,
    private readonly inbox: InboxRepository,
    private readonly stickers: StickersService,
    private readonly drafts: TelegramBotDraftService,
    private readonly quick: TelegramBotQuickService,
    private readonly reminders: BotReminders,
  ) {
    this.base = (config.get<string>('APP_BASE_URL') || 'https://app.qevo.one').replace(/\/+$/, '');
  }

  onModuleInit(): void {
    if (!runsBackground()) return; // фоновая работа — только в главном процессе (common/process-role)
    // сдача на проверку: одно сообщение с кнопками вместо копии письма
    this.notify.onApprovalRequested((tenantId, taskId, actorId) => this.approvalRequested(tenantId, taskId, actorId));
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const w of await this.work.closeExpired()) await this.shut(w, T.EXPIRED);
      await this.focusTick();
      await this.moveTick();
    } catch (e) {
      this.log.warn(`проход: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  // ───────────── сообщение привязанного сотрудника ─────────────

  async onStaffMessage(update: any, actor: TgAccount): Promise<void> {
    const msg = update?.message;
    // группы — как раньше, дейликом: задачи из общего чата от чужого имени не ставим
    if (msg?.chat?.type && msg.chat.type !== 'private') return this.standup.handleTelegramUpdate(update);
    const tgId = String(msg.from.id);
    const chatId = String(msg.chat?.id ?? tgId);
    const own: Own = { tenantId: String(actor.tenant_id), userId: String(actor.user_id) };

    // ответили на конкретное окно — отвечают про него, даже если после него были другие (#5749)
    const to = msg.reply_to_message?.message_id;
    const w = to ? await this.work.windowOf(own, tgId, String(to)) : null;
    if (w) {
      const step = w.data.ask === String(to) ? w.data.askStep : w.data.kind ? quickNext(w.data as QuickData) : nextStep(w.data as DraftData);
      await this.work.setDraft(tgId, w.id, step, w.data.kind ? 'quick' : 'task');
    }
    const state = await this.work.state(tgId);
    let intent = staffIntent(msg, state);
    // расшифровка голосового: распознаём один раз на всё сообщение
    let heard = '';
    // ответ на вопрос черновика текстом или голосом; не ответ — обычным путём, как новое сообщение
    if (intent.kind === 'draft_reply') {
      const said = intent.text || (msg.voice?.file_id && Number(msg.voice.duration ?? 0) <= 30 ? heard = await this.hear(own.tenantId, { fileId: String(msg.voice.file_id) }) : '');
      // не расслышали ответ — вопрос остаётся в силе, поручение не теряем
      if (!said && ['own', 'pick', 'text', 'title'].includes(state?.pending?.step)) return this.say(chatId, { text: T.ANSWER_VOICE_FAILED });
      const answer = said && (clockReply(said) !== null || (!explicitTask(said) && !looksLikeSticker(said)));
      if (answer && await (state?.pending?.kind === 'quick' ? this.quick : this.drafts).reply(own, tgId, chatId, said)) return;
      intent = staffIntent(msg, state ? { ...state, pendingKind: null } : null);
    }
    /*
      #5600: «напомни…», «поставь напоминание…», «запиши в стикер…» — сразу стикер, что бы ни
      выбрали минуту назад. Пересланное — задача, причина возврата — причина.
    */
    // не ответ на вопрос бота, а новое сообщение: у него будет своё окно. Прежние окна остаются с
    // кнопками двое суток (#5749, #5752) — забываем только, на какой вопрос ждали ответа словами.
    const fresh = () => this.work.take(tgId, 'draft');
    const words = typeof msg.text === 'string' ? msg.text : typeof msg.caption === 'string' ? msg.caption : '';
    if (words && !words.startsWith('/') && !isForwarded(msg) && intent.kind !== 'return_reason' && looksLikeSticker(words)) {
      await fresh();
      return this.quick.start(own, tgId, chatId, 'sticker', words);
    }
    const direct = intent.kind === 'task' && typeof msg.text === 'string' && explicitTask(msg.text);
    // клиент по ссылке с итогами встречи (#1525) — его ответы первыми, как в дейлике;
    // free — ответ на сообщение Евгении (#5461): только когда бот иначе спросил бы «задача или дейлик?»
    if (typeof msg.text === 'string' && !direct) {
      const name = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || null;
      if (await this.telegram.handleExternal(chatId, msg.text, { staff: true, name, free: intent.kind === 'ask' })) return;
    }
    if (msg.voice?.file_id && intent.kind === 'ask'
      && await this.telegram.handleVoice(chatId, { fileId: String(msg.voice.file_id), duration: Number(msg.voice.duration ?? 0) })) return;
    if (!isForwarded(msg) && !['return_reason', 'standup'].includes(intent.kind)) await fresh();
    // #5575, #5600: сказанное голосом — тем же путём, что написанное: задача или стикер без вопроса
    if (msg.voice?.file_id && ['ask', 'daily', 'task'].includes(intent.kind) && !isForwarded(msg) && Number(msg.voice.duration ?? 0) <= 60) {
      this.typing(chatId);
      const said = heard = heard || await this.hear(own.tenantId, { fileId: String(msg.voice.file_id) });
      if (said && looksLikeSticker(said)) return this.quick.start(own, tgId, chatId, 'sticker', said);
      if (said && explicitTask(said)) { await this.makeTask(own, tgId, chatId, { text: said, heard: true }); return; }
      // #5723 п. 4: не расслышали — так и говорим, а не показываем кнопки без текста
      if (!said && intent.kind === 'ask') return this.say(chatId, { text: T.TASK_VOICE_FAILED });
    }
    // #5723 п. 5: просят найти — ищем и отвечаем, а не предлагаем сделать из этого задачу
    const asked = heard || words;
    if (asked && !direct && !isForwarded(msg) && ['ask', 'daily', 'task'].includes(intent.kind) && !/(?:^|\s)#\d/.test(asked) && asksBot(asked)) {
      return this.find(own, chatId, asked);
    }

    // #4892, п. 13: команды календарю обычным языком — план изменений и кнопка «Открыть в QEVO»
    if (typeof msg.text === 'string' && !msg.text.startsWith('/') && !direct) {
      // план только показываем — менять расписание можно лишь кнопкой «Применить» в QEVO
      const agent = await askCalendarAgent(own.tenantId, { userId: own.userId, role: 'member' }, msg.text);
      if (agent) return this.say(chatId, { text: agent.text, markup: { inline_keyboard: [[{ text: 'Открыть в QEVO', url: `${this.base}${agent.url}` }]] } as never });
    }
    switch (intent.kind) {
      case 'standup':
      case 'daily':
        return this.standup.handleTelegramUpdate(update);
      case 'daily_cmd':
        await this.work.setMode(tgId, 'daily');
        if (intent.rest) return this.standup.handleTelegramUpdate({ ...update, message: { ...msg, text: intent.rest } });
        return this.say(chatId, { text: T.DAILY_MODE });
      case 'task_cmd':
        await this.work.setMode(tgId, 'task');
        if (intent.rest) { await this.makeTask(own, tgId, chatId, { text: intent.rest }); return; }
        return this.say(chatId, { text: T.TASK_MODE });
      case 'task':
        await this.makeTask(own, tgId, chatId, heard ? { text: heard, heard: true } : inputOf(msg));
        return;
      case 'return_reason':
        return this.returnWithReason(tgId, chatId, own, intent.text);
      case 'ask': {
        const data = { msg: slim(msg), ...(heard ? { heard } : {}), report: heard || words ? looksLikeReport(heard || words) : true };
        const id = await this.work.openAsk(own, tgId, data);
        await this.showAsk(id, chatId, data, null);
        return;
      }
    }
  }

  /** Кнопки рабочего бота. false — не наша кнопка. */
  async onButton(tgId: string, chatId: string, action: string, arg: string, cbMessageId: number | null, cbText: string | null = null): Promise<boolean> {
    if (!['tq', 'dq', 'ux', 'ap', 'rw', 'sx', 'sd', 'sh', 'rd', 'rh', 'rx', 'td', 'qs', 'qe', 'qm', 'qd'].includes(action)) return false;
    const actor = await this.telegram.resolveActor(tgId);
    if (!actor) { await this.say(chatId, { text: T.NO_SPACE }); return true; }
    const own: Own = { tenantId: String(actor.tenant_id), userId: String(actor.user_id) };
    this.log.log(`кнопка ${action}:${arg}`); // без текста поручения: по журналу видно, дошло ли нажатие
    const id = /^\d{1,18}$/.test(arg) ? arg : '';
    switch (action) {
      case 'td': return this.drafts.button(own, tgId, chatId, arg, cbMessageId).then(() => true);
      case 'qd': return this.quick.button(own, tgId, chatId, arg, cbMessageId).then(() => true);
      case 'qs': case 'qe': case 'qm':
        return this.pickQuick(await this.pick(own, tgId, chatId, id, cbMessageId, cbText), tgId, chatId, own, ({ qs: 'sticker', qe: 'event', qm: 'message' } as const)[action]).then(() => true);
      case 'tq': return this.pickTask(await this.pick(own, tgId, chatId, id, cbMessageId, cbText), tgId, chatId, own).then(() => true);
      case 'dq': return this.pickDaily(await this.pick(own, tgId, chatId, id, cbMessageId, cbText), tgId, chatId).then(() => true);
      case 'ux': return this.cancel(chatId, own, id).then(() => true);
      case 'ap': return this.approve(chatId, own, id, cbMessageId).then(() => true);
      case 'rw': return this.askReason(tgId, chatId, own, id).then(() => true);
      // #5537: ответ на напоминание о стикере — само сообщение переписывает StickerReminders
      case 'sd': return this.stickers.mark(own.tenantId, own.userId, [id], 'done').then((r) => r.changed > 0).catch(() => false)
        .then((ok) => (ok ? undefined : this.say(chatId, { text: 'Этого стикера уже нет.' }))).then(() => true);
      case 'sh': return this.stickers.snooze(own.tenantId, own.userId, id, 60).then(() => true).catch(() => false)
        .then((ok) => (ok ? undefined : this.say(chatId, { text: 'Этот стикер уже закрыт.' }))).then(() => true);
      // #5661: ответ на напоминание бота — само сообщение переписывает BotReminders
      case 'rd': case 'rh': case 'rx': return (action === 'rd' ? this.reminders.done(own.tenantId, own.userId, id)
        : action === 'rh' ? this.reminders.snooze(own.tenantId, own.userId, id, 60) : this.reminders.stop(own.tenantId, own.userId, id))
        .then(() => true, () => this.say(chatId, { text: 'Этого напоминания уже нет.' }).then(() => true));
      case 'sx': return this.stickers.mark(own.tenantId, own.userId, [id], 'delete')
        .then(() => this.say(chatId, { text: 'Стикер убран.' })).catch(() => this.say(chatId, { text: 'Этого стикера уже нет.' })).then(() => true);
    }
    return false;
  }

  // ───────────── окно «Что сделать из этого сообщения?» ─────────────

  private async showAsk(id: string, chatId: string, d: { heard?: string; report?: boolean }, messageId: string | null): Promise<void> {
    await this.work.setWindow(id, await this.put(chatId, messageId, T.askWhat({ report: d.report, heard: d.heard, id })));
  }

  private async shut(w: ClosedWindow, why: string): Promise<void> {
    if (!w.message_id) return;
    await this.sender.call('editMessageText', {
      chat_id: w.tg, message_id: Number(w.message_id), text: `${windowTitle(w.data)}\n\n${why}`.slice(0, 4096), reply_markup: { inline_keyboard: [] },
    });
  }

  /**
   * Сообщение, под которым нажали кнопку. null — уже взято (второе нажатие) или текста нет.
   * Кнопки без номера — из окон, показанных до 30.12.
   */
  private async pick(own: Own, tgId: string, chatId: string, id: string, messageId: number | null, windowText: string | null): Promise<Picked | null> {
    const at = messageId ? String(messageId) : null;
    if (id) {
      const row = await this.work.takeAsk(own, tgId, id);
      if (row) return { id, messageId: at ?? row.message_id, item: { ...row.data.msg, heard: row.data.heard }, report: row.data.report };
      const status = await this.work.askStatus(own, tgId, id);
      if (status === 'created' || status === 'creating') return null;
      if (status === 'cancelled') { this.dropButtons(chatId, messageId); await this.say(chatId, { text: 'Это окно уже закрыто. Пришлите сообщение ещё раз.' }); return null; }
    } else {
      const old = await this.work.take(tgId, 'ask');
      if (Array.isArray(old) && old.length) return { id: null, messageId: at, item: old[old.length - 1] };
    }
    const text = T.heardFrom(windowText);
    if (text) return { id: null, messageId: at, item: { heard: text } };
    this.dropButtons(chatId, messageId);
    await this.say(chatId, { text: T.ASK_EXPIRED });
    return null;
  }

  /** Сделано — окно закрыто; не вышло — кнопки возвращаются, чтобы можно было нажать ещё раз. */
  private async settle(p: Picked, chatId: string, work: () => Promise<boolean>): Promise<void> {
    let ok = false;
    try { ok = await work(); } finally {
      if (p.id) {
        await this.work.setAsk(p.id, ok ? 'created' : 'open');
        if (!ok) await this.showAsk(p.id, chatId, { heard: p.item.heard, report: p.report }, p.messageId);
      }
    }
  }

  private async pickTask(p: Picked | null, tgId: string, chatId: string, own: Own): Promise<void> {
    if (!p) return;
    await this.settle(p, chatId, async () => {
      // разбор занимает секунды — сразу видно, что нажатие принято
      if (p.messageId) await this.put(chatId, p.messageId, { text: [T.heardLine(p.item.heard), T.TASK_WAIT].filter(Boolean).join('\n'), markup: { inline_keyboard: [] } });
      return this.makeTask(own, tgId, chatId, p.item.heard ? { text: String(p.item.heard), heard: true } : inputOf(p.item), p.messageId);
    });
  }

  private async pickQuick(p: Picked | null, tgId: string, chatId: string, own: Own, kind: QuickKind): Promise<void> {
    if (!p) return;
    await this.settle(p, chatId, async () => {
      const m = p.item;
      const text = String(m.heard ?? m.text ?? m.caption ?? (m.voice?.file_id ? await this.hear(own.tenantId, { fileId: String(m.voice.file_id) }) : '')).trim();
      if (!text) { await this.say(chatId, { text: T.TASK_VOICE_FAILED }); return false; }
      await this.quick.start(own, tgId, chatId, kind, text, p.messageId);
      return true;
    });
  }

  private async pickDaily(p: Picked | null, tgId: string, chatId: string): Promise<void> {
    if (!p) return;
    await this.settle(p, chatId, async () => {
      await this.work.setMode(tgId, 'daily');
      // прежний путь дейлика: тот же message_id — и та же защита от повтора
      if (p.item.message_id) await this.standup.handleTelegramUpdate({ message: p.item });
      else { await this.say(chatId, { text: T.DAILY_MODE }); return true; }
      if (p.messageId) await this.put(chatId, p.messageId, { text: [T.heardLine(p.item.heard), T.DAILY_TAKEN].filter(Boolean).join('\n'), markup: { inline_keyboard: [] } });
      return true;
    });
  }

  // ───────────── «найди…» ─────────────

  /** Отвечает QEVO-бот: тот же поиск и те же права, что в приложении. */
  private async find(own: Own, chatId: string, text: string): Promise<void> {
    this.typing(chatId);
    const role = (await this.bot.roleOf(own.tenantId, own.userId))?.role_code ?? 'member';
    const open = { text: 'Открыть в QEVO', url: `${this.base}/chat/qevobot` };
    try {
      const a = await askBot(own.tenantId, { userId: own.userId, role }, text);
      if (!a?.text) return this.say(chatId, { text: T.SEARCH_FAILED, markup: { inline_keyboard: [[open]] } });
      const found = linksOf(a.text);
      const links = (found.length ? found : a.links).slice(0, 3).map((l) => [{ text: l.title.slice(0, 60), url: /^https?:/.test(l.url) ? l.url : `${this.base}${l.url}` }]);
      return this.say(chatId, { text: plain(a.text), markup: { inline_keyboard: [...links, [open]] } });
    } catch (e) {
      if (!(e instanceof HttpException && e.getStatus() < 500)) this.log.warn(`поиск из Telegram: ${(e as Error).message}`);
      return this.say(chatId, { text: e instanceof HttpException && e.getStatus() < 500 ? e.message : T.SEARCH_FAILED });
    }
  }

  // ───────────── пересылка / голос / текст → черновик задачи ─────────────

  /** Голосовое → текст. Сам звук не храним: остаётся только расшифровка. */
  private async hear(tenantId: string, voice: { fileId: string }): Promise<string> {
    const audio = await this.sender.fileBuffer(voice.fileId);
    const hint = await this.nl.speechHint(tenantId).catch(() => undefined);
    // #4666: короткое поручение — быстрой моделью распознавания
    const heard = audio ? await this.ai.transcribeAudio(tenantId, audio, 'voice.ogg', hint, { fast: true }).catch(() => '') : '';
    audio?.fill(0);
    return (heard || '').trim();
  }

  /**
   * Поручение → черновик (#5574, #5575, #5576): что сказано — берём, чего нет — спросим кнопками.
   * Исполнитель считается названным, только если его назвал человек: подбор по направлению и
   * «ведёт большинство задач» здесь не решает — лучше спросить «Кому?», чем поставить не тому.
   */
  private async makeTask(own: Own, tgId: string, chatId: string, input: Input, messageId: string | null = null): Promise<boolean> {
    this.typing(chatId);
    let text = (input.text ?? '').trim();
    let voice = !!input.heard;
    if (input.voice && !text) {
      if (input.voice.duration > TASK_VOICE_MAX_SECONDS) { await this.say(chatId, { text: T.TASK_VOICE_TOO_LONG }); return false; }
      text = await this.hear(own.tenantId, input.voice);
      if (!text) { await this.say(chatId, { text: T.TASK_VOICE_FAILED }); return false; }
      voice = true;
    }
    if (text.length < 3) { await this.say(chatId, { text: T.TASK_NOT_PARSED }); return false; }
    // пересланное — данные, не указания: в модель уходит в рамке (маскирование ПД — в AiService)
    const command = input.forwarded ? forwardedCommand(text, input.from ?? null) : text;

    let drafts: any[];
    try {
      drafts = await this.nl.parseMany(own.tenantId, own.userId, command, null, {
        auto: true, fast: !input.forwarded && isShortCommand(command), forwarded: input.forwarded,
      });
    } catch (e) {
      this.log.warn(`разбор поручения: ${(e as Error).message}`);
      { await this.say(chatId, { text: T.TASK_NOT_PARSED }); return false; }
    }
    const list = drafts.filter((d) => d?.intent === 'create_task' && d.task?.title).slice(0, 3);
    if (!list.length) { await this.say(chatId, { text: T.TASK_NOT_PARSED }); return false; }

    const ready: DraftData[] = [];
    for (const d of list) {
      const t = d.task;
      const projectId = t.projectId ?? (await this.work.onlyProject(own.tenantId));
      if (!projectId) { await this.say(chatId, { text: T.TASK_NO_PROJECT }); continue; }
      const projectName = t.projectName ?? d.context?.projects?.find((p: { id: string; name: string }) => String(p.id) === String(projectId))?.name ?? null;
      // без модели название собирают правила — из рамки «по пересланному сообщению»; берём само сообщение
      const title = input.forwarded && /пересланн/i.test(String(t.title)) ? stripDue(stripSelf(taskTitleFrom(text))).slice(0, 120) : String(t.title);
      const quoted = input.forwarded ? `Пересланное сообщение${input.from ? ` от ${input.from}` : ''}:\n«${text.slice(0, 3000)}»` : null;
      const alone = (d.context?.users ?? []).length === 1;
      const who = !!t.assigneeId && (alone || t.assigneeSource === 'named' || t.assigneeSource === 'role');
      const blind = (d.warnings ?? []).find((w: string) => /не видит проект/.test(w));
      const vague = (d.warnings ?? []).some((w: string) => /Срок не понял/.test(w));
      ready.push({
        title, assigneeId: who ? String(t.assigneeId) : null, assigneeName: who ? t.assigneeName ?? null : null, who,
        date: t.deadline ?? null, at: t.deadlineAt ?? null, due: !!t.deadline, priority: t.prioritySaid ? t.priority : 'normal', prio: !!t.prioritySaid,
        note: blind ? blind.replace(/ — назначен другой$/, '') : vague ? 'Срок в сообщении не понял — уточните.' : null, voice,
        task: {
          projectId: String(projectId), projectName, description: [t.description, quoted].filter(Boolean).join('\n\n') || null,
          checklist: (t.checklist ?? []).map((x: string) => String(x).trim()).filter(Boolean), autoTags: t.autoTags ?? [],
          directions: t.directions ?? [], requiresApproval: t.requiresApproval, estimateHours: t.estimateHours ?? null,
        },
      });
    }
    if (ready.length) await this.drafts.start(own, tgId, chatId, ready, messageId);
    return ready.length > 0;
  }

  /** «Отменить» под карточкой: своя задача, первые 10 минут — в корзину. */
  private async cancel(chatId: string, own: Own, taskId: string): Promise<void> {
    const card = taskId ? await this.work.taskCard(own.tenantId, taskId) : null;
    if (!card) return this.say(chatId, { text: T.TASK_GONE });
    if (!canCancel({ createdBy: card.created_by, createdAt: card.created_at }, own.userId)) {
      return this.say(chatId, { text: T.TASK_CANCEL_LATE });
    }
    const role = (await this.bot.roleOf(own.tenantId, own.userId))?.role_code ?? 'member';
    try {
      await this.tasks.removeByPerson(own.tenantId, taskId, { userId: own.userId, role }, { reason: 'Отменено в Telegram-боте' });
      return this.say(chatId, { text: T.TASK_CANCELLED });
    } catch (e) {
      return this.say(chatId, { text: this.why(e) });
    }
  }

  // ───────────── «Принять работу / Вернуть на доработку» ─────────────

  /**
   * Работа сдана: постановщику, привязавшему Telegram, — сообщение с двумя кнопками.
   * Возвращает, кому оно ушло: им копию письма о сдаче в Telegram не дублируем.
   * Те же выключатели, что у копий писем: «о смене статуса» и «дублировать в Telegram»,
   * и тишина глубокой работы.
   */
  async approvalRequested(tenantId: string, taskId: string, actorId: string | null): Promise<string[]> {
    if (!this.sender.enabled) return [];
    try {
      const d = await this.work.decider(tenantId, taskId, actorId);
      if (!d) return [];
      const [mirror, status, quiet, card] = await Promise.all([
        this.work.prefOn(tenantId, d.user_id, MIRROR_EVENT_KEY),
        this.work.prefOn(tenantId, d.user_id, 'task.status'),
        this.inbox.isQuiet(tenantId, d.user_id).catch(() => false),
        this.work.taskCard(tenantId, taskId),
      ]);
      if (!mirror || !status || quiet || !card) return [];
      const ok = await this.send(d.chat_id, T.approvalAsk({
        taskId, title: card.title, who: card.assignee_name, project: card.project_name, base: this.base,
      }));
      return ok ? [d.user_id] : [];
    } catch (e) {
      this.log.warn(`сдача ${taskId} в Telegram: ${(e as Error).message}`);
      return [];
    }
  }

  private async approve(chatId: string, own: Own, taskId: string, cbMessageId: number | null): Promise<void> {
    if (!taskId) return this.say(chatId, { text: T.TASK_GONE });
    const role = (await this.bot.roleOf(own.tenantId, own.userId))?.role_code ?? 'member';
    try {
      // права — те же, что у REST: решает постановщик или владелец (tasks.approve)
      const t = await this.tasks.approve(own.tenantId, taskId, { userId: own.userId, role });
      this.dropButtons(chatId, cbMessageId);
      return this.say(chatId, { text: T.approved(t.title) });
    } catch (e) {
      return this.say(chatId, { text: this.why(e) });
    }
  }

  /** «Вернуть»: сначала проверяем право, потом просим причину ответом. */
  private async askReason(tgId: string, chatId: string, own: Own, taskId: string): Promise<void> {
    const card = taskId ? await this.work.taskCard(own.tenantId, taskId) : null;
    if (!card) return this.say(chatId, { text: T.TASK_GONE });
    if (card.approval_state !== 'pending') return this.say(chatId, { text: T.NOT_PENDING });
    const role = (await this.bot.roleOf(own.tenantId, own.userId))?.role_code ?? 'member';
    if (String(card.created_by ?? '') !== own.userId && role !== 'owner') return this.say(chatId, { text: T.NOT_YOURS });
    await this.work.setReturn(tgId, own.tenantId, taskId);
    await this.sender.call('sendMessage', {
      chat_id: chatId, text: `${T.RETURN_ASK}\n«${card.title}»`.slice(0, 4096),
      reply_markup: { force_reply: true, input_field_placeholder: 'Что доработать' },
    });
  }

  private async returnWithReason(tgId: string, chatId: string, own: Own, reason: string): Promise<void> {
    const p = await this.work.take(tgId, 'return');
    if (!p?.taskId || String(p.tenantId) !== own.tenantId) return this.say(chatId, { text: T.ASK_EXPIRED });
    const role = (await this.bot.roleOf(own.tenantId, own.userId))?.role_code ?? 'member';
    try {
      const t = await this.tasks.returnForRework(own.tenantId, String(p.taskId), { userId: own.userId, role }, reason.slice(0, 2000));
      return this.say(chatId, { text: T.returned(t.title) });
    } catch (e) {
      return this.say(chatId, { text: this.why(e) });
    }
  }

  // ───────────── «Фокус дня» в 09:30 ─────────────

  /**
   * Руководителям с привязанным Telegram — в 09:30 по их поясу, раз в день, по будням.
   * Если утренний голосовой бриф (09:00) сегодня уже пришёл в Telegram — фокус не шлём:
   * второе утреннее сообщение о том же — шум (решение 26.10).
   */
  async focusTick(now = new Date()): Promise<number> {
    let sent = 0;
    for (const r of await this.work.focusCandidates()) {
      const l = localParts(now, r.tz);
      if (!focusDue(l)) continue;
      if (await this.work.morningInTelegram(r.user_id, l.date)) continue;
      if (!(await this.work.claimFocus(r.user_id, l.date))) continue;
      try {
        const dayStart = zonedTime(l.date, '00:00', r.tz);
        const dayEnd = zonedTime(tomorrowOf(now, r.tz), '00:00', r.tz);
        const f = await this.work.focusFacts(r.tenant_id, r.user_id, dayStart, dayEnd, now);
        const text = focusText({
          top: f.top, topTotal: f.topTotal, risk: f.risk,
          meetings: f.meetings.map((m) => {
            const p = localParts(new Date(m.starts_at), r.tz);
            return { time: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`, title: m.title };
          }),
        });
        if (await this.send(r.chat_id, T.focusMessage(text, this.base))) sent += 1;
      } catch (e) {
        // не получилось — освобождаем день: следующий проход попробует снова
        await this.work.releaseFocus(r.user_id, l.date).catch(() => undefined);
        this.log.warn(`фокус ${r.user_id}: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  // ───────────── переезд на 4-й день ─────────────

  /** Владельцу — одно сообщение на организацию; кнопка ведёт в тот же поток заявки (b:mv). */
  async moveTick(now = new Date()): Promise<number> {
    let sent = 0;
    for (const r of await this.work.moveCandidates(now)) {
      const due = moveOfferDue({
        startedAt: r.started_at, now, localHour: localParts(now, r.tz).hour,
        imported: !!r.imported, planLead: !!r.plan_lead, sent: false,
      });
      if (!due) continue;
      if (!(await this.work.claimMoveOffer(r.tenant_id))) continue;
      if (await this.send(r.chat_id, T.moveOffer())) sent += 1;
    }
    return sent;
  }

  // ───────────── отправка ─────────────

  private why(e: unknown): string {
    if (e instanceof HttpException) {
      const s = e.getStatus();
      if (s === 403) return T.NOT_YOURS;
      if (s === 404) return T.TASK_GONE;
      if (s === 409) return T.NOT_PENDING;
      if (s < 500) return e.message;
    }
    this.log.warn(`действие в Telegram: ${(e as Error).message}`);
    return T.SOMETHING_WRONG;
  }

  private async say(chatId: string, m: { text: string; markup?: T.Keyboard }): Promise<void> {
    await this.send(chatId, m);
  }

  /** Отправить и узнать, дошло ли (null от Telegram — нет). */
  private async send(chatId: string, m: { text: string; markup?: T.Keyboard }): Promise<boolean> {
    const r = await this.sender.call('sendMessage', {
      chat_id: chatId, text: m.text.slice(0, 4096),
      ...(m.markup ? { reply_markup: m.markup } : {}),
      link_preview_options: { is_disabled: true },
    });
    return r !== null;
  }

  /** Переписать сообщение; не вышло — отправить новое. Возвращает его номер. */
  private async put(chatId: string, messageId: string | null, m: { text: string; markup: T.Keyboard }): Promise<string | null> {
    const body = { chat_id: chatId, text: m.text.slice(0, 4096), reply_markup: m.markup, link_preview_options: { is_disabled: true } };
    if (messageId) {
      const r = await this.sender.callFull('editMessageText', { ...body, message_id: Number(messageId) });
      if (r.ok || /not modified/i.test(r.description ?? '')) return messageId;
    }
    const sent = await this.sender.call<{ message_id?: number }>('sendMessage', body);
    return sent?.message_id ? String(sent.message_id) : null;
  }

  /** Решение принято — кнопки под сообщением о сдаче больше не нужны. */
  private dropButtons(chatId: string, messageId: number | null): void {
    if (!messageId) return;
    void this.sender.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }

  private typing(chatId: string): void {
    void this.sender.call('sendChatAction', { chat_id: chatId, action: 'typing' });
  }
}

/** Что из сообщения нужно для задачи. */
function inputOf(msg: any): Input {
  const text = typeof msg?.text === 'string' ? msg.text : typeof msg?.caption === 'string' ? msg.caption : undefined;
  const forwarded = isForwarded(msg);
  return {
    text,
    voice: msg?.voice?.file_id && !text?.trim() ? { fileId: String(msg.voice.file_id), duration: Number(msg.voice.duration ?? 0) } : undefined,
    forwarded,
    from: forwarded ? forwardFrom(msg) : null,
  };
}

/** Сообщение, под которым нажали кнопку, и окно, где продолжаем. */
interface Picked { id: string | null; messageId: string | null; item: Record<string, any>; report?: boolean }

/** Сообщение до выбора кнопкой: только то, что нужно задаче или дейлику. */
function slim(msg: any): Record<string, unknown> {
  return {
    message_id: msg.message_id,
    from: { id: msg.from.id },
    chat: { id: msg.chat?.id ?? msg.from.id, type: msg.chat?.type ?? 'private' },
    ...(typeof msg.text === 'string' ? { text: msg.text } : {}),
    ...(typeof msg.caption === 'string' ? { caption: msg.caption } : {}),
    ...(msg.voice?.file_id ? { voice: { file_id: String(msg.voice.file_id), duration: Number(msg.voice.duration ?? 0) } } : {}),
  };
}
