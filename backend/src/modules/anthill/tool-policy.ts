import { Permission } from '../security/permissions';

/**
 * Правила для каждого инструмента QEVO Bot (ТЗ-18, §5 и §16).
 *
 * Раньше у инструмента было только «читает / пишет». Этого мало, чтобы решить три
 * вопроса перед действием: какое право должно быть у человека, насколько опасно
 * действие и задевает ли оно других людей. Ответы живут здесь, одной таблицей, —
 * чтобы их можно было прочитать глазами и проверить тестом, а не искать по 28
 * инструментам.
 */

/** Уровень риска (§5). FINANCIAL и LEGAL появятся вместе с такими инструментами. */
export type Risk = 'read' | 'low_write' | 'high_write' | 'destructive';

/** Группа действий — по ней владелец задаёт автономность (§4). */
export type ToolGroup = 'read' | 'self' | 'tasks' | 'messages' | 'calendar' | 'documents' | 'mail';
export type WriteGroup = Exclude<ToolGroup, 'read'>;

/**
 * Режим автономности группы.
 *
 * Пять уровней ТЗ (DISABLED · SUGGEST · DRAFT · CONFIRM_BEFORE_ACTION · AUTO) у нас
 * сходятся в четыре: карточка бота — это и есть черновик, который человек правит и
 * подтверждает, поэтому DRAFT и CONFIRM — одно и то же.
 */
export type AutonomyMode = 'off' | 'suggest' | 'confirm' | 'auto';
export type Autonomy = Record<WriteGroup, AutonomyMode>;

export const WRITE_GROUPS: WriteGroup[] = ['self', 'tasks', 'messages', 'calendar', 'documents', 'mail'];

/**
 * По умолчанию всё — с подтверждением, кроме того, что касается только самого
 * человека: напоминание себе или запись в память удобнее получить сразу, а
 * «Отменить» под ними остаётся.
 */
export const DEFAULT_AUTONOMY: Autonomy = {
  self: 'auto', tasks: 'confirm', messages: 'confirm', calendar: 'confirm', documents: 'confirm',
  // черновик в свой ящик — сразу (ТЗ §4: «черновик ответа → AUTO»); отправка — всегда с подтверждением
  mail: 'auto',
};

type Params = Record<string, unknown>;

export interface ToolPolicy {
  risk: Risk;
  group: ToolGroup;
  /** Какое право нужно человеку. Функция — когда право зависит от того, куда направлено действие. */
  permission?: Permission | ((p: Params) => Permission | null);
  /**
   * Задевает ли действие других людей: чужая задача, сообщение коллеге, встреча с
   * участниками. Такое никогда не выполняется само — решение заказчика 07.10.
   */
  affectsOthers: boolean | ((p: Params) => boolean);
  /**
   * Всегда карточкой «Включить / Отмена», что бы ни стояло в автономности (#4893, п. 3):
   * регулярная задача работает без человека неделями — включает её только он сам.
   */
  alwaysConfirm?: boolean;
}

const READ: ToolPolicy = { risk: 'read', group: 'read', affectsOthers: false };

export const TOOL_POLICY: Record<string, ToolPolicy> = {
  search_tasks: { ...READ, permission: 'task.view' },
  get_task: { ...READ, permission: 'task.view' },
  search_clients: { ...READ, permission: 'client.view' },
  client_overview: { ...READ, permission: 'client.view' },
  search_messages: { ...READ, permission: 'chat.view' },
  chat_recent: { ...READ, permission: 'chat.view' },
  whats_missed: { ...READ, permission: 'chat.view' },
  get_project: { ...READ, permission: 'project.view' },
  search_meetings: READ,
  get_meeting: READ,
  team_status: { ...READ, permission: 'task.view' },
  global_search: READ,
  how_to: READ,
  // интернет (ТЗ-33): кроме права роли — тариф «Расширенный», это решает AnthillService.webState
  web_search: { ...READ, permission: 'ai.web.use' },
  read_url: { ...READ, permission: 'ai.web.use' },
  list_files: { ...READ, permission: 'file.download' },
  read_file: { ...READ, permission: 'file.download' },
  find_slots: READ,
  my_day: READ,
  team_pulse: { ...READ, permission: 'radar.view' },
  news_today: READ,
  chat_digest: { ...READ, permission: 'chat.view' },
  staff_reports: { ...READ, permission: 'chat.view' },
  unanswered: { ...READ, permission: 'chat.view' },
  time_audit: READ,
  my_events: READ,
  // #5505
  task_status: READ, chat_period: READ, find_messages: READ, promises: READ, task_spec: READ,
  list_stickers: READ,

  // #5118 волна 1: команды разделов
  waiting_for_me: READ,
  my_day_card: READ,
  // #5110: память по Инфоцентру и файлам — как чтение, права на проект проверяет поиск
  search_knowledge: READ,
  hub_files: READ,
  my_plan: READ,
  referral: READ,
  booking_link: READ,
  // приглашение увидит другой человек — всегда с подтверждением («да, для приглашения»)
  invite_link: { risk: 'high_write', group: 'self', alwaysConfirm: true, affectsOthers: false },
  // #5171 п. 1: настройки уведомлений — карточкой: «включи тихие часы, сначала покажи» включались сразу
  quiet_hours: { risk: 'low_write', group: 'self', affectsOthers: false, alwaysConfirm: true },
  guest_link: { risk: 'low_write', group: 'self', affectsOthers: false },
  // #5239: фокус — своё время, сразу и с «Отменить»; команда проекта и расход ИИ — чтение;
  // плановую дату проекта видят все — карточкой, с правом менять проект
  focus_start: { risk: 'low_write', group: 'self', affectsOthers: false },
  call_project_team: { ...READ, permission: 'project.view' },
  ai_usage: READ,
  price_quote: READ,
  // #5282: отчёт о работе — задачи, видимые спрашивающему
  work_report: READ,
  project_target_date: { risk: 'high_write', group: 'tasks', permission: 'project.edit', affectsOthers: true, alwaysConfirm: true },

  create_reminder: { risk: 'low_write', group: 'self', affectsOthers: false },
  create_scheduled_task: { risk: 'low_write', group: 'self', affectsOthers: false, alwaysConfirm: true },
  create_skill: { risk: 'low_write', group: 'self', affectsOthers: false },
  remember: { risk: 'low_write', group: 'self', affectsOthers: false },
  // #4997: стикеры — личные, сразу, с «Отменить»
  create_sticker: { risk: 'low_write', group: 'self', affectsOthers: false },
  sticker_update: { risk: 'low_write', group: 'self', affectsOthers: false },

  create_task: { risk: 'high_write', group: 'tasks', permission: 'task.create', affectsOthers: true },
  update_task: {
    risk: 'high_write', group: 'tasks',
    permission: (p) => (p.assigneeId ? 'task.assign' : 'task.edit'),
    affectsOthers: true,
  },
  add_comment: { risk: 'high_write', group: 'messages', permission: 'chat.write', affectsOthers: true },
  send_message: { risk: 'high_write', group: 'messages', permission: 'chat.write', affectsOthers: true },
  // «Новости» видит вся компания: публикация — всегда с подтверждением (§54)
  news_kudos: { risk: 'high_write', group: 'messages', affectsOthers: true },
  news_poll: { risk: 'high_write', group: 'messages', permission: 'news.create_poll', affectsOthers: true },
  create_event: {
    risk: 'high_write', group: 'calendar',
    // встреча без участников — это время в своём календаре, а не приглашение
    affectsOthers: (p) => Array.isArray(p.participantIds) && p.participantIds.length > 0,
  },
  mail_inbox: READ,
  mail_search: READ,
  mail_read: READ,
  // черновик ложится в свой же ящик и никуда не уходит
  mail_draft: { risk: 'low_write', group: 'mail', affectsOthers: false },
  mail_send: { risk: 'high_write', group: 'mail', affectsOthers: true },
  move_event: {
    risk: 'high_write', group: 'calendar',
    affectsOthers: (p) => Number(p.participants ?? 0) > 0,
  },
  // отмену не вернуть: встреча удаляется, участникам уходит отмена
  cancel_event: { risk: 'destructive', group: 'calendar', affectsOthers: true },
  create_document: {
    risk: 'low_write', group: 'documents',
    permission: (p) => (p.target === 'task' ? 'task.edit' : p.target === 'chat' ? 'chat.write' : null),
    affectsOthers: (p) => p.target === 'task' || p.target === 'chat',
  },
};

/**
 * Правило инструмента. Неизвестный инструмент — самый строгий случай: лучше лишний
 * раз спросить, чем молча выполнить то, о чём таблица не знает.
 */
export function policyOf(tool: string): ToolPolicy {
  return TOOL_POLICY[tool] ?? { risk: 'high_write', group: 'tasks', affectsOthers: true };
}

export function permissionFor(tool: string, params: Params): Permission | null {
  const p = policyOf(tool).permission;
  if (!p) return null;
  return typeof p === 'function' ? p(params) : p;
}

export function affectsOthers(tool: string, params: Params): boolean {
  const a = policyOf(tool).affectsOthers;
  return typeof a === 'function' ? a(params) : a;
}

const RISK_ORDER: Risk[] = ['read', 'low_write', 'high_write', 'destructive'];

export function maxRisk(list: Risk[]): Risk {
  return list.reduce<Risk>((acc, r) => (RISK_ORDER.indexOf(r) > RISK_ORDER.indexOf(acc) ? r : acc), 'read');
}

/** Настройка организации поверх значений по умолчанию; мусор в базе — значение по умолчанию. */
export function autonomyOf(saved: Record<string, unknown> | null | undefined): Autonomy {
  const out = { ...DEFAULT_AUTONOMY };
  for (const g of WRITE_GROUPS) {
    const v = saved?.[g];
    if (v === 'off' || v === 'suggest' || v === 'confirm' || v === 'auto') out[g] = v;
  }
  return out;
}

/**
 * Как поступить с конкретным действием.
 *
 * Потолок зашит здесь, а не в настройке: что задевает других, само не выполняется
 * никогда — даже если в группе стоит «auto». Разрушительное — тоже. Настройку можно
 * только ужесточить, но не ослабить ниже правила.
 */
export function decide(tool: string, params: Params, autonomy: Autonomy, showFirst = false): AutonomyMode {
  const pol = policyOf(tool);
  if (pol.group === 'read') return 'auto';
  const mode = autonomy[pol.group];
  // #5610: напоминание, которое будет приходить снова и снова, — сначала карточкой с повтором
  if (mode === 'auto' && tool === 'create_reminder' && params.repeat) return 'confirm';
  if (mode === 'auto' && (showFirst || affectsOthers(tool, params) || pol.risk === 'destructive' || pol.alwaysConfirm)) return 'confirm';
  return mode;
}

/**
 * #5171 п. 1: человек просит сначала показать — любое действие идёт карточкой, даже
 * личное. Сюда же «Сделай за меня»: карточка услуги обещает «без изменений до моего „да“».
 */
export function wantsPreview(text: string): boolean {
  const t = String(text ?? '').toLowerCase().replace(/ё/g, 'е');
  return /(сначала|прежде|перед этим|для начала)\s+(покажи|показать|покажите)|покажи(те)?,?\s+(что|как)\s+(сделаешь|будет|получится|изменишь)|только покажи|покажи карточку|не (делай|выполняй|включай|создавай|меняй)[^.!?]*(пока|сразу|без)|без (моего )?подтверждени|спроси (меня )?(сначала|перед)|^сделай (это )?за меня/.test(t);
}

/**
 * #5610: «Как не забывать про поставку?», «Что новенькому подготовить?» — просят объяснить, а не
 * сделать. Планировщик ставил на это напоминание. Прямая просьба («напомни», «создай») — сильнее.
 */
export function asksHow(text: string): boolean {
  const t = ` ${String(text ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^а-яa-z0-9]+/g, ' ').trim()} `;
  if (/ (?:напомни|напоминай|поставь|создай|сделай|запиши|запланируй|добавь|отправь|напиши|назначь|перенеси|заведи|скажи|передай|включи|собери|пришли|присылай|подготовь|забронируй|отмени|удали|закрой)(?:те)? /.test(t)) return false;
  if (/^ (?:а |и |ну |подскажи |подскажите |расскажи |расскажите |объясни )*как (?!насчет |бы )/.test(t)) return true;
  return / (?:что|чего) (?:[а-яa-z0-9]+ ){0,6}(?:подготовить|приготовить|предусмотреть) /.test(t);
}
