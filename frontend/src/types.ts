export type RoleCode = 'owner' | 'manager' | 'member' | 'client';

export interface User {
  /** #5419: пояс профиля — по нему всё время в приложении. */
  timezone?: string | null;
  id: string;
  tenantId: string;
  email: string;
  fullName: string;
  role: RoleCode;
  isActive: boolean;
  /**
   * Я из техотдела вендора: вижу консоль техподдержки продукта.
   *
   * Отдельный признак, а не роль: «owner» — хозяин клиентской компании, а не
   * разработчик CRM, и консоль ему не принадлежит.
   */
  platformStaff?: boolean;
  platformAdmin?: boolean;
  /** Роль в техотделе: у инженера консоль другая — не очередь, а его эскалации. */
  platformRole?: 'support' | 'support_admin' | 'engineer' | 'incident_manager' | 'admin' | null;
  /** Отделы и группы человека. Приходят из GET /users; в токене авторизации их нет. */
  groups?: { id: string; name: string; kind: string }[];
  /** Почта подтверждена. false — новая почта ждёт ссылку из письма (плашка сверху). */
  emailVerified?: boolean;
  /** Включён вход по коду из приложения. */
  mfaEnabled?: boolean;
  /** #1562: временный вход как тестовый сотрудник (только по допуску на сервере). */
  qaSwitch?: { canSwitch: boolean; targetId?: string; targetName?: string; actingAs?: { actorName: string } };
  /** Путь к аватару (`/api/files/:id`) — файл лежит за авторизацией, тянется через Avatar. */
  avatarUrl?: string | null;
  /** Личное меню: порядок пунктов и скрытые разделы; Chat Bar. Живёт у человека, не в браузере. */
  uiPrefs?: {
    order?: string[]; hidden?: string[]; home?: string;
    chatBar?: { expanded?: boolean; width?: number };
    /** Секции списка чатов: порядок и свёрнутые (ТЗ-5, раздел 38). */
    /** #5166: язык человека и перевод переписки коллег на него. */
    lang?: string;
    translateChats?: boolean;
    chatSections?: { order?: string[]; collapsed?: string[] };
    /** QEVO Bot: собирать ли память самому (ТЗ-6, разд. 21). */
    anthill?: { memoryAuto?: boolean };
    /** Запомненные галочки ввода: последний выбор человека становится его значением по умолчанию. */
    checks?: Record<string, boolean>;
    /** Эффекты интерфейса (ТЗ-23): вибрация, акценты ИИ, праздничные, «минимальные». Звук — на устройстве. */
    effects?: { haptics?: boolean; ai?: boolean; celebration?: boolean; minimal?: boolean };
    /** Обучение новичка (#4605): что пройдено и запускать ли самому. */
    tour?: { auto?: boolean; done?: string[]; at?: { key: string; i: number } };
    /** Первый запуск (#4620): слайды, выбор и Qevo-бот уже показаны. */
    welcome?: { done?: boolean; bot?: unknown; care?: boolean; /** Знакомство на три шага (#5594). */ start?: unknown };
    /** #4779: зарегистрировался без имени и названия пространства — спросить после входа. */
    setupNames?: boolean;
    /** #5467: окно «Пространство готово!» про Telegram — когда показать, сколько раз отложили, закрыто ли. */
    driveHint?: { never?: boolean }; tgOffer?: { due?: string; later?: number; done?: boolean };
    /** Избранное (#4713): проекты и задачи для быстрого доступа из сайдбара. */
    favorites?: { kind: 'project' | 'task' | 'view'; id: string; title: string; projectId?: string }[];
  };
}

export interface OrgRef {
  tenantId: string;
  name: string;
  role: string;
  /** Логотип компании: рисуется в шапке вместо общего знака QEVO. */
  logoFileId?: string | null;
}

export interface AuthResult {
  user: User;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  organizations?: OrgRef[];
}

/** Какие входы включены на сервере: кнопки рисуются только по этому ответу. */
export interface AuthProviders {
  google: boolean;
  telegram: boolean;
  telegramBot: string | null;
  googleClientId: string | null;
}

/**
 * Ответ входа через Google или Telegram.
 *
 * Пришедшему впервые сервер не выдаёт сессию, а просит назвать организацию: название
 * попадёт в шапку, в письма и в приглашения, придумывать его за человека нельзя.
 */
/** Пароль верный, но включён второй фактор: сессии ещё нет, нужен код из приложения. */
export interface MfaChallenge {
  mfaRequired: true;
  mfaToken: string;
}
/** #4949: почта не подтверждена — сессии нет, письмо со ссылкой уже ушло. */
export interface VerifyRequired {
  verifyRequired: true;
  email: string;
}
export type LoginResponse = AuthResult | MfaChallenge | VerifyRequired;
export const isMfaChallenge = (r: unknown): r is MfaChallenge => !!r && (r as MfaChallenge).mfaRequired === true;
export const isVerifyRequired = (r: unknown): r is VerifyRequired => !!r && (r as VerifyRequired).verifyRequired === true;

export type SocialAuthResult = LoginResponse | { needsWorkspace: true; email: string; fullName: string };

/** Воронка онбординга в консоли вендора (ТЗ-11): докуда доходят новые организации. */
export interface FunnelDurations {
  toInvite: number | null;
  toProject: number | null;
  toTask: number | null;
  toCollaboration: number | null;
  toValue: number | null;
}
export interface FunnelReport {
  summary: {
    tenants: number;
    steps: { key: string; title: string; count: number; share: number }[];
    medians: FunnelDurations;
    completionRate: number;
    inviteAcceptance: number | null;
    voiceAdoption: number;
  };
  tenants: {
    tenantId: string;
    name: string;
    createdAt: string;
    steps: Record<string, string | null>;
    durations: FunnelDurations;
    completed: boolean;
  }[];
}

/** Разбор переписки (ТЗ-12): что агент понял в затихшем разговоре. */
export interface ChatAnalysisSettings {
  enabled: boolean;
  quiet_minutes: number;
  mode: string;
  ask_in_chat: boolean;
  /** Потолок расхода на разбор в месяц, долларов; null — без потолка. */
  monthly_limit_usd: string | null;
  /** Суточная сверка (этап 8): включена, час по поясу организации, сводка руководству. */
  daily_enabled: boolean;
  daily_hour: number;
  daily_summary: boolean;
}
/** Счётчики попадания агента: по ним владелец решает, включать ли автосоздание. */
export interface ChatAnalysisStats {
  quality: {
    tasksDetected: number;
    ready: number;
    needsClarification: number;
    confirmed: number;
    autoCreated: number;
    rejected: number;
    undone: number;
    correctedProject: number;
    correctedAssignee: number;
    corrected: number;
    duplicates: number;
    reviewed: number;
    rejectRate: number | null;
    correctionRate: number | null;
    enoughData: boolean;
  };
  spentUsd: number;
  limitUsd: number | null;
  limitReached: boolean;
  /** Метрики ТЗ разд. 58 (этап 9). */
  metrics: {
    clarificationRate: number | null;
    falsePositiveRate: number | null;
    feedbackRight: number;
    feedbackWrong: number;
    reasons: Record<string, number>;
    /** Задачи, заведённые из сообщения руками, которые агент не заметил. */
    missed: number;
  };
  /** Качество по версиям модели, промпта и правил. */
  versions: {
    model: string | null; promptVersion: string | null; rulesVersion: string | null;
    detected: number; reviewed: number; rejected: number; corrected: number; wrong: number;
  }[];
}
export interface ChatAnalysisSource {
  messageId: string;
  role: string;
  body: string;
  at: string;
  author: string | null;
}
export interface ChatAnalysisAction {
  id: string;
  chat_id: string;
  action_type: string;
  title: string;
  description: string;
  project_id: string | null;
  project_name: string | null;
  assigner_id: string | null;
  assigner_name: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  deadline_at: string | null;
  meeting_at: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  asked_at: string | null;
  created_entity_type: string | null;
  created_entity_id: string | null;
  intent_confidence: string | number;
  project_confidence: string | number;
  assigner_confidence: string | number;
  assignee_confidence: string | number;
  /** Задача, о которой статус или блокер (ТЗ-12, этап 5): 1 — названа, 0.8 — задача автора. */
  task_id: string | null;
  task_title: string | null;
  task_project_id: string | null;
  task_confidence: string | number;
  /** Встреча (этап 6): дата без времени — время спросили или впишет человек. */
  meeting_date: string | null;
  duration_minutes: number | null;
  participants: { id: string; name: string }[];
  /** Изменение уже заведённой задачи (этап 7): cancel | reassign | deadline. */
  change_kind: string | null;
  chat_title: string | null;
  chat_kind: string;
  chat_project_name: string | null;
  sources: ChatAnalysisSource[];
}
/** Строка журнала решений: из переписки или со встречи (ТЗ-12, этап 5). */
export interface Decision {
  id: string;
  text: string;
  details: string;
  project_id: string | null;
  project_name: string | null;
  chat_id: string | null;
  chat_title: string | null;
  meeting_id: string | null;
  meeting_title: string | null;
  source_message_id: string | null;
  participants: { id: string; name: string }[];
  decided_at: string;
  created_by: string | null;
  revoked_at: string | null;
  /** «Решение изменили» (ТЗ-21): на какое заменили и когда */
  superseded_by?: string | null;
  superseded_at?: string | null;
  superseded_text?: string | null;
}
export interface ChatAnalysisRun {
  id: string;
  chat_id: string;
  mode: string;
  status: string;
  messages: number;
  actions_count: number;
  model: string | null;
  error: string | null;
  started_at: string;
  completed_at: string | null;
  chat_title: string | null;
  chat_project_name: string | null;
}

export interface Project {
  id: string;
  name: string;
  status: string;
  budget?: string | null;
  client_id?: string | null;
  deal_id?: string | null;
  origin?: string;
  origin_connection_id?: string | null;
  origin_label?: string | null;
  origin_portal?: string | null;
  /** Сколько нового в МОИХ задачах этого проекта — цифра рядом с ним в панели. */
  unread?: number;
  /** Основная доска компании: такие всегда первыми в списке. */
  is_default?: boolean;
  /** Место в общем порядке досок: меньше — выше. */
  sort_order?: number;
  /** Ответственный за проект: к нему идут с вопросами «что по проекту». */
  owner_user_id?: string | null;
  owner_name?: string | null;
  /** all — видят все сотрудники; members — только участники и руководство. */
  visibility?: string;
  is_support?: boolean;
  /** #4798 §14: мягкий порог «в работе на человека»; пусто — не следим. */
  wip_limit?: number | null;
}

/**
 * Шаблон задачи: закреплённый способ ставить работу, которая повторяется.
 *
 * Ни проекта, ни срока датой, ни файлов: задача по шаблону заводится там и тогда,
 * где её заводят. Срок относительный — «через N дней»; null означает «без срока».
 */
export interface TaskTemplate {
  id: string;
  /** Как шаблон называется в списке — не название задачи. */
  name: string;
  title: string;
  description: string;
  priority: string;
  assignee_id: string | null;
  assignee_name: string | null;
  estimate_hours: string | null;
  requires_approval: boolean;
  deadline_days: number | null;
  checklist: string[];
  label_ids: string[];
  created_by: string | null;
  created_by_name: string | null;
  /** Сколько раз им уже пользовались: частые стоят в списке выше. */
  used_count: number;
  /** Куда ставить; null — туда, где открыта форма (#1377). */
  project_id: string | null;
  project_name: string | null;
  watcher_ids: string[];
  /** Собран автоматически по стольким похожим задачам; null — завёл человек. */
  auto_tasks: number | null;
  created_at: string;
}

/** Отрасль компании и отделы, которые для неё предлагаются (ТЗ-11). */
export interface Industry {
  code: string;
  title: string;
  departments: { name: string; common: boolean }[];
}

/** Один шаг пути владельца. */
export interface OnboardingStep {
  key: 'workspace' | 'ai_plan' | 'ai_demo' | 'company' | 'departments' | 'team' | 'project' | 'project_info' | 'leads' | 'task';
  title: string;
  hint: string;
  done: boolean;
  /** Отложен кнопкой «Позже»: виден, но не зовёт. */
  skipped: boolean;
  /** Без него путь не завершается: пространство, проект, задача. */
  required: boolean;
}

/**
 * Путь владельца от регистрации до первой задачи.
 *
 * Шаги считает сервер по факту работы, а не по нажатиям в подсказке: проект, созданный
 * мимо неё, всё равно закрывает шаг.
 */
export interface OnboardingView {
  steps: OnboardingStep[];
  done: number;
  total: number;
  completed: boolean;
  dismissed: boolean;
  next: OnboardingStep['key'] | null;
  company: { name: string; timezone: string; industry: string | null; logoFileId: string | null };
}

export interface Task {
  id: string;
  /** #5079: спринт задачи (проект со спринтами) и оценка в режиме Scrum. */
  sprint_id?: string | null;
  story_points?: number | null;
  /** Задачу завёл разбор переписки сам, без нажатия человека (ТЗ-12, этап 4). */
  created_by_ai?: boolean;
  created_at?: string;
  /** Без выполненного чек-листа задачу не сдать (по умолчанию да, задача #1386). */
  checklist_required?: boolean;
  /** #4763: не принимать без скриншотов результата */
  shots_required?: boolean;
  /** Направления задачи: backend, frontend, content… (задача #1295). */
  directions?: string[];
  project_id: string;
  column_id: string;
  position: number;
  /** Версия содержимого — растёт на каждом изменении; правка сверяется через If-Match (волна 9). */
  version?: number;
  title: string;
  description: string | null;
  assignee_id: string | null;
  assignee_name?: string | null;
  created_by?: string | null;
  manager_name?: string | null;
  /** Завершать только с согласия постановщика. */
  requires_approval?: boolean;
  /** none | pending — работа сдана и ждёт ответа постановщика. */
  approval_state?: string;
  status: string;
  is_blocked: boolean;
  agent_assigned?: boolean;
  cost_current?: string; // отсутствует в client-представлении (фича №9)
  risk_level?: 'green' | 'yellow' | 'red' | null; // светофор честных сроков (Этап 4)
  risk_pct?: string | null;
  predicted_finish_at?: string | null;
  estimate_hours?: string | null;
  deadline_at?: string | null;
  /**
   * Предложенный перенос срока («Сделал») — ждёт слова постановщика.
   *
   * Пока он здесь, deadline_at прежний: срок двигает решение человека, а не просьба.
   */
  deadline_shift_to?: string | null;
  deadline_shift_by?: string | null;
  /** личный план: на какой день человек взял задачу (не срок) */
  focus_date?: string | null;
  closed_at?: string | null;
  /** Задачу объединили с этой: она остаётся в списках, но помечена и закрыта. */
  merged_into_id?: string | null;
  priority?: string;
  labels?: { id: string; name: string; color: string }[];
  /**
   * Задача с повтором: образец или его копия. Значок на карточке отвечает на вопрос
   * «почему эта задача снова здесь» — без него копия выглядит дублем.
   */
  recurrence_id?: string | null;
  commentsCount?: number;
  attachmentsCount?: number;
  /** длина фрагмента созвона у задачи, сек (ТЗ-25) — значок «🎙 15 сек» на доске */
  audio_proof_sec?: number | null;
  checklistTotal?: number;
  checklistDone?: number;
  /** #4846: подзадачи — всего и завершено; у подзадачи — её родитель. */
  subtasksTotal?: number;
  subtasksDone?: number;
  parent_task_id?: string | null;
  /**
   * Сколько по задаче произошло НОВОГО лично для меня.
   *
   * Не путать с commentsCount и прочими: те показывают, сколько всего. Задача с тремя
   * вчерашними комментариями и задача с тремя сегодняшними выглядели одинаково —
   * ровно об этом и было замечание.
   */
  unread?: number;
  /** Соисполнители и наблюдатели — доска отдаёт их вместе с задачей. */
  co_assignees?: { userId: string; fullName?: string }[];
  watchers?: { userId: string; fullName?: string }[];
  /** #4799: кто проверяет результат (пусто — постановщик) и как его зовут. */
  reviewer_id?: string | null;
  reviewer_name?: string | null;
  /** Открытое препятствие: почему стоит, что нужно, кто поможет (#4798 §8). */
  blocker?: TaskBlocker | null;
  /** Задачи, которые нужно завершить сначала (#4798 §9). */
  waits_for?: { id: string; title: string; closed: boolean; deadline_at: string | null }[];
  /** С какого момента задача на нынешнем этапе и когда по ней было хоть что-то. */
  stage_since?: string | null;
  last_activity_at?: string | null;
  /** Когда сдал на проверку и когда вернули (ТЗ-30). */
  submitted_at?: string | null;
  returned_at?: string | null;
  /** Номер последней сдачи результата (#4799 BOARD03). */
  handoff_version?: number | null;
}

export interface TaskBlocker {
  reason: 'wait_answer' | 'no_access' | 'no_info' | 'depends' | 'other';
  need: string;
  helper_id: string | null;
  helper_name: string | null;
  next_step: string;
  due_on: string | null;
  since?: string;
}

export interface BoardColumn {
  id: string;
  name: string;
  position: number;
  tasks: Task[];
  /** Завершённые давно ещё едут (#5435): сколько их — чтобы счётчик колонки был полным сразу. */
  older_count?: number;
  /** ТЗ-30: тип этапа — работа, проверка, согласование, ждём клиента, готово */
  stage_type?: StageType;
  stage_type_manual?: boolean;
}

/** Тип этапа колонки (ТЗ-30): от него зависит, чья просрочка, пока задача в колонке. */
export type StageType = 'work' | 'testing' | 'review' | 'approval' | 'waiting_external' | 'done';

export interface Board {
  project: Project;
  columns: BoardColumn[];
}

export interface ActiveTimer {
  id: string;
  taskId: string;
  userId: string;
  startedAt: string;
  stoppedAt: string | null;
}

export interface Pnl {
  projectId: string;
  budget: number | null;
  costActual: number;
  marginActual: number | null;
  plannedMargin: number | null;
  marginDelta: number | null;
}

export interface CostOfWork {
  scope: 'task' | 'project';
  id: string;
  laborHours: number;
  laborCost: number;
  aiTokens: number;
  aiRuns: number;
  aiCost: number;
  total: number;
}

/** Текущий фокус сотрудника: над чем работает и до какого времени. */
export interface Focus {
  kind: 'deep' | 'call' | 'quick' | 'break' | 'task';
  note: string | null;
  taskId: string | null;
  until: string | null;
  userId?: string;
  userName?: string;
}

/** Строка журнала «AI Секретаря»: что система сделала за людей сама. */
export interface AiAction {
  id: string;
  kind: string;
  summary: string;
  saved_minutes: number;
  created_at: string;
  subject_type: string | null;
  subject_id: string | null;
  user_name: string | null;
}

/** Ответ поиска командной строки. Пусто во всех полях — значит правда ничего не нашлось. */
export interface SearchResults {
  query: string;
  tasks: { id: string; title: string; project_id: string; project_name: string; column_name: string; closed: boolean; assignee_name: string | null; deadline_at?: string | null; description?: string | null }[];
  projects: { id: string; name: string; status: string }[];
  chats: { id: string; title: string | null; kind: string }[];
  messages: { id: string; chat_id: string; chat_title: string | null; chat_kind: string; body: string; author_name: string | null; created_at: string }[];
  people: { id: string; full_name: string; email: string; role_code: string; position: string | null }[];
  docs: { id: string; title: string; source: string }[];
  /** #4922: встречи и протоколы по названию */
  meetings?: { id: string; title: string; happened_at: string; source: string }[];
}

/** Находка смыслового поиска: кусок текста из архива и то, откуда он взят. */
export interface SemanticHit {
  sourceType: string;
  sourceId: string;
  title: string | null;
  projectId: string | null;
  projectName: string | null;
  snippet: string;
  score: number;
  /** куда вести: встреча — с секунды записи (`/meetings/7?t=735`), #1525 */
  link?: string | null;
}

/** Согласование: то, что ждёт ответа человека и не является задачей. */
export interface Approval {
  id: string;
  kind: 'budget' | 'invoice' | 'vacation' | 'question' | 'other';
  subject: string;
  details: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decision_note: string | null;
  due_at: string | null;
  created_at: string;
  author_name: string | null;
  approver_name: string | null;
  task_id: string | null;
  task_title: string | null;
  project_id: string | null;
}

/** Условия приёмки работы — общие для компании (меняет владелец). */
export interface GateSettings {
  checklist: boolean;
  comment: boolean;
  attachment: boolean;
  /** #5753: «Проверка от ИИ» сама при сдаче. */
  autoCheck?: boolean;
}

/** Режим автономности ассистента: молчит / предлагает / напоминает сам. */
export type AssistantMode = 'off' | 'copilot' | 'autopilot';

/** Напоминание ассистента о зависшей работе. */
export interface Ping {
  id: string;
  /** followup — догоняющий вопрос «как идёт работа»: отвечается тремя кнопками. */
  kind: 'overdue' | 'due_soon' | 'stuck_review' | 'silent' | 'digest' | 'followup';
  taskId: string | null;
  projectId: string | null;
  text: string;
  status: 'proposed' | 'sent' | 'dismissed';
  createdAt: string;
  /** Кому адресовано — нужно постановщику в списке предложений. */
  toName: string | null;
  assigneeName: string | null;
  /**
   * Состав сводки: задачи, о которых она говорит (задача #1368).
   * `mine` — я исполнитель, значит задачу можно поставить себе на сегодня.
   */
  items?: { taskId: string; projectId: string | null; title: string; kind: string; mine: boolean }[] | null;
}

/** Повестка встречи, собранная модератором за пять минут до начала. */
export interface Agenda {
  eventId: string;
  title: string;
  startsAt: string;
  body: string;
  meetRoomId: string | null;
}

/** Предложение ассистента прибрать брошенное. Выполняется только человеком и обратимо. */
export interface Proposal {
  id: string;
  kind: 'task_stale' | 'project_idle' | 'draft_stale';
  subjectType: 'task' | 'project' | 'draft';
  subjectId: string;
  title: string;
  text: string;
  status: 'pending' | 'applied' | 'dismissed' | 'reverted';
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

/*
  Служба заботы (ТЗ-8).

  Разговор, а не заявка: у него нет ни темы, ни категории, ни номера для человека.
  Статус приходит парой — сухой ярлык для кода и человеческая фраза для экрана.
*/
export interface SupportMessage {
  id: string;
  /** user — человек, agent — специалист, ai — QEVO Bot, system — отметки разговора. */
  kind: 'user' | 'agent' | 'ai' | 'system';
  authorId: string | null;
  authorName: string | null;
  body: string;
  fileId: string | null;
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  createdAt: string;
}

export interface SupportConversation extends SupportAiState {
  id: string;
  subject: string;
  /** ТЗ-29: согласие на запись звонка, итог помощи, предложенный 10-секундный тест */
  recordingConsent?: boolean | null;
  resolution?: { problem: string; fixed: string; checked: string; next: string; at: string | null; feedback: string | null } | null;
  testOfferedAt?: string | null;
  /** Организация обратившегося: специалист вендора видит чужие компании рядом. */
  orgName?: string | null;
  status: string;
  statusText: string;
  priority: string;
  agentId: string | null;
  userId: string;
  createdAt: string;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  csat: number | null;
  reopens: number;
  participants: { user_id: string; role: string; full_name: string; joined_at: string }[];
  context: Record<string, unknown> | null;
  /** Предложенные действия: пока человек не разрешил, не сделано ничего. */
  actions: {
    id: string; action: string; preview: string;
    status: 'proposed' | 'done' | 'declined' | 'undone'; approved: boolean; createdAt: string;
    /** ТЗ-34: подпись единственной кнопки карточки и можно ли вернуть */
    button?: string; undoable?: boolean;
  }[];
  /** ТЗ-34: живой прогресс инженера — полоса в окне и на кружке */
  progress?: { text: string; percent: number; minutesLeft: number | null; engineer: string; line: string; at: string } | null;
  messages: SupportMessage[];
}

/** Что помощник понял об обращении и кто сейчас говорит с клиентом. */
export interface SupportAiState {
  /** `agent` — отвечает помощник, `copilot` — молчит и работает на специалиста. */
  aiMode?: 'agent' | 'copilot';
  aiFirstResponseAt?: string | null;
  intent?: string | null;
  requiredSkill?: string | null;
  aiSummary?: string | null;
  /** Записка «что уже пробовали» — только тому, кто работает в разговоре. */
  handoffNote?: string | null;
  /** Живая просьба о созвоне: карточка «принять / сейчас неудобно» у второй стороны. */
  call?: {
    id: string; byUserId: string; byName: string | null;
    byRole: 'user' | 'agent'; at: string;
  } | null;
}

/** Раздел справочника продукта: загружен ли в базу знаний и не отстал ли от системы. */
export interface SupportHandbookSection {
  title: string;
  chars: number;
  loadedAt: string | null;
  stale: boolean;
}

export interface SupportHandbook {
  sections: SupportHandbookSection[];
  loadedAt: string | null;
  stale: boolean;
}

export interface SupportDesk {
  conversation: SupportConversation | null;
  /** Открытый массовый сбой: о нём человек должен узнать раньше, чем напишет. */
  incident: { id: string; title: string; message: string } | null;
  history: {
    id: string; subject: string; status: string; statusText: string;
    agentName: string | null; messages: number; createdAt: string;
    closedAt: string | null; csat: number | null;
  }[];
  team: { userId: string; name: string; online: boolean; status: string | null; skills: string[] }[];
  /** Секунды до первого ответа или null — обещать нечего (ТЗ-8, разд. 6). */
  etaSeconds: number | null;
  isAgent: boolean;
  /** Под каким именем отвечает первая линия: клиент видит сотрудника, а не бота. */
  persona?: { name: string };
}

export interface SupportQueueItem {
  id: string; subject: string; status: string; statusText: string;
  /** Что помощник понял об обращении: по этому его и маршрутизируют. */
  requiredSkill?: string | null;
  aiSummary?: string | null;
  userName: string;
  /** Организация обратившегося: очередь техотдела общая на всех клиентов. */
  orgName?: string;
  agentName: string | null; waitingSince: string;
  lastAt: string | null; priority: string;
  /** Номер назначенного: по нему в консоли видно «моё / чужое». */
  agentId?: string | null;
}

/** Сотрудник техотдела вендора. */
export interface PlatformStaff {
  userId: string; name: string; role: string; roleTitle: string; onDuty: boolean; skills: string[];
  /** Сколько разговоров тянет одновременно: больше — новые не назначаются. */
  maxConversations: number;
}

/** Отбор очереди: пустые поля просто не сужают выборку. */
export interface SupportQueueFilter {
  skill?: string;
  priority?: string;
  assigned?: 'me' | 'none';
  waiting?: number;
}

/** Обращение, открытое инженеру по эскалации: общей очереди у него нет. */
export interface SupportEscalation extends SupportQueueItem {
  /** До какого времени открыт доступ. */
  accessUntil: string;
}

/** Кому из инженеров открыт разговор. */
export interface SupportEngineerGrant {
  engineerId: string; name: string; expiresAt: string; revokedAt: string | null; live: boolean;
}

/** Кандидат в техотдел — сотрудник организации-платформы. */
export interface PlatformCandidate {
  userId: string; name: string; position: string | null;
  inStaff: boolean; role: string | null; onDuty: boolean;
}

/** Организация-клиент в консоли: только счётчики, без содержимого. */
export interface PlatformTenant {
  id: string; name: string; people: number; openConversations: number;
  lastSeenAt: string | null; createdAt: string;
  /** Тариф ИИ (ТЗ-33): null — организация ещё не выбрала. */
  aiPlan: {
    plan: AiPlanCode; status: AiPlanStatus; trialEndsAt: string | null;
    webCredits: number; webUsed: number; upgradeRequestedAt: string | null;
  } | null;
}

export type AiPlanCode = 'AI_BASIC' | 'AI_EXTENDED';
export type AiPlanStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'CANCELLED';

/** Тариф ИИ организации — экран «Лимиты ИИ» (ТЗ-33, §38). */
export interface AiPlanView {
  selected: boolean;
  plan: AiPlanCode | null;
  planTitle: string | null;
  status: AiPlanStatus | null;
  trialEndsAt: string | null;
  trialExpired: boolean;
  webActive: boolean;
  upgradeRequestedAt: string | null;
  capabilities: Record<string, boolean>;
  web: { used: number; reserved: number; limit: number; hardLimit: boolean; periodStart: string; periodEnd: string; forecast: number };
  internal: { tokens: number; calls: number };
  byFeature: { feature: string; credits: number; pages: number; searches: number }[];
  byUser: { user_id: string; name: string; credits: number }[];
}

/** Безопасный технический контекст: только то, что видно на экране (разд. 15–16). */
export interface SupportContextInput {
  url?: string;
  route?: string;
  entityType?: string;
  entityId?: string;
  browser?: string;
  os?: string;
  appVersion?: string;
  buildId?: string;
  lastError?: string;
  requestId?: string;
  network?: string;
  /** Мобильная оболочка (волна 10): где запущен фронт, версия оболочки, модель устройства. */
  platform?: 'web' | 'mobile-web' | 'capacitor';
  nativeVersion?: string;
  device?: string;
  /** ТЗ-29: последние неудачные запросы — метод, путь без параметров, код, номер */
  failedRequests?: { method: string; path: string; status: number; requestId: string | null; at: string }[];
  /** ТЗ-34: экран, окно, ориентация, название открытой карточки */
  telemetry?: { screen?: string; viewport?: string; orientation?: 'portrait' | 'landscape'; dpr?: number; entityTitle?: string };
}
