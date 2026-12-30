import { TimeTrackingService } from '../timetracking/timetracking.service';
import { SprintsService } from '../sprints/sprints.service';
import { SprintsAiService } from '../sprints/sprints-ai.service';
import { sharedSecret } from '../shared-secrets/secrets-registry';
import { AiPlanService } from '../ai-plan/ai-plan.service';
import { webUnavailableNote } from '../ai-plan/ai-plan.rules';
import { ProactiveService } from '../proactive/proactive.service';
import { WorkloadGuardService } from '../workload/workload.service';
import { FeedService } from '../feed/feed.service';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { BotAnswer, setBotAnswer } from '../../common/bot-answer-hook';
import { ClientsService } from '../clients/clients.service';
import { AppException } from '../../common/http/app-exception';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { AiService } from '../ai/ai.service';
import { TasksService } from '../tasks/tasks.service';
import { ChatsService } from '../chats/chats.service';
import { SearchService } from '../search/search.service';
import { NlService } from '../nl/nl.service';
import { AskService } from '../assistant/ask.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { FilesService } from '../files/files.service';
import { TaskCardService } from '../taskcard/taskcard.service';
import { ForecastService } from '../forecast/forecast.service';
import { AnthillAdminService } from './anthill-admin.service';
import { CalendarService } from '../calendar/calendar.service';
import { ActionRow, AnthillRepository, ScheduleRow, SkillRow, Source } from './anthill.repository';
import { buildTools, ToolContext, ToolDef } from './tools';
import { BotPromptsService } from './bot-prompts.service';
import { BotTrace, trimParams } from './bot-trace';
import { SecurityService } from '../security/security.service';
import { can, PermissionMap } from '../security/permissions';
import { TaskActivityRepository } from '../tasks/task-activity.repository';
import { AgentSettings } from './anthill-admin.service';
import { decide, maxRisk, permissionFor, policyOf, TOOL_POLICY, asksHow, wantsPreview } from './tool-policy';
import { BriefService } from './brief.service';
import { MailboxService } from '../mailbox/mailbox.service';
import { PulseService } from '../radar/pulse.service';
import { FocusSessionService } from '../focus/focus-session.service';
import { AiSettingsService } from '../ai/ai-settings.service';
import { whereText, type WhereNow } from './where-now';
import { PlatformKbService } from '../knowledge/platform-kb.service';
import { anchored, nextRun, parseSchedule, runLabel, Schedule, scheduleLabel } from './schedule-ru';
import { capButtons, answerRows, NextButton, nextSteps } from './next-steps';
import { xlsxFrom } from './xlsx';
import { detectKind, extractText } from '../knowledge/file-text';
import { decodeUploadName } from '../files/files.validation';
import { BotReminders } from '../bot-reminders/bot-reminders.service';
import { StickersService } from '../stickers/stickers.service';
import { DecisionQueueService } from '../decision-queue/decision-queue.service';
import { PresenceService } from '../presence/presence.service';
import { BillingService } from '../billing/billing.service';
import { AccountService } from '../account/account.service';
import { InvitesService } from '../team/invites.service';
import { BookingService } from '../booking/booking.service';
import { GuestLinksService } from '../media/guest-links.service';
import { NavService } from './commands/nav.service';
import { FocusDayService } from '../focus/focus-day.service';
import { DbService } from '../../database/db.service';
import { FAST_STATUS, fastCommand, FastCommand } from './commands/fast-rules';
import { meetingPhrase } from '../calendar-plus/phrase-rules';
import { buildExtraTools } from './commands/extra-tools';
import { buildFindTools } from './commands/find-tools';
import { englishQuestion } from './commands/task-stage';
import { CommitmentsService } from '../commitments/commitments.service';
import { serverIsEn } from '../../common/time/human';
import { dropRefs, joinDelta, linkRefs } from './answer-refs';

/** Что открыто у человека — для «что здесь нужно сделать» без ссылки (разд. 4–5). */
export interface PageContext { type: 'task' | 'project' | 'chat' | 'meeting'; id: string }

/** События потока: этап → дельты текста → источники и действие → конец. */
export type StreamEvent =
  | { type: 'status'; text: string }
  | { type: 'delta'; text: string; replace?: boolean }
  | { type: 'sources'; sources: Source[] }
  | { type: 'action'; action: { id: string; tool: string; preview: string; fields: { key: string; label: string; type: string }[]; values: Record<string, string> } }
  /**
   * Шаг прогона (ТЗ-18): готовое сообщение с карточкой. Шагов несколько, поэтому
   * каждый приходит целиком, а не дельтами; introId — сообщение-вступление, после
   * которого шаги встают в ленту.
   */
  | { type: 'step'; introId: string; message: { id: string; content: string; action: StepAction | null } }
  | { type: 'done'; messageId: string }
  /** #4893, п. 4: кнопки следующего шага — после ответа, до «done». */
  | { type: 'buttons'; messageId: string; buttons: NextButton[] }
  /** #5118 п. 1: «доска Сайта и поставь задачу…» — после кнопок перехода начинается второй ответ */
  | { type: 'next' }
  | { type: 'error'; text: string };

const MAX_CALLS = 4;
/** Шагов в одном прогоне: больше — это уже проект, а не просьба, и проверить его глазами трудно. */
const MAX_STEPS = 5;
/** «Глубокий анализ»: три волны по шесть вызовов — дальше растёт цена, а не польза. */
const DEEP_WAVES = 3;
const DEEP_CALLS = 6;

/** Сколько текста вложения отдаём модели: длиннее — дорого, а смысл держится в начале. */
const ATTACHMENT_MAX_CHARS = 20_000;

/**
 * QEVO Bot — оркестратор (ТЗ-6, разд. 48).
 *
 * Два вызова модели на вопрос. Первый — план: какие инструменты позвать и с
 * какими параметрами (структурированный JSON). Второй — ответ по результатам
 * инструментов, потоком, со ссылками только на то, что инструменты отдали.
 * Пишущее действие моделью не исполняется: она отдаёт параметры, мы показываем
 * карточку и ждём «Создать» (разд. 12, 49).
 *
 * Модель не видит базу. Она видит текст, который инструменты собрали от имени
 * человека, — и потому не может ни увидеть лишнего, ни сослаться на выдуманное.
 */

/**
 * #5191 п. 11: «созвон на завтра 8 по киеву» на странице бота — правилами, как в чатах:
 * час в названном поясе, показ в поясе человека, в календарь UTC. Модель пересчёт пояса
 * не делала (ставила 08:00 как есть). Фраза с участниками («с Глебом») — модели.
 */
export function meetingFast(text: string, tz: string, nowMs = Date.now()): FastCommand | null {
  if (/(?:^|\s)(?:с|со)\s+(?!утра|обеда|вечера)[а-яёa-z]{2,}/i.test(text)) return null;
  const m = meetingPhrase(text, nowMs, tz);
  if (!m) return null;
  return {
    kind: 'tool', tool: 'create_event',
    params: { title: m.title, start: new Date(m.startMs).toISOString(), end: new Date(m.startMs + m.minutes * 60_000).toISOString(), ...(m.zone ? { zone: m.zone } : {}) },
  };
}

/** #5223: ответы, где нужна сильная модель: сводки отчётов, документы, созвоны, аналитика. */
const HEAVY_TOOLS = new Set(['staff_reports', 'read_file', 'read_url', 'get_meeting', 'time_audit', 'team_pulse', 'chat_digest', 'mail_read', 'plan_sprint', 'client_overview']);

/** Название разговора, куда складываются вопросы из Telegram. */
const TELEGRAM_SESSION = 'Вопросы из Telegram';

@Injectable()
export class AnthillService implements OnModuleInit {
  private readonly log = new Logger('Anthill');
  private readonly tools: ToolDef[];

  constructor(
    private readonly repo: AnthillRepository,
    private readonly admin: AnthillAdminService,
    private readonly ai: AiService,
    private readonly security: SecurityService,
    private readonly activity: TaskActivityRepository,
    private readonly aiPlan: AiPlanService,
    tasks: TasksService, chats: ChatsService, search: SearchService, nl: NlService, ask: AskService,
    files: FilesService, taskcard: TaskCardService, forecast: ForecastService, calendar: CalendarService,
    knowledge: KnowledgeService, clients: ClientsService, briefs: BriefService, mail: MailboxService, pulse: PulseService, feed: FeedService, workload: WorkloadGuardService, proactive: ProactiveService,
    stickers: StickersService,
    reminders: BotReminders,
    private readonly nav: NavService,
    private readonly botPrompts: BotPromptsService,
    decisions: DecisionQueueService,
    db: DbService,
    @Optional() sprints?: SprintsService,
    @Optional() sprintsAi?: SprintsAiService,
    @Optional() private readonly presence?: PresenceService,
    @Optional() billing?: BillingService,
    @Optional() account?: AccountService,
    @Optional() invites?: InvitesService,
    @Optional() booking?: BookingService,
    @Optional() guests?: GuestLinksService,
    @Optional() focus?: FocusDayService,
    @Optional() focusSessions?: FocusSessionService,
    @Optional() aiSettings?: AiSettingsService,
    @Optional() platformKb?: PlatformKbService,
      @Optional() private readonly botTexts?: BotTextsService,
    // #5406, п. 9: «сколько часов команда потратила на проект X за неделю»
    @Optional() timeTracking?: TimeTrackingService,
    // #5505, п. 5: «что я обещал» — те же записи, что на вкладке «Обещания»
    @Optional() commitments?: CommitmentsService,
  ) {
    this.tools = [
      ...buildTools({ repo, admin, calendar, tasks, chats, search, nl, ask, files, taskcard, forecast, knowledge, clients, briefs, mail, pulse, feed, workload, proactive, plan: aiPlan, stickers, reminders, sprints, sprintsAi, platformKb, timeTracking }),
      // #5118 волна 1, п. 2: разделы без своих инструментов — «Входящие», тариф, рефералка, запись, приглашение;
      // волна 2: п. 3 кнопки в ответе, п. 4 подсказки агента, п. 6 «Мой день»
      ...buildExtraTools({ db, decisions, proactive, calendar, billing, account, invites, booking, guests, focus, presence, knowledge, search, focusSessions, pulse, aiSettings }),
      // #5505: задача по номеру, чат по названию и дню, сообщения по автору, обещания, пункт ТЗ из файла
      ...buildFindTools({ db, files, commitments }),
    ];
  }

  private base() { return (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, ''); }

  // ── сессии ──
  /** #5723 п. 5: «найди…» в Telegram отвечает этот же бот. */
  onModuleInit(): void {
    setBotAnswer((tenantId, user, text) => this.answerTelegram(tenantId, user, text));
  }

  private async answerTelegram(tenantId: string, user: { userId: string; role: string }, question: string): Promise<BotAnswer> {
    // разговор за сутки — один: «а кто его вёл?» понятно без повторения
    const day = Date.now() - 86_400_000;
    const last = (await this.repo.sessions(tenantId, user.userId, 20)).find((s) => s.title === TELEGRAM_SESSION && new Date(s.updated_at).getTime() > day);
    let id = last ? String(last.id) : '';
    if (!id) {
      id = String((await this.repo.createSession(tenantId, user.userId, null)).id);
      await this.repo.setTitle(id, TELEGRAM_SESSION);
    }
    let text = '';
    let links: Source[] = [];
    let action = false;
    await this.ask(tenantId, user, id, question, null, (e) => {
      if (e.type === 'delta') text = joinDelta(text, e);
      else if (e.type === 'sources') links = e.sources;
      else if (e.type === 'action') action = true;
    }, () => false);
    if (action) text = `${text}\n\nПодтвердить действие можно в QEVO.`;
    return { text: dropRefs(text).trim(), links: links.filter((l) => l.url).map((l) => ({ title: l.title, url: l.url })) };
  }

  sessions(tenantId: string, userId: string) {
    return this.repo.sessions(tenantId, userId).then((rows) => rows.map((s) => ({
      id: String(s.id), title: s.title ?? (s.first_question ? s.first_question.slice(0, 80) : 'Новый разговор'),
      messages: Number(s.messages), updatedAt: s.updated_at, context: s.context_entity_type ? { type: s.context_entity_type, id: String(s.context_entity_id) } : null,
    })));
  }

  async start(tenantId: string, userId: string, ctx?: PageContext | null) {
    const s = await this.repo.createSession(tenantId, userId, ctx ?? null);
    return { id: String(s.id) };
  }

  /** «Скачать в Excel» под ответом (#4893, п. 4): ответ — строками таблицы. */
  async exportXlsx(tenantId: string, userId: string, messageId: string) {
    const m = await this.repo.ownMessage(tenantId, userId, messageId);
    if (!m) throw AppException.notFound('Ответ не найден');
    const rows = answerRows(m.content);
    return { buffer: await xlsxFrom(rows.length ? rows : [[m.content]]), name: `qevo-bot-${new Date(m.created_at).toISOString().slice(0, 10)}.xlsx` };
  }

  async messages(tenantId: string, userId: string, sessionId: string) {
    if (!(await this.repo.session(tenantId, userId, sessionId))) throw AppException.notFound('Разговор не найден');
    await this.repo.expireStale(tenantId, userId).catch(() => undefined);
    const rows = await this.repo.messages(sessionId);
    const actions = new Map<string, ActionView>();
    for (const m of rows) if (m.action_id) {
      const a = await this.repo.action(tenantId, userId, m.action_id);
      if (a) actions.set(String(m.action_id), this.actionView(a));
    }
    return rows.map((m) => ({
      id: String(m.id), role: m.role, content: m.content, citations: m.citations ?? [], createdAt: m.created_at,
      buttons: (m.buttons as NextButton[] | null) ?? [],
      trace: (m.trace as BotTrace | null) ?? null,
      action: m.action_id
        ? (actions.get(String(m.action_id)) ?? { id: String(m.action_id), tool: '', status: 'pending', output: null, fields: [], values: {} })
        : null,
    }));
  }

  /**
   * Карточка действия для экрана: статус, что можно поправить и текущие значения.
   * Поля описывает сам инструмент — панель не знает, из чего состоит задача.
   */
  private actionView(a: Pick<ActionRow, 'id' | 'tool' | 'status' | 'output_json' | 'input_json'> & Partial<Pick<ActionRow, 'run_id' | 'auto'>>): ActionView {
    const def = this.tools.find((t) => t.name === a.tool);
    const editable = a.status === 'pending' && !!def?.edit;
    return {
      id: String(a.id), tool: a.tool, status: a.status, output: a.output_json,
      fields: editable ? (def?.fields ?? []) : [],
      values: editable ? (def?.values?.(a.input_json) ?? {}) : {},
      runId: a.run_id ? String(a.run_id) : null,
      auto: a.auto === true,
      canUndo: !!def?.undo,
    };
  }

  async remove(tenantId: string, userId: string, sessionId: string) {
    if (!(await this.repo.deleteSession(tenantId, userId, sessionId))) throw AppException.notFound('Разговор не найден');
    return { deleted: true };
  }

  /**
   * Прочитать вложение к вопросу (#4726): скриншот или фото — моделью с картинкой,
   * документ — текстом. Возвращаем текст: он уходит в вопрос контекстом, а сам файл
   * нигде не хранится — это не загрузка в библиотеку, а «посмотри вот это».
   */
  async readAttachment(
    tenantId: string, user: { userId: string; role: string },
    file: { originalname: string; mimetype: string; buffer: Buffer },
  ): Promise<{ name: string; kind: 'image' | 'doc'; text: string }> {
    const settings = await this.admin.get(tenantId);
    this.assertAgent(settings, user.role);
    await this.security.require(tenantId, user.userId, 'ai.use', 'Вам закрыт доступ к QEVO-боту — его открывает владелец организации.');
    const name = (decodeUploadName(file.originalname) || 'file').slice(0, 200);
    const mime = (file.mimetype || '').toLowerCase();
    if (/^image\/(png|jpe?g|webp|gif)$/.test(mime)) {
      const imgPrompt = await this.botPrompts.get(tenantId, 'anthill.attachment_image', user.userId);
      const out = await this.ai.generate(tenantId, imgPrompt.text, `Файл: ${name}`, 'anthill_answer', {
        promptVersionId: imgPrompt.versionId,
        images: [{ mime: mime === 'image/jpg' ? 'image/jpeg' : mime, base64: file.buffer.toString('base64') }],
        maxTokens: 1500,
      }).catch((e) => {
        this.log.warn(`вложение-картинка не прочитано: ${(e as Error).message}`);
        throw AppException.conflict('Не удалось разобрать изображение — попробуйте ещё раз или опишите словами.');
      });
      const text = String(out ?? '').trim();
      if (!text) throw AppException.conflict('На изображении ничего не удалось разобрать.');
      return { name, kind: 'image', text: text.slice(0, ATTACHMENT_MAX_CHARS) };
    }
    if (!detectKind(name, mime)) {
      throw AppException.validation('Такой файл бот пока не читает: подойдут картинки (PNG, JPG, WebP), PDF, Word, Excel и текстовые файлы.');
    }
    const r = await extractText(file.buffer, name, mime);
    if (!r) throw AppException.validation('В файле не нашлось текста — если это скан, пришлите его картинкой.');
    const cut = r.text.length > ATTACHMENT_MAX_CHARS;
    return { name, kind: 'doc', text: `${r.text.slice(0, ATTACHMENT_MAX_CHARS)}${cut ? '\n[…дальше документ обрезан]' : ''}` };
  }

  // ── вопрос ──
  async ask(
    tenantId: string, user: { userId: string; role: string }, sessionId: string,
    question: string, ctx: PageContext | null, emit: (e: StreamEvent) => void, aborted: () => boolean,
    /** Навык выбран человеком руками — тогда подбирать свой агенту не нужно. */
    forcedSkillId?: string | null,
    /** «Глубокий анализ» (ТЗ-6, разд. 25): несколько волн поиска и отчёт по разделам. */
    deep = false,
    /**
     * Под чьим именем отвечать.

     * Служба заботы говорит с клиентами не как «QEVO Bot», а как сотрудник по имени:
     * инструменты, поиск и правила про факты — те же, меняется только то, кем модель
     * себя называет и как держится. Указание приходит целиком, готовой строкой.
     */
    identity?: string | null,
    /** #4726: прочитанные вложения (скриншот, фото, документ) — текстом, см. readAttachment */
    attachments: { name: string; text: string }[] = [],
    /** #5127: песочница консоли обучения — подставить текст промпта только в этот вопрос. */
    promptOverrides: Record<string, string> | null = null,
    /** #5592 п. 4: открытый экран и телефон — чтобы кнопки назывались как на экране */
    where: WhereNow | null = null,
  ): Promise<void> {
    let text = String(question ?? '').trim();
    if (text.length < 2) throw AppException.validation('Слишком короткий вопрос');
    const session = await this.repo.session(tenantId, user.userId, sessionId);
    if (!session) throw AppException.notFound('Разговор не найден');

    /*
      Что агенту позволено в этой организации (разд. 52–53).

      Проверяем ДО того, как потратить хоть один запрос к модели, и отвечаем словами,
      а не кодом ошибки: «AI_ERROR_403» человеку не говорит ничего, а «агент выключен
      администратором» — говорит всё.
    */
    const settings = await this.admin.get(tenantId);
    this.assertAgent(settings, user.role);
    // право «ai.use» из слоя безопасности: владелец может закрыть бота отдельному человеку
    const perms = await this.security.require(tenantId, user.userId, 'ai.use', 'Вам закрыт доступ к QEVO-боту — его открывает владелец организации.');

    /*
      #5118, волна 1. Сначала — без модели и без лимита:
      п. 1 — переход по приложению («календарь на неделю», «доска Сайта», «чат с Олей»):
      ответ кнопкой «Открыть …» сразу, со страницы бота не уводим. Две просьбы в одной
      фразе — кнопки перехода, затем вторая часть идёт боту обычным путём.
      п. 2 — действия в приложении («позови инженера», «переключи на пространство X»,
      «поставь статус Фокус») — кнопка или сразу сделано, тоже без модели.
    */
    // #5191 п. 11: пояс тот же, что дальше у модели и календаря, — компьютера, иначе профиля
    const tz0 = (user as { clientTz?: string }).clientTz ?? await this.repo.userTz(tenantId, user.userId);
    let userStored = false;
    const nav = attachments.length || forcedSkillId ? null
      : await this.nav.resolve({ tenantId, userId: user.userId, role: user.role }, text).catch(() => null);
    if (nav) {
      await this.quick(tenantId, sessionId, session.title, text, nav.text, nav.buttons, emit, 'переход');
      if (!nav.rest) return;
      emit({ type: 'next' });
      userStored = true;
      text = nav.rest;
    }
    const fast: FastCommand | null = attachments.length || forcedSkillId || deep ? null
      : fastCommand(text, user.role, { now: new Date(), tz: tz0 || 'Europe/Moscow' }) ?? meetingFast(text, tz0 || 'Europe/Moscow');
    if (fast && fast.kind !== 'tool') {
      const a = await this.fastUi(tenantId, user, fast);
      await this.quick(tenantId, sessionId, session.title, userStored ? null : text, a.text, a.buttons, emit, fast.kind);
      return;
    }
    // #5118 п. 3: ответ инструмента отдаётся как есть, без модели, — лимит вопросов не тратится
    // #5523 п. 2: спросили по-английски на app.qevo.one — готовый русский список не отдаём, отвечает модель
    const english = !serverIsEn() && englishQuestion(text);
    const direct = !english && fast?.kind === 'tool' && !!this.tools.find((t) => t.name === fast.tool)?.direct;
    const spent = await this.repo.askedToday(tenantId, user.userId);
    if (!direct && spent >= settings.limits.requestsPerDay) {
      throw AppException.conflict(`На сегодня исчерпан лимит вопросов к агенту (${settings.limits.requestsPerDay}). Лимит меняется в настройках агента.`);
    }
    if (deep) {
      if (settings.limits.deepPerDay <= 0) throw AppException.forbidden('Глубокий анализ выключен администратором.');
      const deepSpent = await this.repo.deepToday(tenantId);
      if (deepSpent >= settings.limits.deepPerDay) {
        throw AppException.conflict(`На сегодня исчерпан лимит глубоких разборов (${settings.limits.deepPerDay}). Обычный вопрос по-прежнему работает.`);
      }
    }
    // #5171 п. 20: без названного пояса время — в поясе компьютера (X-Client-Tz), а не профиля
    const tctx: ToolContext = { tenantId, user, question: text, now: new Date(), base: this.base(), timezone: (user as { clientTz?: string }).clientTz ?? await this.repo.userTz(tenantId, user.userId) };
    // #5127: след ответа — что участвовало и сколько заняло; показывается под ответом («Как бот думал»)
    const t0 = Date.now();
    const trace: BotTrace = { startedAt: new Date(t0).toISOString(), ms: 0, path: 'model', fast: fast?.kind === 'tool' ? fast.tool : null, skill: null, prompts: [], plan: null, tools: [] };

    // в ленте — вопрос и имена файлов; содержимое вложений идёт модели контекстом ниже
    const named = attachments.map((a) => `📎 ${a.name}`).join('\n');
    if (!userStored) await this.repo.addMessage({ tenantId, sessionId, role: 'user', content: named ? `${text}\n${named}` : text, model: direct ? 'rules' : null });
    if (!session.title) await this.repo.setTitle(String(session.id), text);

    const history = (await this.repo.messages(sessionId, settings.limits.contextMessages)).slice(0, -1)
      .map((m) => ({ role: m.role, text: m.content.slice(0, 1200) }));

    // Контекст страницы — тем же инструментом, что и по просьбе: права те же.
    let pageText = '';
    const pageCtx = ctx ?? (session.context_entity_type ? { type: session.context_entity_type as PageContext['type'], id: String(session.context_entity_id) } : null);
    const sources: Source[] = [];
    if (pageCtx) {
      emit({ type: 'status', text: 'Смотрю, что открыто…' });
      const r = await this.runTool(tctx, pageCtx.type === 'task' ? 'get_task' : pageCtx.type === 'project' ? 'get_project' : pageCtx.type === 'meeting' ? 'get_meeting' : 'chat_recent',
        pageCtx.type === 'task' ? { taskId: pageCtx.id } : pageCtx.type === 'project' ? { project: pageCtx.id } : pageCtx.type === 'meeting' ? { meetingId: pageCtx.id } : { chatId: pageCtx.id, limit: 40 });
      if (r) { pageText = `ТЕКУЩИЙ КОНТЕКСТ (открыто у человека):\n${r.text}`; sources.push(...r.sources); }
    }
    if (attachments.length) {
      const att = attachments.map((a) => `— «${a.name}»:\n${a.text}`).join('\n\n');
      pageText = `${pageText ? `${pageText}\n\n` : ''}ВЛОЖЕНИЯ, приложенные человеком к вопросу (уже прочитаны; отвечай с опорой на них):\n${att}`;
    }
    if (aborted()) return;

    /*
      Навык (разд. 16–17): записанный порядок работы для того, что делают регулярно.

      Подбирается по запросу автоматически и называется вслух — человек должен
      видеть, ПОЧЕМУ отчёт получился именно такой формы, и уметь это отменить,
      выбрав другой навык или ни одного.
    */
    await this.ensureStarter(tenantId);
    const available = await this.repo.skills(tenantId, user.userId);
    let skill = forcedSkillId ? available.find((x) => String(x.id) === String(forcedSkillId)) ?? null : null;

    // 1. План. Инструменты урезаны по настройкам: чего нельзя, того модель и не видит —
    // так она не предложит человеку действие, которое всё равно будет отклонено.
    const web = await this.webState(tenantId, settings, perms);
    const allowed = this.tools.filter((t) => this.toolAllowed(t, settings, perms, web));
    /*
      #5118 п. 2: команда раздела узнана правилами — планировщик-модель не нужен: тот же
      инструмент, что у страницы раздела, с теми же параметрами. Цифры совпадают со
      страницей, ответ быстрее на один вызов модели. Инструмент запрещён настройками —
      обычный путь, он объяснит почему.
    */
    const fastDef = fast?.kind === 'tool' ? allowed.find((t) => t.name === fast.tool) : null;
    if (!fastDef) emit({ type: 'status', text: 'Думаю, где искать…' });
    else emit({ type: 'status', text: FAST_STATUS[fastDef.name] ?? STATUS_OF[fastDef.name] ?? 'Собираю данные…' });
    const plan = fastDef && fast?.kind === 'tool'
      ? (fastDef.kind === 'write'
        ? { calls: [] as { tool: string; params: Record<string, unknown> }[], actions: [{ tool: fast.tool, params: fast.params }], skill: null as string | null }
        : { calls: [{ tool: fast.tool, params: fast.params }], actions: [] as { tool: string; params: Record<string, unknown> }[], skill: null as string | null })
      // #5223: выбрать инструменты — быстрая модель (глубокий анализ — основная): этот шаг шёл 8–12 с
      : await this.plan(tenantId, text, deep ? history : history.slice(-3), pageText, skill ? [] : available, allowed, tctx.timezone ?? null, promptOverrides, !deep && !forcedSkillId);
    // #5610: вопрос «как…» — объяснить по справочнику, а не ставить напоминание
    if (!fastDef && plan.actions.length && asksHow(text)) plan.actions = [];
    trace.planMs = Date.now() - t0;
    if (aborted()) return;
    trace.plan = {
      calls: plan.calls.map((c: { tool: string; params: Record<string, unknown> }) => ({ tool: c.tool, params: trimParams(c.params) })),
      actions: plan.actions.map((a: { tool: string; params: Record<string, unknown> }) => ({ tool: a.tool, params: trimParams(a.params) })),
      skill: plan.skill, byRules: !!fastDef,
    };
    if ('prompt' in plan && plan.prompt) trace.prompts.push(plan.prompt);
    if (!skill && plan.skill) skill = available.find((x) => String(x.id) === String(plan.skill)) ?? null;
    if (skill) {
      emit({ type: 'status', text: `Работаю по навыку «${skill.name}»…` });
      void this.repo.skillUsed(String(skill.id)).catch(() => undefined);
    }

    /*
      2. Инструменты.

      Обычный вопрос — одна волна: спросили, нашли, ответили. «Глубокий анализ» —
      до трёх волн: после каждой агент смотрит на найденное и решает, чего не
      хватает. Именно так человек и разбирается в незнакомом проекте — не одним
      запросом, а несколькими, уточняющими. Волны ограничены сверху: без предела
      разбор уходит в часы и в деньги, а полезного добавляет всё меньше.
    */
    trace.skill = skill ? skill.name : null;
    const used: { tool: string; params: Record<string, unknown> }[] = [];
    const findings: string[] = [];
    // #5118 п. 3: кнопки к строкам ответа — от инструмента, у модели номеров нет
    const toolButtons: NextButton[] = [];
    const waves = deep ? DEEP_WAVES : 1;
    const perWave = deep ? DEEP_CALLS : MAX_CALLS;
    let calls = plan.calls;
    /*
      Пустой план — не повод отказывать человеку.

      «Как ставятся задачи?» планировщик считал разговором без данных и не звал
      ничего; ответчик, которому велено говорить только по найденному, честно выдавал
      «не нашёл подтверждения в данных QEVO» — при том, что ответ лежал в
      справочнике. Прежде чем отказать, заглядываем туда: поиск по базе знаний стоит
      одного эмбеддинга и почти всегда уместнее отказа.
    */
    if (!calls.length && !plan.actions.length) calls = [{ tool: 'how_to', params: { q: text } }];
    /*
      #5223: быстрая модель плана на «Сколько длится пробный период?» звала только «мой тариф»,
      на «Сколько стоит QEVO на 10 человек?» — интернет, и бот отвечал «не нашёл», хотя ответ
      лежит в справочнике. Вопрос без действий — справочник всегда рядом: один поиск, доли секунды.
    */
    else if (!fastDef && !plan.actions.length && !calls.some((c: { tool: string }) => c.tool === 'how_to') && allowed.some((t) => t.name === 'how_to')) {
      calls = [{ tool: 'how_to', params: { q: text } }, ...calls];
    }
    for (let wave = 0; wave < waves; wave += 1) {
      if (!calls.length) break;
      for (const call of calls.slice(0, perWave)) {
        const def = this.tools.find((t) => t.name === call.tool && t.kind === 'read');
        if (!def) continue;
        const label = STATUS_OF[call.tool] ?? 'Проверяю данные…';
        emit({ type: 'status', text: deep ? `Шаг ${wave + 1} из ${waves}: ${label}` : label });
        const tStart = Date.now();
        const r = await this.runTool(tctx, call.tool, call.params);
        trace.tools.push({
          tool: call.tool, params: trimParams(call.params), ms: Date.now() - tStart,
          chars: r?.text.length ?? 0, sources: r?.sources.length ?? 0,
          ...(r && r.text.startsWith('Не удалось получить данные') ? { error: true } : {}),
        });
        if (!r) continue;
        used.push({ tool: call.tool, params: call.params });
        findings.push(`[${call.tool}]\n${r.text}`);
        sources.push(...r.sources);
        if (r.buttons?.length) toolButtons.push(...r.buttons);
        if (aborted()) return;
      }
      if (!deep || wave === waves - 1) break;
      emit({ type: 'status', text: 'Смотрю, чего не хватает…' });
      const nw = await this.nextWave(tenantId, text, findings, used, promptOverrides);
      calls = nw.calls;
      trace.prompts.push({ key: 'anthill.next_wave', version: nw.version });
      if (aborted()) return;
    }

    /*
      #5118 п. 2–3: команда раздела с direct-инструментом — ответ человеку как есть: быстро,
      цифры те же, что на странице, кнопки действий у строк. Модель не вызывается.
    */
    if (fastDef?.direct && !english && findings.length) {
      const answer = enQuotes(findings.map((f) => f.replace(/^\[[^\]]+\]\n/, '')).join('\n\n'));
      const uniqD = dedupeSources(sources);
      const msg = await this.repo.addMessage({ tenantId, sessionId, role: 'assistant', content: answer, citations: uniqD, tools: used, model: 'rules', trace: { ...trace, path: 'rules', ms: Date.now() - t0 } });
      emit({ type: 'delta', text: answer });
      if (uniqD.length) emit({ type: 'sources', sources: uniqD });
      const btns = capButtons(toolButtons, nextSteps({ question: text, used, findings, tz: tctx.timezone ?? null }));
      if (btns.length) {
        await this.repo.setMessageButtons(String(msg.id), btns).catch(() => undefined);
        emit({ type: 'buttons', messageId: String(msg.id), buttons: btns });
      }
      emit({ type: 'done', messageId: String(msg.id) });
      await this.repo.touch(sessionId);
      return;
    }

    /*
      ТЗ-33 §7: человек явно просит интернет (ссылка, «найди в интернете», «сайт»), а его
      нет — это главное, что нужно сказать. Кладём объяснение первой находкой: иначе
      модель отвечает «в базе знаний не нашлось», и человек не узнаёт, что дело в тарифе.
    */
    if (web.note && WANTS_WEB.test(text)) findings.unshift(`[интернет]\n${web.note}`);

    // 3. Действия — карточки на подтверждение (или сразу, где это разрешено), без ответа моделью
    if (plan.actions.length) {
      const done = await this.actOn(tctx, settings, sessionId, text, plan.actions, used, findings, emit);
      if (done) return;
    }

    // 4. Ответ потоком, только по найденному
    emit({ type: 'status', text: 'Формирую ответ…' });
    const uniq = dedupeSources(sources);
    const numbered = uniq.map((s, i) => `[${i + 1}] ${s.title}`).join('\n');
    const memory = await this.memoryLines(tenantId, user.userId);
    // #5223: короткая подсказка — последние 3 реплики; глубокому анализу и навыкам — весь контекст
    const payload = JSON.stringify({
      question: text, history: deep || skill ? history : history.slice(-3), page: pageText || null,
      where_user_is: whereText(where),
      memory: memory.length ? memory : null,
      skill: skill ? { name: skill.name, steps: skill.steps, output: skill.output } : null,
      findings: findings.length ? findings.join('\n\n') : 'Инструменты ничего не нашли.',
      sources: numbered || 'нет',
      // ТЗ-33 §7: почему интернета нет — чтобы ответ был «это в Расширенном», а не «ничего не нашёл»
      internet: web.note,
      now: nowLocal(tctx.now, tctx.timezone ?? null),
    });
    let answer = '';
    const tAnswer = Date.now();
    try {
      // #5127: инструкции — из PromptOps (владелец правит их в «Настройки бота → Промпты»)
      const rules = await this.botPrompts.get(tenantId, 'anthill.answer_rules', user.userId, promptOverrides);
      const deepPrompt = deep ? await this.botPrompts.get(tenantId, 'anthill.deep', user.userId, promptOverrides) : null;
      const who = identity ?? (await this.botPrompts.get(tenantId, 'anthill.identity', user.userId, promptOverrides)).text;
      const answerPrompt = deepPrompt ?? rules;
      trace.prompts.push({ key: deepPrompt ? 'anthill.deep' : 'anthill.answer_rules', version: answerPrompt.version });
      const system = (deepPrompt ? deepPrompt.text : `${who} ${rules.text}`)
        + (english ? '\n\nThe question is in English. Write the whole answer in English, whatever language the findings are in. Keep every item, number, person and date from the findings; keep task titles and links exactly as they are.' : '');
      // #5171 п. 3: стрим оборвался — провайдер присылает ответ целиком с replace, иначе на экране был кусок + весь ответ
      /*
        #5223: простой вопрос (не глубокий анализ, без навыка и вложений, найдено немного,
        не сводка отчётов и не чтение документа) — быстрая модель: первые слова через 1–2 с.
        Сильная модель — для глубокого анализа, документов и сводок.
      */
      // #5242: порог 40 тыс. знаков (был 16): справочник + поиск по базе часто дают 16–20 тыс., и простой
      // вопрос уходил сильной модели — 28 с вместо 2–6; быстрая модель читает такой объём без потерь
      // #5487 п. 1: навык, который бот подобрал сам, — не повод ждать минуту: «Проверка просроченного» отвечала
      // 64 с. Сильная модель — когда навык выбрал человек
      const heavy = deep || !!forcedSkillId || attachments.length > 0 || findings.join('').length > 40000
        || used.some((u) => HEAVY_TOOLS.has(u.tool)) || process.env.ANTHILL_FAST_ANSWER === 'off';
      trace.answerFast = !heavy;
      answer = await this.ai.generateStream(tenantId, system, payload, (d, meta) => { if (aborted()) return; if (meta?.replace) { answer = d; emit({ type: 'delta', text: d, replace: true }); } else { answer += d; emit({ type: 'delta', text: d }); } }, deep ? 'anthill_deep' : 'anthill_answer', { params: { max_tokens: deep ? 4000 : 2500 }, promptVersionId: answerPrompt.versionId, ...(heavy ? {} : { fast: true }) });
    } catch (e) {
      this.log.warn(`answer: ${(e as Error).message}`);
      if (!answer) { emit({ type: 'error', text: 'Не удалось получить ответ от модели. Попробуйте снова.' }); return; }
    }
    // #5341: ссылка «[5]» без источника — модель сослалась на номер, которого в списке нет; убираем и на экране
    // #5605: сноска — только с источником, который можно открыть; номера — как в списке под ответом
    const refs = linkRefs(answer, uniq);
    const clean = enQuotes(tablesToLists(screenNames(dropTechLines(refs.text))));
    if (clean !== answer) { answer = clean; emit({ type: 'delta', text: answer, replace: true }); }
    const cited = refs.cited.length ? refs.cited : uniq.filter((s) => s.url).slice(0, 5);
    const msg = await this.repo.addMessage({
      tenantId, sessionId, role: 'assistant', content: answer, citations: cited, tools: used,
      trace: { ...trace, answer: { feature: deep ? 'anthill_deep' : 'anthill_answer', ms: Date.now() - tAnswer, chars: answer.length }, ms: Date.now() - t0 },
    });
    emit({ type: 'sources', sources: cited });
    // #4893, п. 4: ответ заканчивается кнопками действия, а не «скажите, что дальше»; #5118 п. 3 — сначала кнопки к строкам
    const buttons = capButtons(toolButtons, nextSteps({ question: text, used, findings, tz: tctx.timezone ?? null }));
    if (buttons.length) {
      await this.repo.setMessageButtons(String(msg.id), buttons).catch(() => undefined);
      emit({ type: 'buttons', messageId: String(msg.id), buttons });
    }
    emit({ type: 'done', messageId: String(msg.id) });
    await this.repo.touch(sessionId);
    // Память — после ответа и в стороне: человек не должен ждать, пока агент
    // осмыслит разговор, а сбой осмысления не должен портить уже полученный ответ.
    void this.learn(tenantId, user.userId, sessionId, text).catch(() => undefined);
  }

  /**
   * #5118: ответ без модели — переход или действие в приложении. В ленте остаётся как
   * обычный разговор, но помечен `model='rules'`: лимит вопросов такие реплики не тратят.
   * `question` null — вопрос уже записан (вторая часть составной фразы).
   */
  private async quick(
    tenantId: string, sessionId: string, title: string | null, question: string | null, answer: string, buttons: NextButton[], emit: (e: StreamEvent) => void,
    kind = 'переход',
  ): Promise<void> {
    const t0 = Date.now();
    if (question) {
      await this.repo.addMessage({ tenantId, sessionId, role: 'user', content: question, model: 'rules' });
      if (!title) await this.repo.setTitle(sessionId, question);
    }
    // #5127: след и у ответа без модели — видно, что это было правило, а не нейросеть
    const trace: BotTrace = { startedAt: new Date(t0).toISOString(), ms: Date.now() - t0, path: 'rules', fast: kind, skill: null, prompts: [], plan: null, tools: [] };
    const msg = await this.repo.addMessage({ tenantId, sessionId, role: 'assistant', content: answer, model: 'rules', trace });
    if (buttons.length) await this.repo.setMessageButtons(String(msg.id), buttons).catch(() => undefined);
    emit({ type: 'delta', text: answer });
    if (buttons.length) emit({ type: 'buttons', messageId: String(msg.id), buttons });
    emit({ type: 'done', messageId: String(msg.id) });
    await this.repo.touch(sessionId);
  }

  /** #5127: инструменты бота для консоли обучения — только описание, без выполнения. */
  /** #5309, п. 4: правки описаний инструментов (что читает модель) — по имени инструмента. */
  private async toolTexts(tenantId: string): Promise<Map<string, Record<string, unknown>>> {
    return this.botTexts ? this.botTexts.effective('tool', tenantId).catch(() => new Map()) : new Map();
  }

  toolCatalog() {
    return this.tools.map((t) => ({ name: t.name, kind: t.kind, description: t.description, params: t.params, direct: !!t.direct }));
  }

  /** #5118 п. 4: «Что агент сделал за неделю» — блок в «Автопилотах» вместо отдельного журнала. */
  agentWeek(tenantId: string, userId: string) {
    return this.repo.agentWeek(tenantId, userId);
  }

  /** #5118 п. 2: действия в самом приложении — кнопкой или сразу. */
  private async fastUi(tenantId: string, user: { userId: string; role: string }, fast: Exclude<FastCommand, { kind: 'tool' }>): Promise<{ text: string; buttons: NextButton[] }> {
    const v = { tenantId, userId: user.userId, role: user.role };
    if (fast.kind === 'space') return this.nav.spaceButtons(v, fast.name);
    if (fast.kind === 'status') {
      if (!this.presence) return { text: 'Статус присутствия сейчас недоступен.', buttons: [] };
      await this.presence.setStatus(tenantId, user.userId, fast.status);
      const word = fast.status === 'busy' ? 'занят — коллеги увидят, что вы в фокусе' : fast.status === 'away' ? 'отошёл' : 'свободен';
      return { text: `Готово: статус «${word}».`, buttons: [{ kind: 'nav', label: 'Профиль', href: '/profile' }] };
    }
    if (fast.action === 'call') {
      const ids = await this.nav.teamIds(v);
      if (!ids.length) return { text: 'Звать некого: в пространстве пока нет других сотрудников.', buttons: [] };
      return { text: fast.text, buttons: [{ kind: 'ui', label: fast.label, action: 'call', arg: ids.join(',') }] };
    }
    if (fast.action === 'connect_mail') return { text: fast.text, buttons: [{ kind: 'connect_mail', label: fast.label, resume: '' }] };
    return { text: fast.text, buttons: [{ kind: 'ui', label: fast.label, action: 'support' }] };
  }

  // ── память (ТЗ-6, разд. 20–21) ──

  /** Строки памяти для подсказки модели: коротко и без мусора. */
  private async memoryLines(tenantId: string, userId: string): Promise<string[]> {
    const rows = await this.repo.memories(tenantId, userId, 20);
    return rows.map((m) => `${m.type === 'preference' ? 'предпочтение' : 'тема'}: ${m.title} — ${m.content}`);
  }

  /**
   * Что запомнить из реплики.
   *
   * Только то, что переживёт разговор: как человек работает и над чем работает.
   * Разовые вопросы («какие задачи просрочены») памятью не становятся — иначе она
   * за неделю превращается в свалку, а подсказка модели — в шум.
   */
  private async learn(tenantId: string, userId: string, sessionId: string, question: string): Promise<void> {
    if (!(await this.repo.memoryAuto(tenantId, userId))) return;
    let raw = '';
    try {
      const mem = await this.botPrompts.get(tenantId, 'anthill.memory', userId);
      raw = await this.ai.generate(tenantId, mem.text, question.slice(0, 1500), 'anthill_memory', { promptVersionId: mem.versionId });
    }
    catch { return; }
    const json = extractJson(`{"facts":${raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1) || '[]'}}`);
    const facts = Array.isArray(json?.facts) ? json.facts : [];
    for (const f of facts.slice(0, 3)) {
      const type = f?.type === 'preference' ? 'preference' : 'topic';
      const title = String(f?.title ?? '').trim().slice(0, 160);
      const content = String(f?.content ?? '').trim().slice(0, 600);
      if (title.length < 3 || content.length < 3) continue;
      await this.repo.rememberFact({ tenantId, userId, type, title, content, source: 'auto', sessionId });
    }
  }

  memories(tenantId: string, userId: string) {
    return this.repo.memories(tenantId, userId).then((rows) => rows.map(memoryView));
  }

  async addMemory(tenantId: string, userId: string, type: 'preference' | 'topic', title: string, content: string) {
    return memoryView(await this.repo.rememberFact({ tenantId, userId, type, title, content, source: 'manual' }));
  }

  async updateMemory(tenantId: string, userId: string, id: string, title: string, content: string) {
    const row = await this.repo.updateMemory(tenantId, userId, id, title, content);
    if (!row) throw AppException.notFound('Запись памяти не найдена');
    return memoryView(row);
  }

  async forget(tenantId: string, userId: string, id: string) {
    if (!(await this.repo.forget(tenantId, userId, id))) throw AppException.notFound('Запись памяти не найдена');
    return { deleted: true };
  }

  // ── навыки (разд. 16–19) ──

  async skills(tenantId: string, userId: string) {
    await this.ensureStarter(tenantId);
    const rows = await this.repo.skills(tenantId, userId);
    return rows.map((x) => skillView(x, userId));
  }

  /**
   * Стартовый набор — при первом открытии каталога.
   *
   * Заводится кодом, а не миграцией: организации появляются каждый день, и набор,
   * вписанный в миграцию один раз, достался бы только тем, кто существовал в день
   * выкладки. Один раз на организацию: дальше каталог живёт своей жизнью, и если
   * набор удалили — значит, он не нужен, возвращать его насильно нельзя.
   */
  private async ensureStarter(tenantId: string): Promise<void> {
    if (await this.repo.hasSkills(tenantId)) return;
    for (const s of STARTER_SKILLS) {
      await this.repo.createCommonSkill({ tenantId, ...s, inputs: s.inputs ?? [] }).catch(() => undefined);
    }
  }

  async addSkill(tenantId: string, userId: string, i: {
    name: string; description?: string; whenToUse?: string; steps: string[]; inputs?: string[]; output?: string; visibility?: 'private' | 'company';
  }) {
    const { limits } = await this.admin.get(tenantId);
    const mine = (await this.repo.skills(tenantId, userId)).filter((x) => String(x.owner_id ?? '') === String(userId));
    if (mine.length >= limits.maxSkills) {
      throw AppException.conflict(`Больше ${limits.maxSkills} навыков заводить нельзя — удалите ненужные или попросите поднять лимит.`);
    }
    const steps = i.steps.map((x) => String(x).trim()).filter(Boolean).slice(0, 15);
    if (steps.length < 1) throw AppException.validation('У навыка должен быть хотя бы один шаг');
    const row = await this.repo.createSkill({
      tenantId, ownerId: userId, name: i.name.trim().slice(0, 120),
      description: (i.description ?? '').slice(0, 500), whenToUse: (i.whenToUse ?? '').slice(0, 500),
      steps, inputs: (i.inputs ?? []).slice(0, 10), output: (i.output ?? '').slice(0, 500),
      visibility: i.visibility === 'company' ? 'company' : 'private',
    });
    return skillView(row, userId);
  }

  async editSkill(tenantId: string, userId: string, id: string, p: {
    name?: string; description?: string; whenToUse?: string; steps?: string[]; output?: string;
    visibility?: 'private' | 'company'; status?: 'active' | 'archived';
  }) {
    const row = await this.repo.updateSkill(tenantId, userId, id, {
      name: p.name ?? null, description: p.description ?? null, whenToUse: p.whenToUse ?? null,
      steps: p.steps ? p.steps.map((x) => String(x).trim()).filter(Boolean).slice(0, 15) : null,
      output: p.output ?? null, visibility: p.visibility ?? null, status: p.status ?? null,
    });
    // Навык компании из стартового набора чужой всем: его правит владелец, а его нет.
    if (!row) throw AppException.notFound('Навык не найден или он не ваш — сделайте копию под себя');
    return skillView(row, userId);
  }

  async removeSkill(tenantId: string, userId: string, id: string) {
    if (!(await this.repo.deleteSkill(tenantId, userId, id))) {
      throw AppException.notFound('Навык не найден или он не ваш');
    }
    return { deleted: true };
  }

  /** «Скопировать под себя»: общий навык — основа, дальше человек правит его как свой. */
  async forkSkill(tenantId: string, userId: string, id: string) {
    const src = await this.repo.skill(tenantId, userId, id);
    if (!src) throw AppException.notFound('Навык не найден');
    const row = await this.repo.createSkill({
      tenantId, ownerId: userId, name: `${src.name} (моя копия)`.slice(0, 120),
      description: src.description, whenToUse: src.when_to_use,
      steps: src.steps ?? [], inputs: src.inputs ?? [], output: src.output, visibility: 'private',
    });
    return skillView(row, userId);
  }

  /** Пояс человека — для сводок секретаря «по его часам». */
  userTz(tenantId: string, userId: string) {
    return this.repo.userTz(tenantId, userId);
  }

  // ── регулярные задачи (разд. 15) ──

  schedules(tenantId: string, userId: string) {
    return Promise.all([this.repo.schedules(tenantId, userId), this.repo.userTz(tenantId, userId)])
      .then(([rows, tz]) => rows.map((r) => scheduleView(r, tz)));
  }

  /**
   * Завести регулярную задачу.
   *
   * Расписание разбираем правилами из той же фразы, которой человек её просил:
   * «каждый понедельник в 9:00 — список просроченных». Инструкцию оставляем целиком:
   * агент выполняет её так же, как если бы её задали вопросом в чате.
   */
  async addSchedule(tenantId: string, user: { userId: string }, i: { title: string; instruction: string; phrase?: string | null }) {
    const { limits } = await this.admin.get(tenantId);
    const mine = await this.repo.schedules(tenantId, user.userId);
    if (mine.length >= limits.maxScheduled) {
      throw AppException.conflict(`Больше ${limits.maxScheduled} регулярных задач заводить нельзя — удалите ненужные или попросите поднять лимит.`);
    }
    const parsed = parseSchedule(i.phrase || i.instruction);
    if (!parsed) throw AppException.validation('Не понял расписание — скажите, например, «каждый понедельник в 9:00»');
    const tz = await this.repo.userTz(tenantId, user.userId);
    const schedule = anchored(parsed, new Date(), tz);
    const row = await this.repo.createSchedule({
      tenantId, userId: user.userId,
      title: i.title.slice(0, 160), instruction: i.instruction.slice(0, 2000),
      schedule: schedule as unknown as Record<string, unknown>,
      nextRunAt: nextRun(schedule, new Date(), tz),
    });
    return scheduleView(row, tz);
  }

  async patchSchedule(tenantId: string, userId: string, id: string, p: {
    title?: string; instruction?: string; phrase?: string; status?: 'active' | 'paused' | 'done';
  }) {
    const cur = await this.repo.schedule(tenantId, userId, id);
    if (!cur) throw AppException.notFound('Регулярная задача не найдена');
    let schedule: Schedule | null = null;
    if (p.phrase) {
      schedule = parseSchedule(p.phrase);
      if (!schedule) throw AppException.validation('Не понял расписание — скажите, например, «каждую пятницу в 17:00»');
      schedule = anchored(schedule, new Date(), await this.repo.userTz(tenantId, userId));
    }
    // Сняли с паузы или сменили расписание — следующий запуск считаем заново:
    // иначе задача просыпается в момент, о котором человек уже передумал.
    const revive = schedule || (p.status === 'active' && cur.status !== 'active');
    const row = await this.repo.updateSchedule(tenantId, userId, id, {
      title: p.title ?? null,
      instruction: p.instruction ?? null,
      schedule: schedule ? (schedule as unknown as Record<string, unknown>) : null,
      status: p.status ?? null,
      nextRunAt: revive ? nextRun(schedule ?? (cur.schedule as unknown as Schedule), new Date(), await this.repo.userTz(tenantId, userId)) : null,
    });
    return scheduleView(row!, await this.repo.userTz(tenantId, userId));
  }

  async removeSchedule(tenantId: string, userId: string, id: string) {
    if (!(await this.repo.deleteSchedule(tenantId, userId, id))) throw AppException.notFound('Регулярная задача не найдена');
    return { deleted: true };
  }

  /**
   * Один прогон регулярной задачи — тем же путём, что и вопрос человека.
   *
   * Результат ложится в СВОЮ нитку разговора: у задачи «каждый понедельник» своя
   * история, и по ней видно, как менялась картина неделя к неделе.
   */
  async runSchedule(row: ScheduleRow & { timezone: string | null; role: string }): Promise<{ text: string; sessionId: string }> {
    const user = { userId: String(row.user_id), role: row.role };
    let sessionId = row.session_id ? String(row.session_id) : '';
    if (!sessionId || !(await this.repo.session(String(row.tenant_id), user.userId, sessionId))) {
      const s = await this.repo.createSession(String(row.tenant_id), user.userId, null);
      sessionId = String(s.id);
      await this.repo.setTitle(sessionId, row.title);
      await this.repo.attachSession(String(row.id), sessionId);
    }
    let text = '';
    await this.ask(String(row.tenant_id), user, sessionId, row.instruction, null, (e) => {
      if (e.type === 'delta') text = joinDelta(text, e);
    }, () => false);
    return { text: text.trim(), sessionId };
  }

  /** Созревшие задачи — уже «занятые» этим процессом (см. claimDue). */
  async scheduleDue(): Promise<(ScheduleRow & { timezone: string | null; role: string })[]> {
    const rows = await this.repo.claimDue();
    const out: (ScheduleRow & { timezone: string | null; role: string })[] = [];
    for (const row of rows) {
      const meta = await this.repo.userMeta(String(row.tenant_id), String(row.user_id));
      out.push({ ...row, timezone: meta?.timezone ?? null, role: meta?.role ?? 'member' });
    }
    return out;
  }

  async afterRun(row: ScheduleRow & { timezone: string | null }, result: string | null, error: string | null) {
    const when = nextRun(row.schedule as unknown as Schedule, new Date(), row.timezone);
    await this.repo.finishRun(String(row.id), when, result ? result.slice(0, 4000) : null, error);
  }

  private async runTool(ctx: ToolContext, name: string, params: Record<string, unknown>) {
    const def = this.tools.find((t) => t.name === name);
    if (!def?.run) return null;
    try { return await def.run(ctx, params ?? {}); }
    catch (e) {
      this.log.warn(`tool ${name}: ${(e as Error).message}`);
      return { text: `Не удалось получить данные (${name}): ${(e as Error).message}`, sources: [] };
    }
  }

  /** План — структурированный JSON от модели; сломанный JSON = ответ без инструментов. */
  private async plan(
    tenantId: string, question: string, history: { role: string; text: string }[], page: string,
    skills: SkillRow[] = [], allowed?: ToolDef[], tz: string | null = null, overrides: Record<string, string> | null = null,
    fast = false,
  ) {
    // #5309, п. 4: описания инструментов — с правками из «Обучения агента»
    const td = await this.toolTexts(tenantId);
    const catalog = (allowed ?? this.tools).map((t) => ({ name: t.name, kind: t.kind, description: String(td.get(t.name)?.description ?? t.description), params: (td.get(t.name)?.params as typeof t.params | undefined) ?? t.params }));
    const skillList = skills.map((x) => ({ id: String(x.id), name: x.name, when: x.when_to_use }));
    const prompt = await this.botPrompts.get(tenantId, 'anthill.plan', undefined, overrides);
    const raw = await this.ai.generate(tenantId, prompt.text, JSON.stringify({ question, history, page: page || null, tools: catalog, skills: skillList, now: nowLocal(new Date(), tz) }), 'anthill_plan', { promptVersionId: prompt.versionId, ...(fast ? { fast: true, maxTokens: 800 } : {}) });
    const json = extractJson(raw);
    const calls = Array.isArray(json?.calls) ? json.calls.filter((c: any) => c && typeof c.tool === 'string').map((c: any) => ({ tool: String(c.tool), params: (c.params && typeof c.params === 'object') ? c.params : {} })) : [];
    // «actions» — список шагов; старое «action» (один шаг) понимаем по-прежнему
    const rawActions: any[] = Array.isArray(json?.actions) ? json.actions : json?.action ? [json.action] : [];
    const actions = rawActions
      .filter((a: any) => a && typeof a.tool === 'string')
      .slice(0, MAX_STEPS)
      .map((a: any) => ({ tool: String(a.tool), params: (a.params && typeof a.params === 'object') ? a.params : {} }));
    const skill = json?.skill ? String(json.skill) : null;
    return { calls, actions, skill, prompt: { key: 'anthill.plan', version: prompt.version } };
  }

  /**
   * Вторая и третья волна поиска: чего не хватает после уже найденного.
   *
   * Спрашиваем модель коротко и получаем только вызовы инструментов. Пустой ответ —
   * законный: значит, данных достаточно, и лишний круг только сожжёт деньги.
   */
  private async nextWave(
    tenantId: string, question: string, findings: string[], used: { tool: string; params: Record<string, unknown> }[], overrides: Record<string, string> | null = null,
  ): Promise<{ calls: { tool: string; params: Record<string, unknown> }[]; version: number | null }> {
    const td = await this.toolTexts(tenantId);
    const catalog = this.tools.filter((t) => t.kind === 'read')
      .map((t) => ({ name: t.name, description: String(td.get(t.name)?.description ?? t.description), params: (td.get(t.name)?.params as typeof t.params | undefined) ?? t.params }));
    let raw = '';
    let version: number | null = null;
    try {
      const prompt = await this.botPrompts.get(tenantId, 'anthill.next_wave', undefined, overrides);
      version = prompt.version;
      raw = await this.ai.generate(tenantId, prompt.text, JSON.stringify({
        question,
        alreadyCalled: used.map((u) => u.tool),
        found: findings.join('\n\n').slice(0, 12000),
        tools: catalog,
      }), 'anthill_deep', { promptVersionId: prompt.versionId });
    } catch { return { calls: [], version }; }
    const json = extractJson(raw);
    if (!Array.isArray(json?.calls)) return { calls: [], version };
    const calls = json.calls
      .filter((c: any) => c && typeof c.tool === 'string')
      .map((c: any) => ({ tool: String(c.tool), params: (c.params && typeof c.params === 'object') ? c.params : {} }));
    return { calls, version };
  }

  // ── действия ──

  /** Бот включён и роли человека открыт — проверяется и при вопросе, и при подтверждении. */
  private assertAgent(settings: AgentSettings, role: string) {
    if (!settings.enabled) throw AppException.forbidden('QEVO-бот выключен администратором организации.');
    if (!settings.allowedRoles.includes(role)) throw AppException.forbidden('У вашей роли нет доступа к QEVO-боту. Попросите владельца включить его вашей роли.');
  }

  /**
   * Можно ли показывать инструмент модели.
   *
   * Чего нельзя, того модель и не видит — так она не предложит действие, которое всё
   * равно будет отклонено. Права человека — те же, что в слое безопасности: бот не
   * может прочитать или сделать больше, чем человек сам на экране.
   */
  /**
   * Интернет для этого вопроса (ТЗ-33): тариф → выключатель владельца → право роли →
   * ключ → остаток кредитов. Нет хоть одного — веб-инструментов у модели нет вовсе
   * (§18: запрет в наборе инструментов, а не в просьбе к модели), а `note` объясняет
   * ей, что сказать человеку.
   */
  /** #4893, п. 6: есть ли интернет по тарифу — для статуса направлений в каталоге. */
  async webAvailable(tenantId: string): Promise<boolean> {
    return !!(await this.aiPlan.capabilities(tenantId).catch(() => ({} as Record<string, boolean>)))['ai.web_search'];
  }

  private async webState(tenantId: string, settings: AgentSettings, perms: PermissionMap): Promise<{ search: boolean; fetch: boolean; note: string | null }> {
    const off = (reason: Parameters<typeof webUnavailableNote>[0]) => ({ search: false, fetch: false, note: webUnavailableNote(reason) });
    const caps = await this.aiPlan.capabilities(tenantId);
    if (!caps['ai.web_search']) return off((await this.aiPlan.webBlockReason(tenantId)) ?? 'plan');
    if (!settings.webSearch) return off('off');
    if (!can(perms, 'ai.web.use')) return off('role');
    const own = await this.admin.webSearchKey(tenantId);
    // свой ключ клиента — поиск без нашего лимита; чтение страниц всё равно по кредитам
    const limited = (await this.aiPlan.webBlockReason(tenantId)) === 'limit';
    const search = !!(own || sharedSecret('TAVILY_API_KEY')) && (!!own || !limited);
    const fetch = caps['ai.web_fetch'] && !limited;
    if (!search && !fetch) return off(limited ? 'limit' : 'no_key');
    return { search, fetch, note: null };
  }

  private toolAllowed(t: ToolDef, settings: AgentSettings, perms: PermissionMap, web: { search: boolean; fetch: boolean } = { search: false, fetch: false }): boolean {
    if (t.kind === 'write' && !settings.actionsAllowed) return false;
    if (!settings.filesAllowed && (t.name === 'read_file' || t.name === 'list_files' || t.name === 'create_document')) return false;
    // #4893, п. 5: CRM (сделки, карточка клиента) — до релиза бот ими не пользуется и не обещает
    if (t.name === 'search_clients' || t.name === 'client_overview') return false;
    if (t.name === 'web_search' && !web.search) return false;
    if (t.name === 'read_url' && !web.fetch) return false;
    // Календарь (встреча, перенос, отмена) раньше прятался за выключателем «интеграции»;
    // теперь им управляет группа «Календарь» в автономности — с подтверждением по умолчанию.
    const pol = policyOf(t.name);
    if (pol.group !== 'read' && settings.autonomy[pol.group] === 'off') return false;
    const need = typeof pol.permission === 'string' ? pol.permission : null;
    if (need && !can(perms, need)) return false;
    return true;
  }

  /**
   * Действия из плана: один шаг — как раньше, карточкой; несколько — прогоном.
   *
   * Каждый шаг решается отдельно по правилам (tool-policy.decide):
   * - «suggest» — бот только называет, что сделал бы, кнопки нет;
   * - «confirm» — карточка, человек правит и жмёт «Создать»;
   * - «auto» — выполняется сразу, под ним «Отменить». Только то, что не задевает других.
   * Возвращает false, если ни один шаг не удалось даже подготовить, — тогда ответит модель.
   */
  private async actOn(
    tctx: ToolContext, settings: AgentSettings, sessionId: string, intent: string,
    planned: { tool: string; params: Record<string, unknown> }[],
    used: { tool: string; params: Record<string, unknown> }[], findings: string[], emit: (e: StreamEvent) => void,
  ): Promise<boolean> {
    const { tenantId, user } = tctx;
    emit({ type: 'status', text: planned.length > 1 ? `Готовлю шаги: ${planned.length}…` : 'Готовлю карточку…' });
    const prepared: PreparedStep[] = [];
    for (const step of planned) {
      const def = this.tools.find((t) => t.name === step.tool && t.kind === 'write');
      if (!def?.preview) continue;
      try {
        const pv = await def.preview(tctx, step.params);
        const mode = decide(def.name, pv.params, settings.autonomy, wantsPreview(intent));
        if (mode === 'off') continue;
        prepared.push({ def, text: pv.text, params: pv.params, mode });
      } catch (e) {
        findings.push(`[${def.name}] не удалось подготовить: ${(e as Error).message}`);
      }
    }
    if (!prepared.length) return false;

    // Один шаг — прежний путь: так его понимает и приложение, выпущенное до прогонов.
    if (prepared.length === 1) {
      const { msgId, view, content } = await this.placeStep(tctx, sessionId, null, 1, prepared[0], used);
      emit({ type: 'delta', text: content });
      if (view && view.status === 'pending') {
        emit({ type: 'action', action: { id: view.id, tool: view.tool, preview: content, fields: view.fields, values: view.values } });
      }
      emit({ type: 'done', messageId: msgId });
      await this.repo.touch(sessionId);
      return true;
    }

    const run = await this.repo.createRun({
      tenantId, userId: user.userId, sessionId, intent, steps: prepared.length,
      risk: maxRisk(prepared.map((p) => policyOf(p.def.name).risk)),
    });
    const n = prepared.length;
    const word = plural(n, 'шаг', 'шага', 'шагов');
    const intro = prepared.some((p) => p.mode === 'confirm')
      ? `Разложил на ${n} ${word}. Проверьте каждый — если нужно, поправьте — и подтвердите по одному или все сразу.`
      : `Разложил на ${n} ${word}.`;
    const introMsg = await this.repo.addMessage({ tenantId, sessionId, role: 'assistant', content: intro, tools: used });
    emit({ type: 'delta', text: intro });
    let i = 0;
    for (const p of prepared) {
      i += 1;
      const { msgId, view, content } = await this.placeStep(tctx, sessionId, String(run.id), i, p, null);
      emit({ type: 'step', introId: String(introMsg.id), message: { id: msgId, content, action: view } });
    }
    await this.refreshRun(String(run.id));
    emit({ type: 'done', messageId: String(introMsg.id) });
    await this.repo.touch(sessionId);
    return true;
  }

  /**
   * #5176: кнопка фонового помощника → действие бота в разговоре «Фоновый помощник».
   * Тот же путь, что у шага прогона: preview → режим по настройкам автономности → карточка
   * или выполнение. forceConfirm — код требует «Да» (задача на другого, срок, клиент), даже
   * если организация разрешила боту действовать сам.
   */
  async actFromAgent(
    tenantId: string, user: { userId: string; role: string }, sessionId: string, tool: string,
    params: Record<string, unknown>, forceConfirm: boolean,
  ): Promise<{ messageId: string; status: 'done' | 'pending' | 'suggest' | 'failed'; text: string; action: StepAction | null }> {
    const settings = await this.admin.get(tenantId);
    this.assertAgent(settings, user.role);
    const def = this.tools.find((t) => t.name === tool && t.kind === 'write');
    if (!def?.preview) throw AppException.validation('Такого действия у бота нет');
    const tctx: ToolContext = { tenantId, user, now: new Date(), base: this.base(), timezone: await this.repo.userTz(tenantId, user.userId) };
    const pv = await def.preview(tctx, params);
    let mode = decide(def.name, pv.params, settings.autonomy, false);
    if (mode === 'off') throw AppException.conflict('Такие действия бота выключены в организации');
    if (forceConfirm && mode === 'auto') mode = 'confirm';
    const { msgId, view, content } = await this.placeStep(tctx, sessionId, null, 1, { def, text: pv.text, params: pv.params, mode }, null);
    await this.repo.touch(sessionId);
    const status = !view ? 'suggest' : view.status === 'done' ? 'done' : view.status === 'pending' ? 'pending' : 'failed';
    return { messageId: msgId, status, text: content, action: view };
  }

  /** Один шаг в ленту: сообщение + действие (карточка, уже выполненное или только предложение). */
  private async placeStep(
    tctx: ToolContext, sessionId: string, runId: string | null, stepNo: number, p: PreparedStep,
    used: { tool: string; params: Record<string, unknown> }[] | null,
  ): Promise<{ msgId: string; view: StepAction | null; content: string }> {
    const { tenantId, user } = tctx;
    const prefix = runId ? `Шаг ${stepNo}. ` : '';
    if (p.mode === 'suggest') {
      const content = `${prefix}${p.text}\n\nЭто только предложение: такие действия бот сам не выполняет — так настроено в организации. Если согласны, сделайте вручную.`;
      const msg = await this.repo.addMessage({ tenantId, sessionId, role: 'assistant', content, tools: used });
      return { msgId: String(msg.id), view: null, content };
    }
    const action = await this.repo.createAction({
      tenantId, sessionId, userId: user.userId, tool: p.def.name, input: p.params,
      runId, stepNo: runId ? stepNo : null, risk: policyOf(p.def.name).risk, auto: p.mode === 'auto',
    });
    let content = `${prefix}${p.text}`;
    if (p.mode === 'auto') {
      const r = await this.execute(tctx, action);
      content = r.ok ? `${prefix}${r.text}` : `${prefix}${p.text}\n\nНе получилось: ${r.text}`;
    }
    const msg = await this.repo.addMessage({ tenantId, sessionId, role: 'assistant', content, tools: used, actionId: String(action.id) });
    const fresh = await this.repo.action(tenantId, user.userId, String(action.id));
    return { msgId: String(msg.id), view: this.actionView(fresh ?? action), content };
  }

  /**
   * Выполнить действие.
   *
   * Права человека проверяются ЗДЕСЬ, в момент выполнения, а не при подготовке
   * карточки: между ними могли пройти дни, и права за это время могли отобрать.
   * Ошибка не бросается наружу: в прогоне сбой одного шага не должен ронять остальные.
   */
  private async execute(tctx: ToolContext, action: ActionRow): Promise<{ ok: boolean; text: string; output?: Record<string, unknown>; sources?: Source[] }> {
    const { tenantId, user } = tctx;
    const claimed = await this.repo.claimAction(String(action.id));
    if (!claimed) return { ok: false, text: 'Это действие уже обработано' };
    const def = this.tools.find((t) => t.name === claimed.tool);
    try {
      if (!def?.execute) throw new Error('Такое действие больше недоступно');
      const settings = await this.admin.get(tenantId);
      this.assertAgent(settings, user.role);
      const perms = await this.security.permissionsOf(tenantId, user.userId);
      if (!can(perms, 'ai.use')) throw new Error('Вам закрыт доступ к QEVO-боту');
      if (!this.toolAllowed(def, settings, perms)) throw new Error('Такие действия бота сейчас выключены в организации');
      const need = permissionFor(def.name, claimed.input_json);
      if (need && !can(perms, need)) throw new Error(`У вас нет права «${need}» — бот действует только в пределах ваших прав`);
      const r = await def.execute(tctx, claimed.input_json);
      await this.repo.finishAction(String(claimed.id), 'done', r.output);
      await this.trail(tenantId, user.userId, def.name, String(claimed.id), r.output);
      return { ok: true, text: r.text, output: r.output, sources: r.sources };
    } catch (e) {
      const msg = (e as Error).message;
      await this.repo.finishAction(String(claimed.id), 'failed', null, msg);
      return { ok: false, text: msg };
    } finally {
      if (claimed.run_id) await this.refreshRun(String(claimed.run_id));
    }
  }

  /**
   * След «через QEVO Bot» в истории задачи (ТЗ-13 §52, ТЗ-18 §15).
   *
   * Без него правка бота в истории неотличима от ручной, и на вопрос «кто перенёс
   * срок?» история отвечает именем человека, который, может быть, этого и не помнит.
   */
  private async trail(tenantId: string, userId: string, tool: string, actionId: string, output: Record<string, unknown> | undefined) {
    const taskId = output?.taskId ? String(output.taskId) : null;
    if (!taskId) return;
    try {
      if (tool === 'create_task') await this.repo.markTaskByAi(tenantId, taskId);
      await this.activity.log(tenantId, taskId, userId, 'via_bot', { tool, actionId });
    } catch (e) {
      this.log.warn(`trail ${tool}: ${(e as Error).message}`);
    }
  }

  /** Статус прогона — по его шагам: ждёт, пока есть неподтверждённые; иначе итог. */
  private async refreshRun(runId: string) {
    const steps = await this.repo.runActions(runId);
    const st = steps.map((a) => a.status);
    let status: string;
    if (st.some((x) => x === 'pending')) status = 'waiting_confirmation';
    else if (st.some((x) => x === 'running')) status = 'running';
    else if (st.every((x) => x === 'rejected')) status = 'cancelled';
    else if (st.some((x) => x === 'done' || x === 'undone')) status = 'completed';
    else status = 'failed';
    const failed = steps.filter((a) => a.status === 'failed').map((a) => `${a.tool}: ${a.error ?? ''}`).join('; ');
    await this.repo.setRunStatus(runId, status, failed || null);
  }

  async confirm(tenantId: string, user: { userId: string; role: string }, actionId: string) {
    const action = await this.repo.action(tenantId, user.userId, actionId);
    if (!action) throw AppException.notFound('Действие не найдено');
    if (action.status !== 'pending') throw AppException.conflict('Это действие уже обработано');
    const def = this.tools.find((t) => t.name === action.tool);
    const tctx: ToolContext = { tenantId, user, now: new Date(), base: this.base(), timezone: await this.repo.userTz(tenantId, user.userId) };
    const r = await this.execute(tctx, action);
    if (!r.ok) throw AppException.conflict(`Не удалось выполнить: ${r.text}. Ваши данные сохранены — можно повторить.`);
    if (action.session_id) {
      await this.repo.addMessage({ tenantId, sessionId: String(action.session_id), role: 'assistant', content: r.text, citations: r.sources });
      await this.repo.touch(String(action.session_id));
    }
    return { status: 'done', text: r.text, output: r.output, sources: r.sources, canUndo: !!def?.undo };
  }

  /**
   * «Выполнить все шаги» в прогоне: оставшиеся шаги по порядку.
   *
   * Сбой шага не останавливает следующие — шаги независимы по построению (так велено
   * планировщику), а остановка на середине оставила бы человека гадать, что сделано.
   * Итог — одним сообщением: что получилось и что нет.
   */
  async confirmRun(tenantId: string, user: { userId: string; role: string }, runId: string) {
    const run = await this.repo.run(tenantId, user.userId, runId);
    if (!run) throw AppException.notFound('Прогон не найден');
    const pending = (await this.repo.runActions(runId)).filter((a) => a.status === 'pending');
    if (!pending.length) throw AppException.conflict('Подтверждать уже нечего — все шаги обработаны');
    const tctx: ToolContext = { tenantId, user, now: new Date(), base: this.base(), timezone: await this.repo.userTz(tenantId, user.userId) };
    const results: { id: string; step: number; status: 'done' | 'failed'; text: string }[] = [];
    for (const a of pending) {
      const r = await this.execute(tctx, a);
      results.push({ id: String(a.id), step: Number(a.step_no ?? 0), status: r.ok ? 'done' : 'failed', text: r.text });
    }
    const ok = results.filter((r) => r.status === 'done').length;
    const lines = results.map((r) => `${r.status === 'done' ? '✓' : '✗'} Шаг ${r.step}: ${r.text}`);
    const text = `${ok === results.length ? 'Готово' : `Сделано ${ok} из ${results.length}`}.\n${lines.join('\n')}`;
    if (run.session_id) {
      await this.repo.addMessage({ tenantId, sessionId: String(run.session_id), role: 'assistant', content: text });
      await this.repo.touch(String(run.session_id));
    }
    const fresh = await this.repo.run(tenantId, user.userId, runId);
    return { status: fresh?.status ?? 'completed', text, results };
  }

  async rejectRun(tenantId: string, user: { userId: string }, runId: string) {
    const run = await this.repo.run(tenantId, user.userId, runId);
    if (!run) throw AppException.notFound('Прогон не найден');
    for (const a of await this.repo.runActions(runId)) {
      if (a.status === 'pending') await this.repo.finishAction(String(a.id), 'rejected');
    }
    await this.refreshRun(runId);
    return { status: 'cancelled' };
  }

  /**
   * «Редактировать» в карточке: человек правит поля до создания.
   *
   * Переспрашивать модель ради одного слова дольше, чем исправить рукой, поэтому
   * правка идёт мимо модели — и карточка в истории переписывается на месте, чтобы
   * при следующем открытии разговора на экране было то, что подтвердили.
   */
  async edit(tenantId: string, user: { userId: string; role: string }, actionId: string, patch: Record<string, string>) {
    const action = await this.repo.action(tenantId, user.userId, actionId);
    if (!action) throw AppException.notFound('Действие не найдено');
    if (action.status !== 'pending') throw AppException.conflict('Это действие уже обработано');
    const def = this.tools.find((t) => t.name === action.tool);
    if (!def?.edit) throw AppException.conflict('Это действие правке не поддаётся');
    const tctx: ToolContext = { tenantId, user, now: new Date(), base: this.base(), timezone: await this.repo.userTz(tenantId, user.userId) };
    let r: { text: string; params: Record<string, unknown> };
    try { r = await def.edit(tctx, action.input_json, patch); }
    catch (e) { throw AppException.validation((e as Error).message); }
    await this.repo.updateActionInput(String(action.id), r.params);
    await this.repo.setActionMessageText(String(action.id), r.text);
    return { id: String(action.id), preview: r.text, values: def.values?.(r.params) ?? {} };
  }

  async reject(tenantId: string, user: { userId: string }, actionId: string) {
    const action = await this.repo.action(tenantId, user.userId, actionId);
    if (!action) throw AppException.notFound('Действие не найдено');
    if (action.status === 'pending') await this.repo.finishAction(String(action.id), 'rejected');
    if (action.run_id) await this.refreshRun(String(action.run_id));
    return { status: 'rejected' };
  }

  async undo(tenantId: string, user: { userId: string; role: string }, actionId: string) {
    const action = await this.repo.action(tenantId, user.userId, actionId);
    if (!action) throw AppException.notFound('Действие не найдено');
    if (action.status !== 'done') throw AppException.conflict('Отменить можно только выполненное действие');
    const def = this.tools.find((t) => t.name === action.tool);
    if (!def?.undo) throw AppException.conflict('Это действие не отменяется — сделайте вручную');
    // откат — тоже действие от имени человека: права проверяем на момент отката
    const need = permissionFor(def.name, action.input_json);
    if (need) await this.security.require(tenantId, user.userId, need, `Отменить не получится: у вас больше нет права «${need}»`);
    const text = await def.undo({ tenantId, user, now: new Date(), base: this.base() }, action.output_json ?? {});
    await this.repo.finishAction(String(action.id), 'undone');
    if (action.session_id) await this.repo.addMessage({ tenantId, sessionId: String(action.session_id), role: 'assistant', content: text });
    return { status: 'undone', text };
  }

  async actions(tenantId: string, userId: string) {
    await this.repo.expireStale(tenantId, userId).catch(() => undefined);
    const rows = await this.repo.actions(tenantId, userId);
    /*
      #5061: «Ждут вашего решения: Создать задачу · Да · Отмена» — без названия, исполнителя и
      срока «Да» нажимали вслепую. Задача лежит во вложенном input.task, имена — по номерам.
    */
    const taskOf = (a: { tool: string; input_json: unknown }) => {
      const inp = (a.input_json ?? {}) as Record<string, unknown>;
      return a.tool === 'create_task' ? ((inp.task ?? inp) as Record<string, unknown>) : null;
    };
    const tasks = rows.map(taskOf);
    const str = (x: unknown) => (x === null || x === undefined || x === '' ? null : String(x));
    const names = await this.repo.names(
      tenantId,
      tasks.map((t) => str(t?.assigneeId)).filter((x): x is string => !!x),
      tasks.map((t) => str(t?.projectId)).filter((x): x is string => !!x),
    );
    return rows.map((a, i) => {
      const t = tasks[i];
      const assigneeId = str(t?.assigneeId);
      const projectId = str(t?.projectId);
      return {
        id: String(a.id), tool: a.tool, status: a.status, input: a.input_json, output: a.output_json, error: a.error, createdAt: a.created_at,
        ...(t ? {
          preview: {
            title: str(t.title),
            assigneeName: assigneeId ? names.users.get(assigneeId) ?? null : null,
            deadline: str(t.deadline ?? t.deadlineAt),
            projectName: projectId ? names.projects.get(projectId) ?? null : null,
          },
        } : {}),
      };
    });
  }

  async feedback(tenantId: string, userId: string, messageId: string, vote: 1 | -1, reason?: string | null, comment?: string | null) {
    const owner = await this.repo.messageOwner(tenantId, messageId);
    if (!owner || String(owner.user_id) !== String(userId)) throw AppException.notFound('Сообщение не найдено');
    await this.repo.feedback({ tenantId, messageId, userId, vote, reason, comment });
    return { ok: true };
  }
}

function skillView(x: SkillRow, userId: string) {
  return {
    id: String(x.id), name: x.name, description: x.description, whenToUse: x.when_to_use,
    steps: x.steps ?? [], inputs: x.inputs ?? [], output: x.output,
    visibility: x.visibility, uses: Number(x.uses), version: Number(x.version),
    mine: String(x.owner_id ?? '') === String(userId),
    /** Общий навык компании: показывается всем, правится только владельцем. */
    shared: x.visibility === 'company',
  };
}

function memoryView(m: { id: string; type: string; title: string; content: string; source: string; updated_at: Date }) {
  return { id: String(m.id), type: m.type, title: m.title, content: m.content, source: m.source, updatedAt: m.updated_at };
}

/*
  #5028: «сейчас» для модели — в поясе человека и с подсказкой формата. Раньше уходило время
  сервера (UTC) без пояса: «встреча в 15» считалась от него и сохранялась на 3 часа позже.
*/
function nowLocal(now: Date, tz: string | null): string {
  const zone = tz || 'Europe/Moscow';
  const shown = now.toLocaleString('ru-RU', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `${shown} (часовой пояс человека: ${zone}). Все даты и время в параметрах инструментов — МЕСТНОЕ время человека в формате ISO без смещения, например 2026-11-25T15:00. Не переводи в UTC и не добавляй Z.${serverIsEn() ? EN_TIME_RULE : ''}`;
}
/** #5398 п. 1, #5417 п. 1: в EN бот пишет время так же, как интерфейс, и в поясе профиля. */
const EN_TIME_RULE = ' In replies to the person write times in 12-hour format without a leading zero ("1:46 PM") and dates as "Dec 18" (with the year only if it is not this year), always in the person\'s time zone above — exactly as given in tool results; never 24-hour time, never UTC, no "12/18/2026".';

function scheduleView(s: ScheduleRow, tz: string | null = null) {
  const sched = s.schedule as unknown as Schedule;
  return {
    id: String(s.id), title: s.title, instruction: s.instruction,
    // #4893: время — в поясе расписания с подписью («по будням в 18:00 МСК»), не браузера
    // #5427 п. 4: время — по поясу профиля, без приписки «МСК»
    schedule: sched, label: scheduleLabel(sched), status: s.status,
    nextRunAt: s.status === 'active' ? s.next_run_at : null,
    nextRunLabel: s.status === 'active' && s.next_run_at ? runLabel(new Date(s.next_run_at), tz) : null,
    lastRunAt: s.last_run_at, lastResult: s.last_result, lastError: s.last_error,
    runs: Number(s.runs), sessionId: s.session_id ? String(s.session_id) : null,
  };
}

/** Карточка действия, как её видит панель. */
export interface ActionView {
  id: string;
  tool: string;
  status: string;
  output: Record<string, unknown> | null;
  fields: { key: string; label: string; type: string }[];
  values: Record<string, string>;
  /** Шаг прогона: по нему панель собирает «Выполнить все шаги». */
  runId?: string | null;
  /** Выполнено само (режим auto) — под ним только «Отменить». */
  auto?: boolean;
  canUndo?: boolean;
}
type StepAction = ActionView;

/** Шаг, подготовленный к ленте: карточка уже собрана, режим решён правилами. */
interface PreparedStep { def: ToolDef; text: string; params: Record<string, unknown>; mode: 'suggest' | 'confirm' | 'auto' }

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10; const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** Просьба, которой нужен интернет: ссылка, сайт, «найди в интернете», конкуренты. */
const WANTS_WEB = /https?:\/\/|www\.|интернет|в сети|сайт|гугл|google|загугли|конкурент|web/i;

const STATUS_OF: Record<string, string> = {
  search_tasks: 'Ищу задачи…', work_report: 'Собираю отчёт…', get_task: 'Читаю задачу…', search_messages: 'Ищу в переписке…',
  chat_recent: 'Читаю чат…', whats_missed: 'Собираю пропущенное…', get_project: 'Смотрю проект…',
  search_meetings: 'Ищу встречи…', get_meeting: 'Читаю итоги встречи…', team_status: 'Считаю по доскам…', global_search: 'Ищу по всему…',
  list_files: 'Смотрю вложения…', read_file: 'Читаю файл…',
  web_search: 'Ищу в интернете…', read_url: 'Открываю страницу…',
  find_slots: 'Ищу свободное время…', my_events: 'Смотрю календарь…',
  my_day: 'Собираю ваш день…', time_audit: 'Считаю неделю…',
  chat_digest: 'Разбираю переписку…', staff_reports: 'Собираю отчёты сотрудников…', unanswered: 'Ищу, кто не ответил…',
  team_pulse: 'Смотрю пульс команды…', mail_inbox: 'Разбираю почту…', mail_search: 'Ищу в почте…', mail_read: 'Читаю письмо…',
};

function extractJson(raw: string): any {
  const s = String(raw ?? '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : s;
  const start = body.indexOf('{'); const end = body.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

function dedupeSources(list: Source[]): Source[] {
  const seen = new Set<string>(); const out: Source[] = [];
  for (const s of list) { const k = `${s.kind}:${s.id}`; if (!seen.has(k)) { seen.add(k); out.push(s); } }
  return out.slice(0, 40);
}

/**
 * #5495 п. 5: таблица разметкой («| Task | Due |») в чате видна палками. Каждая строка таблицы —
 * пункт списка: первая ячейка жирным, остальные — «Заголовок: значение».
 */
export function tablesToLists(answer: string): string {
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
  const isRow = (l: string | undefined) => !!l && /^\s*\|.*\|\s*$/.test(l);
  const isRule = (l: string | undefined) => !!l && l.includes('-') && l.includes('|') && /^[\s|:-]+$/.test(l);
  const lines = answer.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i]) || !isRule(lines[i + 1])) { out.push(lines[i]); continue; }
    const head = cells(lines[i]);
    i += 1;
    while (isRow(lines[i + 1])) {
      i += 1;
      const c = cells(lines[i]);
      const from = /^(#|№|\d+)$/.test(c[0]) && c.length > 1 ? 1 : 0; // номер строки списку не нужен
      const rest = c.slice(from + 1).map((v, k) => (v && !/^[-—–]$/.test(v) ? `${head[from + 1 + k] ? `${head[from + 1 + k]}: ` : ''}${v}` : '')).filter(Boolean);
      const first = c[from].replace(/^\*\*(.*)\*\*$/, '$1');
      out.push(`- ${/\]\(/.test(first) ? first : `**${first}**`}${rest.length ? ` — ${rest.join(', ')}` : ''}`);
    }
  }
  return out.join('\n');
}

/** #5413 п. 2: в EN кавычки “ ”, как в интерфейсе: модель и справка иногда пишут «Profile» → «Notifications». */
export function enQuotes(answer: string, en = serverIsEn()): string {
  // \u00AB/\u00BB, а не сами знаки: сборка EN заменяет « » на “ ” во всём тексте, и в регулярках тоже
  return en ? answer.replace(/\u00AB/g, '\u201C').replace(/\u00BB/g, '\u201D') : answer;
}

/**
 * #5398 п. 2: служебные хвосты ответа модели — разделитель «---» и строка «Источники: данные
 * отчёта [1–10]» — человеку не нужны: источники и так показаны ссылками под ответом.
 */
export function dropTechLines(answer: string): string {
  return dropToolWords(answer).split('\n')
    .filter((l) => !/^\s*(?:-{3,}|_{3,}|\*{3,}|—)\s*$/.test(l) && !/^\s*[*_]*(?:Источники|Источник|Sources?)[*_]*\s*:/i.test(l))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * #5487 п. 3: имена инструментов и «findings» — внутренняя кухня («Что нашёл: hub_news в findings»).
 * Строка только о них уходит целиком; в осмысленной строке убираем сами слова вместе со скобками.
 */
const TOOL_WORD = `(?:${[...new Set([...Object.keys(TOOL_POLICY), ...Object.keys(STATUS_OF), ...Object.keys(FAST_STATUS)])].filter((n) => n.includes('_')).join('|')}|findings?)`;
export function dropToolWords(answer: string): string {
  const has = new RegExp(`(?<![A-Za-z0-9_/.-])${TOOL_WORD}(?![A-Za-z0-9_/-])`, 'i');
  if (!has.test(answer)) return answer;
  const word = `[\`*"'«“\\[]*(?<![A-Za-z0-9_/.-])${TOOL_WORD}(?![A-Za-z0-9_/-])[\`*"'»”\\]]*`;
  return answer.split('\n').flatMap((line) => {
    if (!has.test(line)) return [line];
    const rest = line
      .replace(new RegExp(`\\s*\\((?:[^()]*\\s)?${word}[^()]*\\)`, 'gi'), '')
      .replace(new RegExp(`\\s*(?:(?:в|из|по|через|с помощью|данным|данные|инструмент[а-яё]*)\\s+)*${word}`, 'gi'), '')
      .replace(/\s+([.,;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trimEnd();
    // осталась только подводка («Что нашёл:», «Использовал:») — строки нет
    const words = rest.replace(/^[\s>*#-]+/, '').match(/[\p{L}\p{N}]+/gu) ?? [];
    return words.length <= 2 || /:\s*$/.test(rest) ? [] : [rest];
  }).join('\n');
}

/**
 * #5487 п. 5: раздел в меню называется «Настройки», а личные настройки открываются через своё имя
 * внизу слева. Старое имя осталось в истории разговоров и правках владельца — приводим к экрану.
 */
export function screenNames(answer: string): string {
  if (!answer.includes('Личн')) return answer;
  return answer
    .replace(/(?:«Ещё»\s*→\s*)?«?Личный кабинет»?\s*→\s*(«?)Профиль/g, 'меню под вашим именем внизу слева → $1Профиль')
    .replace(/Личный кабинет/g, 'Настройки').replace(/Личном кабинете/g, 'Настройках').replace(/личном кабинете/g, 'настройках');
}

/** Из ответа берём только те источники, на которые модель сослалась номером [n]; без ссылок — первые пять. */
/**
 * Четыре сценария, которые спрашивают чаще всего (разд. 16).
 *
 * Это не «примеры для галочки»: по ним видно, из чего вообще состоит навык, и
 * первый свой человек обычно пишет, глядя на них.
 */
const STARTER_SKILLS: {
  name: string; description: string; whenToUse: string; steps: string[]; output: string; inputs?: string[];
}[] = [
  {
    name: 'Еженедельный отчёт по проекту',
    description: 'Что сделано за неделю, что застряло и что впереди — одним письмом.',
    whenToUse: 'просят отчёт по проекту за неделю, итоги недели, статус проекта',
    steps: [
      'Собрать задачи проекта, закрытые за последние 7 дней',
      'Собрать задачи в работе и просроченные',
      'Найти решения и договорённости в чате проекта и на митах за неделю',
      'Собрать одним текстом: Сделано · В работе · Риски · Планы на следующую неделю',
      'Сослаться на задачи номерами',
    ],
    inputs: ['проект'],
    output: 'Короткий отчёт по разделам со ссылками на задачи',
  },
  {
    name: 'Подготовка к миту',
    description: 'О чём говорить и что спросить — до встречи, а не после.',
    whenToUse: 'просят подготовиться к встрече, к созвону, к миту с клиентом',
    steps: [
      'Найти прошлые миты по этой теме и их итоги',
      'Поднять открытые задачи и договорённости, которые обещали к этой встрече',
      'Найти нерешённые вопросы в переписке по теме',
      'Собрать повестку из 3–6 пунктов и список вопросов',
    ],
    inputs: ['тема встречи или проект'],
    output: 'Повестка и вопросы к встрече',
  },
  {
    name: 'Проверка просроченного',
    description: 'Что горит прямо сейчас и что с этим делать.',
    whenToUse: 'спрашивают про просроченные задачи, что горит, где мы отстаём',
    steps: [
      'Собрать просроченные задачи человека и его команды',
      'Сгруппировать по проектам и по тому, насколько просрочено',
      'Для каждой указать, чего она ждёт: исполнителя, решения, согласования',
      'Предложить, что перенести, а что снять',
    ],
    output: 'Список просроченного с причинами и предложениями',
  },
  {
    name: 'Задача разработчику',
    description: 'Постановка, по которой можно начать работу, не переспрашивая.',
    whenToUse: 'просят поставить задачу разработчику, оформить требование, описать баг',
    steps: [
      'Уточнить, что именно сломано или что нужно сделать',
      'Собрать описание: что происходит, что должно происходить, где воспроизводится',
      'Добавить чек-лист проверки готовности',
      'Предложить исполнителя и срок',
    ],
    inputs: ['суть задачи'],
    output: 'Карточка задачи с описанием и чек-листом',
  },
];
