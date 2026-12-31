import type { EffectsPrefs } from './feedback';
import { keepPrefs } from './saved-me';
import type {
  Agenda, AiAction, Approval, AssistantMode, AuthResult, Board, Focus, GateSettings, Ping,
  Project, Proposal, SearchResults, SemanticHit, SupportContextInput, SupportConversation,
  PlatformCandidate, PlatformStaff, PlatformTenant, AiPlanView, AiPlanCode, AiPlanStatus,
  SupportEngineerGrant, SupportEscalation, SupportQueueFilter,
  Industry, OnboardingView, SupportDesk, SupportHandbook, SupportQueueItem, Task, TaskTemplate,
} from '../types';
import { platform } from '../platform';
import { funnelGoalActive } from './metrika';
import type { MobileConfig } from './mobile-config';
import { enqueue, newChangeId, type QueuedChange } from './offline-queue';
import { noteFailedRequest, noteRequestId, noteSupportError } from './support-context';
import { apiUrl } from './origin';
import { deviceTimeZone } from './app-tz';

/** #4832: увиденный чат или ветка — их всплывашки гаснут (Toasts слушает 'qevo:seen'). */
const seen = (detail: Record<string, string>) => window.dispatchEvent(new CustomEvent('qevo:seen', { detail }));
import { MESSAGE_MAX, splitMessage } from './split-message';

/** Сообщение задачи — как сообщение чата: до 8000 знаков одним (CommentDto), длиннее — частями. */
const TASK_COMMENT_MAX = MESSAGE_MAX;

const ACCESS_KEY = 'teamcrm.access';
const REFRESH_KEY = 'teamcrm.refresh';

/*
  Токены живут в надёжном хранилище платформы (ТЗ-9): в браузере это localStorage,
  как и было, в нативной оболочке — Keychain/Keystore. Клиент API об этом не знает.
*/
export const tokens = {
  get access() {
    return platform.secureStorage.get(ACCESS_KEY);
  },
  get refresh() {
    return platform.secureStorage.get(REFRESH_KEY);
  },
  set(access: string, refresh: string) {
    platform.secureStorage.set(ACCESS_KEY, access);
    platform.secureStorage.set(REFRESH_KEY, refresh);
  },
  clear() {
    platform.secureStorage.remove(ACCESS_KEY);
    platform.secureStorage.remove(REFRESH_KEY);
  },
};

/** Запись ящика уведомлений (ТЗ-9). */
export interface InboxItem {
  id: string; eventKey: string; title: string; body: string; path: string | null;
  /** Куда ведёт нажатие: чат — сразу на сообщении (#5661). */
  open?: string | null; createdAt: string; readAt: string | null;
}
/** Вид записи центра уведомлений (#4655) — для фильтра и значка. */
export type NotificationCategory = 'task' | 'comment' | 'mention' | 'chat' | 'meet' | 'other';
/** Строка центра уведомлений: кто, что сделал и с какой задачей. */
export interface CenterItem extends InboxItem {
  category: NotificationCategory;
  actor: { id: string; name: string; avatarUrl: string | null } | null;
  task: { id: string; title: string; projectId: string | null } | null;
  /** Подробности события: фраза действия, исполнитель, срок, кусок комментария. */
  details: {
    phrase?: string; assignee?: string | null; deadline?: string | null; shiftTo?: string | null;
    status?: string | null; priority?: string | null; comment?: string | null; reason?: string | null;
    /** #4665: готовые пункты «Тег: …», «Проект: …», «Исполнитель: …» — у подтверждения постановки. */
    fields?: [string, string][];
  } | null;
}
export interface CenterPage { items: CenterItem[]; next: string | null; unread: number }
export interface OrgPolicy { pushPrivacy: 'hide' | 'sender_only' | 'full'; minLockPolicy: 'off' | 'immediately' | '1' | '5' | '15' }

/** Сессия в списке устройств: своя или сотрудника (руководству). */
export interface SessionInfo {
  id: string;
  userAgent: string | null;
  ip: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  current: boolean;
  /** Мобильное устройство, если вход был из оболочки (ТЗ-9). */
  device: { id: string; platform: string; model: string | null; nativeVersion: string | null; bundleVersion: string | null } | null;
}

/** Состояние обработки надиктовки: аудио сохранено, разбор идёт в фоне. */
export interface VoiceJob {
  id: string;
  status: 'queued' | 'transcribing' | 'parsing' | 'ready' | 'error';
  transcript: string;
  tasks: any[];
  error: string | null;
  durationSec: number | null;
}

/**
 * Расписание повтора задачи.
 *
 * Подпись (`description`) приходит С СЕРВЕРА, а не собирается на клиенте: то же
 * правило видит планировщик в журнале и человек в карточке, и разойтись в словах
 * они не должны.
 */
export interface TaskRecurrence {
  id: string;
  taskId: string;
  freq: 'daily' | 'weekly' | 'monthly' | 'days';
  /** 1 = понедельник … 7 = воскресенье. */
  weekdays: number[];
  monthday: number | null;
  intervalDays: number | null;
  atTime: string;
  tz: string;
  nextRunAt: string;
  lastRunAt: string | null;
  active: boolean;
  description: string;
  /** #5016: каждые N недель/месяцев, срок новой задачи, окончание и сколько раз уже сработал. */
  every?: number;
  dueDays?: number | null;
  dueTime?: string | null;
  endsAfter?: number | null;
  endsOn?: string | null;
  runs?: number;
}

/** Что нашлось в загруженном файле — до записи в базу. */
export interface ImportPreview {
  token: string;
  fileName: string;
  headers: string[];
  mapping: Record<string, number>;
  totalRows: number;
  sample: string[][];
  truncated: boolean;
}

/** Отчёт импорта. Предупреждения показываются целиком: импорт без отчёта — лотерея. */
export interface ImportStats {
  created: number;
  updated: number;
  skipped: number;
  projects: string[];
  warnings: string[];
}

/** Ссылка синхронизации календаря: наша наружу («export») или чужая внутрь («import»). */
/** Отложенное сообщение: разовое или ежедневное в одно и то же время. */
export interface Scheduled {
  id: string;
  chatId: string;
  body: string;
  sendAt: string;
  repeat: 'none' | 'daily';
  sentCount: number;
}

/** Совет «кому поручить»: отдел, направление и кандидат. Ничего не меняет (ТЗ-10). */
export interface AssigneeSuggestion {
  department: 'development' | 'content' | 'unknown';
  skill: string | null;
  confidence: number;
  suggestedAssigneeId: string | null;
  suggestedAssigneeName: string | null;
  reason: string;
  sure: boolean;
}

/** Пакет задач из быстрой команды: итог, созданные задачи и то, что не получилось (ТЗ-10). */
/** Тег организации. `used` — сколько задач им помечено (нужно в настройках). */
/** Политика безопасности организации (ТЗ «Central Security System»). */
export interface SecurityPolicy {
  twoFactor: 'off' | 'optional' | 'required_for_admins' | 'required_for_all';
  contacts: { defaultAccess: 'full' | 'masked'; requireReason: boolean; revealTtlSeconds: number };
  tasks: { deleteMode: 'permission' | 'owner_only'; protectClosed: boolean };
  integrations: { mode: 'all' | 'allow_list' | 'off'; allowList: string[] };
}

/** #5127: ключ доступа по API — для внешних помощников; сам ключ приходит один раз при выдаче. */
export interface ApiTokenRow {
  id: string; name: string; token_hint: string; scope: string; user_id: string; user_name: string | null;
  created_at: string; expires_at: string | null; last_used_at: string | null; revoked_at: string | null;
}

export interface SecurityMember {
  id: string;
  full_name: string;
  email: string;
  base_role: string;
  role_id: string | null;
  role_name: string | null;
  /** Сколько прав ограничено лично у этого человека. */
  limited: number;
  /** Включил ли вход по коду из приложения. */
  mfa_enabled?: boolean;
}

export interface TagItem {
  id: string;
  name: string;
  color: string;
  is_default?: boolean;
  ai_description?: string | null;
  archived_at?: string | null;
  used?: number;
  /** Откуда тег на задаче: поставил человек, предложил ИИ, проставила система. */
  source?: string;
}

export interface TagSettings {
  aiTagging: boolean;
  requireConfirmation: boolean;
  whoCanCreate: 'all' | 'managers' | 'admins';
}

export interface TagSuggestion {
  tagId: string;
  name: string;
  color: string;
  confidence: number;
}

export interface TaskBatch {
  batchId: string;
  status: 'completed' | 'partial' | 'failed';
  requested: number;
  created: number;
  failedCount: number;
  sourceType: 'text' | 'voice';
  sourceText: string | null;
  createdAt: string;
  tasks: {
    taskId: string; title: string; projectId: string; projectName: string | null;
    assigneeId: string | null; assigneeName: string | null;
    deadlineAt: string | null; priority: string | null; status: string | null;
  }[];
  failed: { itemId: string; position: number; error: string | null; title: string }[];
}

/** Действие в «Фокусе дня» (ТЗ-16): своя задача, проверка чужой работы или согласование. */
export interface FocusItem {
  id: string;
  rank: 1 | 2 | 3;
  kind: 'task' | 'review' | 'approval';
  status: 'active' | 'done';
  taskId: string | null;
  approvalId: string | null;
  projectId: string | null;
  /** null — задача удалена или больше не видна: старое название не показываем */
  title: string | null;
  /** #4768: суть из описания задачи — по одному названию не всегда понятно, что делать */
  about?: string | null;
  unavailable: boolean;
  projectName: string | null;
  deadlineAt: string | null;
  priority: string | null;
  assigneeName: string | null;
  checklistTotal: number;
  checklistDone: number;
  /** #4767: оценка задачи в минутах; null — оценки нет */
  estimateMin?: number | null;
  /** #4892, п. 8: время на задачу в календаре на сегодня */
  calendarBlock?: { startsAt: string; endsAt: string } | null;
  /** «почему эта задача» — готовые строки, собранные сервером */
  reasons: string[];
  score: number;
  parts: { deadline: number; unlock: number; meeting: number; base: number; penalty: number };
  pinned: boolean;
  source: string;
  /** «Взять в работу» (ТЗ-27): когда человек взялся — без таймера */
  startedAt?: string | null;
}

/** Консьерж (ТЗ-29): кто на связи и сколько ждать. */
/** Факт к целям Раздела 4 ТЗ-34 за 30 дней (GET /support/desk/sla). */
export interface SupportSla {
  days: number; conversations: number;
  aiFirstSeconds: number | null; humanFirstSeconds: number | null;
  huddleConnectSeconds: number | null; huddleCount: number;
  userScreenshots: number; conversationsWithScreenshots: number;
  csatCount: number; happyPercent: number | null;
}
export interface SupportConcierge {
  engineers: { userId: string; name: string; role: string; verified: boolean; avatarUrl: string | null; status: 'available' | 'busy' | 'in_huddle' | 'away' | 'offline'; statusText: string }[];
  estimate: { kind: 'now' | 'queue' | 'offline'; text: string; minutes: [number, number] | null };
  available: number;
  medianSec?: number | null;
  /** #5746: никого нет на месте — когда ответят. */
  replyAt?: { kind: 'by' | 'from'; at: string } | null;
}
export interface SupportAccessGrant {
  id: string; engineer: string | null; projectId: string | null; projectName: string | null; reason: string | null;
  status: 'requested' | 'granted' | 'declined' | 'revoked' | 'expired'; requestedAt: string; expiresAt: string | null;
}

/** Бренд гостевых страниц (ТЗ-28): гостю — без внутренних полей. */
export interface GuestBrand {
  companyName: string | null;
  logoUrl?: string | null;
  /** уже затемнённый до контраста AA с белым текстом */
  accent?: string | null;
  background?: 'plain' | 'soft' | 'gradient' | string;
  welcomeText?: string | null;
  footerText?: string | null;
  poweredBy?: boolean;
  recordingNotice?: boolean;
  consentRequired?: boolean;
}
/** Что гость сообщает о себе перед входом и его согласие на запись. */
export interface GuestIdentityInput { email?: string; company?: string; language?: string; consent?: boolean }
/** Доступ гостя к итогам: ключ гостевой сессии или персональная ссылка из письма. */
export type GuestCred = { session?: string; token?: string };
export interface GuestAgreement { text: string; side: 'ours' | 'client' | 'both' | 'unassigned' | string; deadlineAt: string | null }
export interface GuestPostcall {
  state: 'none' | 'processing' | 'ready' | 'expired';
  guestName: string;
  brand: GuestBrand | null;
  meeting: { title: string; at: string | null; organizer: string | null };
  summary: null | {
    version: number; updated: boolean; publishedAt: string; language: string; text: string;
    agreements: GuestAgreement[];
    files: { id: string; name: string; size: number; canDownload: boolean }[];
    nextMeeting: null | { title: string; at: string; url: string | null; google: string; outlook: string };
  };
  acknowledgedAt: string | null;
}
export interface GuestSummaryHost {
  eligible: boolean;
  canPublishTo: number;
  guests: { kind: 'invite' | 'session'; name: string | null; email: string | null; revoked: boolean }[];
  meetingUrl: string | null;
  summary: null | {
    id: string; status: 'draft' | 'published'; version: number; dirty: boolean; language: string; text: string;
    draftModel: string | null; publishedAt: string | null;
    nextMeeting: { title: string; at: string; url: string | null } | null;
    agreements: (GuestAgreement & { fromDecision?: boolean; fromTask?: boolean })[];
    files: { id: string; name: string; size: number }[];
    feedback: { id: string; name: string; kind: string; body: string | null; version: number; handledAt: string | null; at: string }[];
  };
}
export interface GuestBrandSettings {
  companyName: string | null; logoFileId: string | null; accent: string | null; background: string;
  welcomeText: string | null; footerText: string | null; poweredBy: boolean; recordingNotice: boolean;
  consentRequired: boolean; summaryDays: number; tenantName: string; preview: GuestBrand;
  /** ТЗ 10.11: подпись QEVO выключается только на платном тарифе. */
  canHidePoweredBy?: boolean;
}

/** Персональный брифинг «Фокуса дня» (ТЗ-27): один снимок на день — текст, голос, источники. */
export type FocusBriefSource = { id: string; kind: string; label: string; link: string | null };
export type FocusBriefAudioStatus = 'none' | 'pending' | 'ready' | 'failed' | 'off';
export type FocusBrief =
  | { enabled: false }
  | { enabled: true; status: 'generating' }
  | {
    enabled: true;
    status: 'ready';
    id: string;
    date: string;
    text: string;
    /** предложения со ссылками на источники — у текста правил; у отшлифованного моделью — null */
    sentences: { text: string; refs: string[] }[] | null;
    sources: FocusBriefSource[];
    actions: { kind: string; label: string; link: string }[];
    polished: boolean;
    generatedAt: string | null;
    canRefresh: boolean;
    feedback: 1 | -1 | null;
    audio: { status: FocusBriefAudioStatus; durationSec: number | null; label: string; canRetry: boolean };
  };
export type FocusBriefEvent = 'viewed' | 'audio_played' | 'audio_completed' | 'source_opened' | 'refreshed'
  | 'take_work' | 'deep_work_from_brief' | 'team_pulse_opened' | 'zen_enabled' | 'action_opened';
export interface FocusBriefSettings {
  enabled: boolean; generateAt: string; audio: boolean; voice: string; length: 'short' | 'normal';
  teamSignals: boolean | null; clients: boolean | null;
  effective: { teamSignals: boolean; clients: boolean };
  boss: boolean;
  voices: string[];
}

export interface FocusCandidate {
  key: string;
  kind: 'task' | 'review' | 'approval';
  taskId: string | null;
  approvalId: string | null;
  title: string;
  /** #5048: проект — чтобы открыть карточку задачи из списка */
  projectId?: string | null;
  projectName: string | null;
  deadlineAt?: string | null;
  priority?: string | null;
  score: number;
  reasons: string[];
  blocked?: boolean;
}

export type FocusToday =
  | { enabled: false }
  | {
    enabled: true;
    plan: {
      id: string; date: string; timezone: string;
      status: 'proposed' | 'accepted' | 'modified' | 'in_progress' | 'completed' | 'closed';
      scoreVersion: string; acceptedAt: string | null; completedAt: string | null; closedAt: string | null;
      feedback: 1 | -1 | null;
    };
    /** брифинг (ТЗ-27); null — не подключён или упал: экран живёт без него */
    brief?: FocusBrief | null;
    top: FocusItem[];
    backlogCount: number;
    waitingDecision: number;
    /** ТЗ-30: моя сданная работа ждёт проверки — не просрочка, вне тройки */
    waitingReview?: number;
    criticalCandidate: (FocusCandidate & { replaceRank: number }) | null;
    closeDay: { available: boolean; closedAt: string | null; workdayClosedUntil: string | null; workEnd: string };
    /** созвон → фокус: поручения со встреч за сутки, по встречам */
    huddle: FocusHuddle[];
  };

export interface FocusHuddle {
  meetingId: string;
  title: string;
  urgent: number;
  regular: number;
  pendingDrafts: number;
  items: { key: string; taskId: string | null; title: string; deadlineAt: string | null; priority: string | null; reasons: string[]; score: number }[];
  suggestRank: number | null;
}

/** Итоги дня для «Завершить день» (ТЗ-16, п. 81). */
export interface FocusCloseSummary {
  topDone: number;
  topTotal: number;
  remaining: FocusItem[];
  secondaryLeft: number;
  deepMinutes: number;
  unblocked: number;
  meetings: number;
  quietDefault: boolean;
}

/** Сессия глубокой работы (ТЗ-16, волна 4): время считает сервер. */
export interface FocusSession {
  id: string;
  status: 'running' | 'paused';
  plannedMinutes: number;
  startedAt: string;
  plannedEndAt: string;
  pausedAt: string | null;
  serverNow: string;
  remainingSeconds: number;
  finished: boolean;
  interruptions: number;
  notes: string;
  itemId: string | null;
  task: { id: string; title: string; description: string | null; projectId: string } | null;
  /** #4787, п. 12: все задачи фокуса и кто может обратиться срочно */
  tasks?: { id: string; title: string; projectId: string }[];
  urgentMode?: 'all' | 'selected' | 'nobody';
  urgentUserIds?: string[];
}

/** #4787, п. 13: что произошло, пока человек был в фокусе. */
export interface FocusSummary {
  id: string; minutes: number; startedAt: string; endedAt: string | null;
  items: { kind: 'knock' | 'comment' | 'message' | 'meeting'; text: string; link: { section: string; projectId?: string; taskId?: string; chatId?: string } | null }[];
  tasks: { id: string; title: string; projectId: string; outcome: 'done' | 'later' | 'more' | null }[];
}

export interface TeamPresence {
  userId: string;
  fullName: string;
  avatarUrl: string | null;
  status: 'in_meeting' | 'deep_focus' | 'do_not_disturb' | 'break' | 'workday_closed' | 'available' | 'offline';
  source: string;
  until: string | null;
  taskId: string | null;
  taskTitle: string | null;
  note: string | null;
  focusSessionId: string | null;
  online: boolean;
  /** #4787: задачи глубокого фокуса — только видимые вам */
  focusTasks?: { id: string; title: string }[];
}

export type FocusChangeReason = 'not_relevant' | 'wrong_priority' | 'done' | 'blocked' | 'other';

// ── Клиенты (ТЗ-17) ────────────────────────────────────────────────────────────
export type ClientStatus = 'lead' | 'active' | 'paused' | 'inactive' | 'lost';
export interface ClientHealth { level: 'healthy' | 'attention' | 'risk' | null; signals: string[] }
export interface ClientCan {
  create: boolean; edit: boolean; archive: boolean; delete: boolean; export: boolean;
  deals: boolean; editDeals: boolean; contacts: boolean; reveal: boolean;
}
export interface ClientRow {
  id: string; name: string; type: 'company' | 'person'; status: ClientStatus; segment: string | null; source: string | null;
  city: string | null; website: string | null; ownerId: string | null; ownerName: string | null; archived: boolean;
  createdAt: string; activityAt: string | null; nextAction: string | null; nextActionAt: string | null;
  contacts: number; primaryContact: string | null; openDeals: number; dealsAmount: number | null;
  openTasks: number; overdueTasks: number; health: ClientHealth;
}
export interface ClientContact {
  id: string; firstName: string; lastName: string | null; position: string | null; preferredChannel: string | null;
  isPrimary: boolean; fields: Record<'phone' | 'email' | 'telegram' | 'whatsapp', { value: string | null; masked: boolean }>;
}
export interface ClientContacts { hidden: boolean; items: ClientContact[]; canReveal: boolean; requireReason: boolean }
export interface ClientDeal {
  id: string; title: string; stage: string; amount: number | null; currency: string; probability: number | null;
  ownerId: string | null; ownerName: string | null; nextAction: string | null; closeDate: string | null;
  lostReason: string | null; projectId: string | null; updatedAt: string;
}
export interface ClientTask {
  id: string; title: string; projectId: string | null; projectName: string | null; deadlineAt: string | null;
  priority: string | null; closed: boolean; assigneeName: string | null; column: string | null;
}
/** Готовность блока итогов встречи (ТЗ-22). */
export type PostcallBlockStatus = 'pending' | 'running' | 'ready' | 'failed' | 'skipped';
export interface PostcallReview {
  status: 'processing' | 'review_required' | 'reviewed' | 'completed';
  /** false — у компании нет распознавания речи: короткий экран без итогов ИИ */
  ai: boolean;
  blocks: Record<'transcript' | 'summary' | 'decisions' | 'tasks' | 'followup', PostcallBlockStatus>;
  ownerId: string | null;
  canClose: boolean;
  participants: { userId: string; name: string; guest: boolean }[];
  snoozedUntil: string | null;
  recapSentAt: string | null;
  /** в решениях прозвучала веха — можно предложить пост в «Новости» */
  newsWorthy?: boolean;
  reviewedAt: string | null;
  completedAt: string | null;
}
/** Фрагмент записи у черновика задачи (ТЗ-25). */
export interface DraftProof {
  startSec: number; endSec: number; quote: string; speaker: string | null;
  consent: { users: string[]; guest: boolean } | null;
  drifted: boolean;
}
/** Аудио-доказательство задачи: «Послушать контекст · 15 сек». */
export interface TaskAudioProof {
  status: 'pending' | 'ready' | 'failed' | 'revoked'; error: string | null;
  startSec: number; endSec: number; anchorSec: number; durationSec: number;
  quote: string | null; speaker: string | null;
  /** откуда фрагмент: созвон или голосовое в чате (ТЗ-26) */
  source?: 'meeting' | 'chat';
  meeting: { id: string; title: string; happenedAt: string | null };
  canOpenMeeting: boolean;
  /** голосовое в чате — «Открыть сообщение», если чат виден */
  message?: { chatId: string; messageId: string } | null;
  playback: { url: string; expiresAt: string } | null;
}
/** Пункт итогов с источником: где и кем сказано. */
export interface PostcallSourced { text: string; sec: number | null; speaker?: string | null }
export interface PostcallDecision { id: string; text: string; source_sec: string | null; speaker: string | null; superseded_by: string | null }
export interface PostcallView {
  meeting: any; segments: any[]; drafts: any[]; tasks: any[];
  /** #4779, п. 5: следующая встреча — предложение ИИ, в календарь после подтверждения */
  nextEvents?: { id: string; title: string; startsAt: string; endsAt: string; status: 'pending' | 'accepted' | 'dismissed'; eventId: string | null; quote: string | null; people: string[] }[];
  summary: { summary: string; decisions: string[]; risks: string[]; questions?: PostcallSourced[] } | null;
  /** решения из журнала — с секундой записи и говорящим */
  decisions: PostcallDecision[];
  /** фрагмент записи у черновика (ТЗ-25): диапазон, текст, кому откроется без доступа к встрече */
  proofs?: Record<string, DraftProof>;
  /** подписанная ссылка на запись — для предпросмотра фрагментов */
  recording?: { url: string; expiresAt: string } | null;
  /** уже существующая задача по той же договорённости */
  duplicates?: Record<string, { taskId: string; projectId: string; title: string }>;
  /** письмо клиенту — карточка секретаря (ТЗ-21), только у того, кому подготовлено */
  followup: {
    id: string; status: string; result_text: string | null;
    actions: { key: string; label: string; primary?: boolean }[];
    payload: { subject?: string; body?: string; email?: string | null; chatId?: string | null; clientId?: string };
  } | null;
  review: PostcallReview | null;
}
/** Качество итогов встреч за период (ТЗ-22, §52): доли в процентах, null — не из чего считать. */
export interface PostcallQualityStats {
  days: number; meetings: number; reviewRate: number | null; unreviewed: number; medianReviewMin: number | null;
  drafts: number; acceptanceRate: number | null; openDrafts: number; meetingToTask: number | null; decisionCapture: number | null;
  followupSendRate: number | null; recapRate: number | null;
  confirmAllRate?: number | null; proofs?: number; proofPlayRate?: number | null;
  wrongAssignee: number | null; wrongDeadline: number | null; titleEdited: number | null; wrongProject: number | null;
}
/** Демо «ИИ-созвон за 30 секунд» (ТЗ-24). */
export type AiDemoEntry = 'welcome' | 'checklist' | 'projects_empty' | 'meetings_empty';
export interface AiDemoDraft {
  id: string; title: string; kind: 'task' | 'meeting'; deadlineAt: string | null; assigneeHint: string | null;
  assigneeId: string | null; status: string; taskId: string | null; error: string | null;
}
export interface AiDemoView {
  demoId: string;
  status: 'started' | 'processing' | 'review' | 'tasks_created' | 'completed' | 'skipped' | 'failed';
  mode: 'ai' | 'rules'; error: 'stt' | 'extract' | 'create' | null; input: 'voice' | 'text' | null;
  transcript: string | null; summary: string | null; projectId: string | null; createdTaskCount: number;
  drafts: AiDemoDraft[];
}
export interface PostcallPending { meeting_id: string; title: string; status: string; created_at: string; pending_drafts: number }
export interface ClientMeeting { kind: 'event' | 'meeting'; id: string; title: string; startsAt: string; endsAt: string | null; roomId: string | null }
export interface ClientNote { id: string; body: string; pinned: boolean; isPrivate: boolean; authorId: string | null; authorName: string | null; createdAt: string }
export interface SummaryLine { text: string; sources: string[]; tone?: 'risk' | 'info' }
export interface ClientCard {
  client: {
    id: string; name: string; type: 'company' | 'person'; legalName: string | null; status: ClientStatus; segment: string | null;
    source: string | null; ownerId: string | null; ownerName: string | null; departmentId: string | null; departmentName: string | null;
    website: string | null; country: string | null; city: string | null; address: string | null; taxId: string | null;
    registrationNumber: string | null; description: string | null; archived: boolean; createdAt: string;
    lastActivityAt: string | null; nextAction: string | null; nextActionAt: string | null;
  };
  nextAction: { text: string; at: string | null; source: string } | null;
  health: ClientHealth;
  summary: { lines: SummaryLine[]; risks: SummaryLine[]; enough: boolean };
  contacts: ClientContacts;
  team: { userId: string; role: string; name: string; avatarUrl: string | null }[];
  deals: ClientDeal[];
  projects: { id: string; name: string; status: string; pmName: string | null; total: number; done: number }[];
  tasks: { open: number; overdue: number; top: ClientTask[] };
  meetings: { upcoming: ClientMeeting[]; past: ClientMeeting[] };
  pinnedNotes: ClientNote[];
  can: ClientCan;
}
export interface ClientActivity { id: string; kind: string; title: string; at: string; actor: string | null; entityType: string | null; entityId: string | null }
export interface ClientFile { id: string; fileId: string; name: string; contentType: string; size: number; category: string; uploadedBy: string | null; createdAt: string }
export interface ClientDuplicate { id: string; name: string; website: string | null; archived: boolean; matched: string[] }

/** Сторона объединения задач: та, что остаётся, и та, что помечается объединённой. */
export interface MergeSide {
  id: string;
  title: string;
  description: string | null;
  projectId: string;
  projectName: string | null;
  assigneeName: string | null;
  managerName: string | null;
}

export interface CalendarLink {
  id: string;
  kind: 'export' | 'import';
  title: string | null;
  /** Адрес для подписки — только у нашей ссылки. Чужой секретный адрес обратно не отдаём. */
  url: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  eventsCount: number;
}

export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: unknown; requestId?: string };
}

const BASE = apiUrl('/api');

/** Дополнительные заголовки одного запроса: ключ идемпотентности, версия для If-Match. */
export interface RequestExtra { idempotencyKey?: string; ifMatch?: number | null }

export async function rawRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  withAuth = true,
  extra?: RequestExtra,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (withAuth && tokens.access) headers['Authorization'] = `Bearer ${tokens.access}`;
  if (extra?.idempotencyKey) headers['Idempotency-Key'] = extra.idempotencyKey;
  if (extra?.ifMatch !== undefined && extra.ifMatch !== null) headers['If-Match'] = String(extra.ifMatch);
  // #5171 п. 20: пояс компьютера — «8 по Киеву» сервер пересчитывает в него, а не в пояс профиля
  // #5259: и при регистрации — пояс нового человека и пространства берётся из браузера
  headers['X-Client-Tz'] = deviceTimeZone();

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    // fetch падает без ответа только по сети: нет соединения, DNS, обрыв. Это не ошибка сервера.
    noteSupportError(`Нет сети: ${method} ${path.split('?')[0]}`);
    throw new ApiError('OFFLINE', 'Нет сети');
  }
  // Номер запроса — для службы заботы: по нему специалист находит строку в журнале (волна 10).
  const requestId = res.headers.get('X-Request-Id');
  noteRequestId(requestId);

  let env: Envelope<T>;
  try {
    env = await res.json();
  } catch {
    /*
      Ответ не разобрался — почти всегда это не наше приложение, а пограничный
      nginx: в момент выкладки он отдаёт свою HTML-страницу с 502/503/504.
      Отличаем это от настоящей поломки: такой ответ значит «сервер сейчас
      обновляется», и запрос имеет смысл повторить.
    */
    if (res.status >= 502 && res.status <= 504) {
      throw new ApiError('UNAVAILABLE', 'Сервер обновляется — секунду…');
    }
    throw new ApiError('INTERNAL', `Bad response (${res.status})`);
  }
  if (!env.ok) {
    // Последняя ошибка на экране — в контекст обращения; истёкшая сессия не ошибка, она обновится.
    if (env.error?.code !== 'UNAUTHORIZED') {
      noteSupportError(`${env.error?.message ?? 'Error'} (${method} ${path.split('?')[0]})`, env.error?.requestId ?? requestId ?? undefined);
      noteFailedRequest(method, path, res.status, env.error?.requestId ?? requestId);
    }
    throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Error', env.error?.details);
  }
  return env.data as T;
}

let refreshing: Promise<void> | null = null;

/** Сессия кончилась совсем: приложение должно увести человека на вход, а не показывать 401. */
export const SIGNED_OUT_EVENT = 'teamcrm:signed-out';

/**
 * Обновление access-токена.
 *
 * Две тонкости, обе выяснились живьём.
 *
 * Первая: refresh-токен на сервере ОДНОРАЗОВЫЙ — при обновлении старый отзывается.
 * Две вкладки, начавшие обновление одновременно, дрались за него, и проигравшая
 * получала «Invalid or expired token» на ровном месте. Поэтому перед запросом
 * перечитываем токен из localStorage: если соседняя вкладка уже обновила его,
 * обновляться второй раз не нужно.
 *
 * Вторая: если обновиться всё-таки нельзя, это конец сессии, а не ошибка запроса.
 * Чистим токены и говорим об этом приложению — иначе человек смотрит на английскую
 * ошибку поверх пустого экрана и не понимает, что делать.
 */
async function tryRefresh(previousAccess: string | null): Promise<void> {
  // соседняя вкладка успела обновить токен — наш запрос просто повторится с новым
  if (tokens.access && tokens.access !== previousAccess) return;
  if (!tokens.refresh) return signOut();

  if (!refreshing) {
    const used = tokens.refresh;
    refreshing = rawRequest<AuthResult>('POST', '/auth/refresh', { refreshToken: used }, false)
      .then((r) => {
        tokens.set(r.accessToken, r.refreshToken);
      })
      .catch((e) => {
        // пока мы ходили за новым токеном, вкладка-сосед могла всё сделать за нас
        if (tokens.refresh && tokens.refresh !== used) return;
        signOut();
        throw e;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

/** Обновить access-токен сейчас (сокет перед подключением, #4634). */
export const refreshAccess = () => tryRefresh(tokens.access);

function signOut(): never {
  tokens.clear();
  window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  throw new ApiError('UNAUTHORIZED', 'Сессия истекла — войдите снова');
}

/**
 * Изменили задачу — сообщаем об этом всему приложению.
 *
 * Иначе счётчики в левой панели пришлось бы дёргать из каждого места, где задачу
 * создают, двигают, закрывают или удаляют: доска, карточка, список, быстрая команда,
 * разбор встречи. Один сигнал из общего места честнее пяти забытых вызовов.
 */
function announceTaskChange(method: string, path: string) {
  if (method === 'GET') return;
  if (!path.startsWith('/tasks')) return;
  window.dispatchEvent(new Event('teamcrm:tasks-changed'));
  // Таймер сам ставит и снимает статус «занят задачей». Панель об этом узнавала
  // только после перезагрузки страницы — под именем месяцами висело «Фокус не задан»,
  // хотя человек работал.
  if (/\/timer\/(start|stop)$/.test(path)) window.dispatchEvent(new Event('teamcrm:focus-changed'));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Запрос с авто-обновлением access-токена при 401 и с пережиданием выкладки.
 *
 * Пока обновляется сервер, API недоступен несколько секунд, и человек видел
 * «Bad response (502)» посреди работы. Чтение повторяем сами — дважды, с паузой:
 * к этому моменту новый контейнер обычно уже отвечает.
 *
 * Изменения (POST/PATCH/DELETE) НЕ повторяем: 502 бывает и после того, как запрос
 * уже дошёл до сервера, и повтор завёл бы вторую задачу. Здесь честнее сказать
 * человеку «сервер обновляется, повторите», чем молча сделать что-то дважды.
 */
/** Задача из «Последних задач» (#4720); stage — тип этапа колонки, done у закрытой. */
export interface RecentTask {
  id: string; title: string; projectId: string; projectName: string; status: string | null;
  stage: 'work' | 'testing' | 'review' | 'done' | string; overdue: boolean; priority: string; at: string;
}

/** Вложение к вопросу QEVO Bot, прочитанное сервером (#4726). */
export interface AnthillAttachment { name: string; kind: 'image' | 'doc'; text: string }

/** Отправка формы с файлом (multipart): конверт ответа тот же, что у request. */
async function upload<T>(
  path: string, fields: Record<string, string | Blob | Blob[] | undefined>, signal?: AbortSignal, retried = false,
): Promise<T> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) fd.append(k, one);
  }
  const access = tokens.access;
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method: 'POST', headers: access ? { Authorization: `Bearer ${access}` } : {}, body: fd, signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError('OFFLINE', 'Нет связи с сервером — файл не отправлен');
  }
  const env = await res.json().catch(() => null);
  /*
    #4664: access-токен живёт 15 минут. Карточку или форму держат открытой дольше —
    и файл отбивался 401 «Upload error», хотя сессия жива. Обновляем и шлём ещё раз.
  */
  if (res.status === 401 && !retried && env?.error?.code !== 'SESSION_REVOKED') {
    await tryRefresh(access);
    return upload<T>(path, fields, signal, true);
  }
  // nginx на слишком большой файл или на выкладке отвечает HTML, а не конвертом
  if (!env) {
    if (res.status === 413) throw new ApiError('PAYLOAD_TOO_LARGE', 'Файл слишком большой для загрузки');
    if (res.status >= 502 && res.status <= 504) throw new ApiError('UNAVAILABLE', 'Сервер обновляется — повторите через несколько секунд');
    throw new ApiError('INTERNAL', `Не удалось отправить файл (${res.status})`);
  }
  if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Не удалось отправить файл', env.error?.details);
  return env.data as T;
}

/** Наружу — для редких ленивых кусков (первый запуск, #4620): их ручки не утяжеляют `api` первого экрана. */
/*
  #5421 п. 8, #5435: склейка одинаковых GET.

  При открытии приложения одно и то же спрашивали по многу раз: «Фокус дня» — 77 запросов,
  /presence — 9 раз (меню, строка статуса, чат-бар), /me — 3, /onboarding — 4: на телефоне
  с медленной сетью это секунды. Одинаковый GET, ушедший одновременно или в пределах
  1,5 с, получает тот же ответ (каждому — своя копия). Любое изменение (POST/PATCH/DELETE)
  сбрасывает запомненное — после действия данные всегда свежие.
*/
const GET_SHARE_MS = 1500;
/** Только то, что разные блоки экрана спрашивают одновременно при открытии; ленты чатов и задач — всегда заново. */
const SHARED_GET = /^\/(me|me\/timer|presence|onboarding|onboarding\/ai-call|users|billing|sprints\/nav|ai\/stats|media\/rooms|nav\/counters[^/]*|inbox\/(counters|prefs)|notifications\/center\/unread|system\/notice|assistant\/(agendas|pings)|focus\/(me|today|workday|sessions\/current)|tasks\/my\/leftovers[^/]*|mobile\/(focus|sync[^/]*)|auth\/organizations)$/;
const getShared = new Map<string, { at: number; p: Promise<unknown> }>();
const copyOf = <T,>(v: T): T => {
  if (v === null || typeof v !== 'object') return v;
  try { return structuredClone(v); } catch { return v; }
};

export async function request<T>(method: string, path: string, body?: unknown, extra?: RequestExtra): Promise<T> {
  if (method !== 'GET') { getShared.clear(); return requestNow<T>(method, path, body, extra); }
  if (!SHARED_GET.test(path.split('?')[0]) && !/^\/(nav\/counters|tasks\/my\/leftovers|mobile\/sync)\?/.test(path)) return requestNow<T>(method, path, body, extra);
  const key = `${tokens.access ?? ''}|${path}`;
  const hit = getShared.get(key);
  if (hit && Date.now() - hit.at < GET_SHARE_MS) return copyOf(await (hit.p as Promise<T>));
  const p = requestNow<T>(method, path, body, extra);
  getShared.set(key, { at: Date.now(), p });
  // ошибку не запоминаем: следующий вызов спросит заново
  p.catch(() => { if (getShared.get(key)?.p === p) getShared.delete(key); });
  if (getShared.size > 200) for (const [k, v] of getShared) if (Date.now() - v.at > GET_SHARE_MS) getShared.delete(k);
  return copyOf(await p);
}

async function requestNow<T>(method: string, path: string, body?: unknown, extra?: RequestExtra): Promise<T> {
  // запоминаем, с каким токеном шли: по нему видно, обновил ли его кто-то параллельно
  const access = tokens.access;
  const retries = method === 'GET' ? 2 : 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await rawRequest<T>(method, path, body, true, extra);
      announceTaskChange(method, path);
      return res;
    } catch (e) {
      // Сессию отозвали (руководство или сам человек с другого устройства): не обновляться, а выйти.
      if (e instanceof ApiError && e.code === 'SESSION_REVOKED') signOut();
      if (e instanceof ApiError && e.code === 'UNAUTHORIZED') {
        await tryRefresh(access);
        const res = await rawRequest<T>(method, path, body, true, extra);
        announceTaskChange(method, path);
        return res;
      }
      if (e instanceof ApiError && e.code === 'UNAVAILABLE' && attempt < retries) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      if (e instanceof ApiError && e.code === 'UNAVAILABLE') {
        throw new ApiError('UNAVAILABLE', 'Сервер обновляется — повторите действие через несколько секунд');
      }
      throw e;
    }
  }
}

/** Сеть не ответила: соединения нет или сервер обновляется. Такое повторяют, а не показывают ошибкой. */
export function isNetworkError(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'OFFLINE' || e.code === 'UNAVAILABLE');
}

/** Изменение легло в очередь и уйдёт, когда появится сеть (волна 9). Для вызывающего — «почти успех». */
export const QUEUED = 'QUEUED';

/**
 * Изменение с ключом идемпотентности и очередью на случай отсутствия сети (ТЗ-9, волна 9).
 *
 * Сначала пробуем отправить сразу — с тем же uuid, что ляжет в очередь: если ответ
 * потерялся по дороге, повтор из очереди сервер узнает по ключу и не сделает дважды.
 * Сети нет — запись в очередь и `ApiError(QUEUED)`: вызывающий очищает поле ввода и
 * показывает «отправится позже», а не красную ошибку.
 */
async function queued<T>(
  method: QueuedChange['method'],
  path: string,
  body: unknown,
  meta: { label: string; preview?: string; ifMatch?: number | null },
): Promise<T> {
  const id = newChangeId();
  try {
    return await request<T>(method, path, body, { idempotencyKey: id, ifMatch: meta.ifMatch });
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    enqueue({ id, method, path, body, ifMatch: meta.ifMatch ?? null, label: meta.label, preview: meta.preview });
    throw new ApiError(QUEUED, 'Нет сети — отправится, когда сеть появится', { id });
  }
}

/** Изменения после курсора (delta-sync, волна 9): ссылки, не содержимое. */
export interface SyncChange {
  id: string;
  entity_type: 'task' | 'task_comment' | 'chat_message' | 'checklist_item';
  entity_id: string;
  parent_id: string | null;
  op: 'insert' | 'update' | 'delete';
  version: number | null;
  at: string;
}
export interface SyncPage { cursor: string; reset: boolean; more: boolean; changes: SyncChange[] }

export const api = {
  /** Повтор записи из офлайн-очереди — тем же ключом, той же версией. */
  replay: (c: QueuedChange) => request<unknown>(c.method, c.path, c.body, { idempotencyKey: c.id, ifMatch: c.ifMatch }),
  /** Оболочка говорит, открыта она или свёрнута: по этому решается, слать ли push. */
  rememberBrowser: (id: string) => request<{ ok: true }>('POST', '/presence/browser', { id }),
  setDeviceState: (deviceId: string, foreground: boolean) =>
    request<{ ok: true }>('POST', `/mobile/devices/${deviceId}/state`, { foreground }),
  mobileSync: (cursor: string | null, limit = 200) =>
    request<SyncPage>('GET', `/mobile/sync?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`),
  // auth
  register: (b: { tenantName?: string; email: string; password: string; fullName?: string; dataRegion?: string; acceptPrivacy: boolean; website?: string; utm?: Record<string, string>; referrerHost?: string; referralCode?: string; partnerCode?: string; metrikaClientId?: string }) =>
    rawRequest<AuthResult | import('../types').VerifyRequired>('POST', '/auth/register', b, false),
  /** Пароль верный — сессия, а при включённом втором факторе — просьба ввести код. */
  login: (b: { email: string; password: string }) =>
    rawRequest<import('../types').LoginResponse>('POST', '/auth/login', b, false),
  loginMfa: (mfaToken: string, code: string) =>
    rawRequest<AuthResult>('POST', '/auth/login/mfa', { mfaToken, code }, false),
  /** Что включено на сервере. Ключей может не быть вовсе — тогда кнопок не будет. */
  authProviders: () => rawRequest<import('../types').AuthProviders>('GET', '/auth/providers', undefined, false),
  googleLogin: (idToken: string, tenantName?: string, acceptPrivacy?: boolean) =>
    rawRequest<import('../types').SocialAuthResult>('POST', '/auth/google', { idToken, tenantName, acceptPrivacy }, false),
  telegramLogin: (data: Record<string, string>) =>
    rawRequest<import('../types').SocialAuthResult>('POST', '/auth/telegram', { data }, false),
  /** #4619: одноразовая ссылка входа из Telegram-бота (?tglogin=<код>). */
  telegramCode: (code: string) => rawRequest<import('../types').LoginResponse>('POST', '/auth/telegram-code', { code }, false),
  logout: () => (tokens.refresh ? rawRequest('POST', '/auth/logout', { refreshToken: tokens.refresh }, false) : Promise.resolve()),
  organizations: () => request<import('../types').OrgRef[]>('GET', '/auth/organizations'),
  switchOrg: (tenantId: string) => request<AuthResult>('POST', '/auth/switch-org', { tenantId }),
  createOrg: (name: string) => request<AuthResult>('POST', '/auth/organizations', { name }),
  /** Переименовать текущее пространство — только создателю. */
  renameOrg: (name: string) => request<{ tenantId: string; name: string }>('PATCH', '/auth/organizations/current', { name }),
  me: () => request<any>('GET', '/me'),
  /** Скачивает защищённый файл (нужен Bearer) как Blob — файлы за JwtAuthGuard, прямая ссылка даёт 401. */
  authedBlob: async (path: string): Promise<Blob> => {
    // путь приходит относительным (`/api/files/…`) — в оболочке ему нужен origin сервера
    const res = await fetch(path.startsWith('/') ? apiUrl(path) : path, { headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {} });
    if (!res.ok) throw new ApiError('INTERNAL', `Не удалось загрузить файл (${res.status})`);
    return res.blob();
  },
  /**
   * То же, что authedBlob, но с ходом загрузки: большой файл качается секундами, и без
   * процента человек не понимает, идёт ли что-то вообще. `pct` — null, если сервер не
   * сообщил размер (тогда показываем просто «скачиваю»).
   */
  authedBlobProgress: async (path: string, onProgress: (pct: number | null) => void): Promise<Blob> => {
    const res = await fetch(path.startsWith('/') ? apiUrl(path) : path, { headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {} });
    if (!res.ok) throw new ApiError('INTERNAL', `Не удалось загрузить файл (${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !total) { onProgress(null); return res.blob(); }
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      onProgress(Math.min(99, Math.round((got / total) * 100)));
    }
    return new Blob(parts as BlobPart[], { type: res.headers.get('content-type') ?? '' });
  },
  /** Возвращает blob-URL защищённого файла для <img>/<a>. */
  authedObjectUrl: async (path: string): Promise<string> => URL.createObjectURL(await api.authedBlob(path)),

  // Этап D — карточка задачи
  /**
   * Переписка задачи: по умолчанию последние сто сообщений — разговор читают с конца.
   * `all` поднимает всю: за ней ходит кнопка «показать предыдущие» и переход к
   * старому сообщению из истории задачи.
   */
  listComments: (taskId: string, all = false) =>
    request<any[]>('GET', `/tasks/${taskId}/comments${all ? '?all=1' : ''}`),
  /**
   * Сообщение в обсуждение задачи.
   *
   * `thread.rootId` уводит ответ в ветку: в общей ленте его не будет — ради этого
   * ветки и заводились. `alsoInChannel` — исключение для ответа, важного всем.
   */
  addComment: (
    taskId: string, body: string, isClientVisible?: boolean, replyToId?: string, replyExcerpt?: string,
    thread?: { rootId?: string | null; alsoInChannel?: boolean },
  ) => {
    // текст уходит через офлайн-очередь: без сети ляжет и отправится позже (волна 9)
    const send = (part: string, first: boolean) =>
      queued<any>('POST', `/tasks/${taskId}/comments`, {
        body: part, isClientVisible,
        replyToId: first ? replyToId : undefined, replyExcerpt: first ? replyExcerpt : undefined,
        threadRootId: thread?.rootId ?? undefined,
        alsoInChannel: thread?.alsoInChannel || undefined,
      }, { label: 'Сообщение в задаче', preview: part });
    // #4955: как в чатах (#4786) — до 8000 знаков одним сообщением, длиннее — несколькими
    // подряд; цитата — у первого, наружу — последнее
    const parts = splitMessage(body, TASK_COMMENT_MAX);
    if (parts.length === 1) return send(body, true);
    return parts.reduce<Promise<any>>((prev, part, i) => prev.then(() => send(part, i === 0)), Promise.resolve(null));
  },
  /** «Дочитал до сюда»: по этим отметкам собирается строка «Просмотрено». */
  markTaskChatRead: (taskId: string, lastReadId: string) =>
    request<{ ok: true; lastReadId: string }>('POST', `/tasks/${taskId}/comments/read`, { lastReadId }),
  /** Кто докуда дочитал переписку задачи. */
  taskChatReaders: (taskId: string) =>
    request<{ userId: string; name: string; lastReadId: string; at: string }[]>('GET', `/tasks/${taskId}/comments/readers`),
  /** Ветка обсуждения: корень и ответы. */
  taskThread: (taskId: string, rootId: string) =>
    request<{ rootId: string; replies: any[] }>('GET', `/tasks/${taskId}/threads/${rootId}`),
  /** Закрепить сообщение задачи или снять закрепление. */
  pinComment: (taskId: string, commentId: string, pinned: boolean) =>
    request<{ pinned: boolean }>('POST', `/tasks/${taskId}/comments/${commentId}/pin`, { pinned }),
  /** Реакция на сообщение: повторное нажатие снимает свою. */
  reactToComment: (taskId: string, commentId: string, emoji: string) =>
    request<{ ok: true }>('POST', `/tasks/${taskId}/comments/${commentId}/reactions`, { emoji }),
  /** Правка своего сообщения: написанное, в отличие от сказанного, можно поправить. */
  editComment: (taskId: string, cid: string, body: string) =>
    request<any>('PATCH', `/tasks/${taskId}/comments/${cid}`, { body }),
  deleteComment: (taskId: string, cid: string) => request<any>('DELETE', `/tasks/${taskId}/comments/${cid}`),
  listAttachments: (taskId: string) => request<any[]>('GET', `/tasks/${taskId}/attachments`),
  deleteAttachment: (taskId: string, aid: string) => request<any>('DELETE', `/tasks/${taskId}/attachments/${aid}`),
  uploadAttachment: (taskId: string, file: File) =>
    upload<any>(`/api/tasks/${taskId}/attachments`, { file }),
  /**
   * «Проверить задачу с помощью ИИ»: сверяет постановку с тем, что показали в задаче.
   *
   * Ответ ложится в переписку задачи, поэтому наверх возвращаем только вердикт —
   * им подсвечиваем кнопку и показываем короткое сообщение.
   */
  reviewTask: (taskId: string) => request<{
    verdict: 'done' | 'partial' | 'not_done' | 'cannot_check';
    summary: string;
    body: string;
  }>('POST', `/tasks/${taskId}/review`),
  listChecklist: (taskId: string) => request<any[]>('GET', `/tasks/${taskId}/checklist`),
  addChecklist: (taskId: string, text: string) => request<any>('POST', `/tasks/${taskId}/checklist`, { text }),
  patchChecklist: (taskId: string, iid: string, b: { text?: string; isDone?: boolean }) => request<any>('PATCH', `/tasks/${taskId}/checklist/${iid}`, b),
  deleteChecklist: (taskId: string, iid: string) => request<any>('DELETE', `/tasks/${taskId}/checklist/${iid}`),
  listLabels: () => request<any[]>('GET', '/labels'),
  /*
    Теги задач (ТЗ «Теги задач + автоматическая AI-разметка»).

    Это те же метки, выросшие до тегов: свои у каждой организации, с цветом, описанием
    для ИИ, архивом вместо удаления и политикой компании. Список приходит вместе с
    настройками — иначе каждое окно спрашивало бы их вторым запросом.
  */
  /*
    Слой безопасности (ТЗ «Централизованная система безопасности»).

    `securityMe` интерфейс спрашивает на входе: по нему он решает, что показывать.
    Решение всё равно принимает сервер на каждом действии — здесь только вид.
  */
  securityMe: () => request<{ permissions: Record<string, { allowed: boolean; scope?: string }>; policy: SecurityPolicy }>('GET', '/security/me'),
  securityRoles: () => request<{ items: any[]; members: SecurityMember[] }>('GET', '/security/roles'),
  memberPermissions: (userId: string) =>
    request<{ permissions: Record<string, unknown> }>('POST', `/security/users/${userId}/permissions`, {}),
  setMemberPermissions: (userId: string, patch: Record<string, unknown>) =>
    request<{ permissions: Record<string, unknown> }>('POST', `/security/users/${userId}/permissions`, patch),
  // #5127: ключи доступа по API (владелец)
  apiTokens: () => request<{ items: ApiTokenRow[] }>('GET', '/auth/api-tokens'),
  createApiToken: (name: string, days?: number) => request<{ id: string; name: string; token: string; hint: string; expiresAt: string | null }>('POST', '/auth/api-tokens', days ? { name, days } : { name }),
  revokeApiToken: (id: string) => request<{ ok: boolean }>('DELETE', `/auth/api-tokens/${id}`),
  securityPolicy: () => request<SecurityPolicy>('GET', '/security/policy'),
  saveSecurityPolicy: (patch: Record<string, unknown>) => request<SecurityPolicy>('POST', '/security/policy', patch),
  securityAudit: (params = '') => request<{ items: any[] }>('GET', `/security/audit${params}`),
  contactReveals: () => request<{ items: any[] }>('GET', '/security/contact-reveals'),
  /** Контакты клиента: замаскированные значения считает сервер. */
  clientContacts: (clientId: string) =>
    request<{
      id: string; name: string; canReveal: boolean; requireReason: boolean;
      fields: Record<string, { value: string | null; masked: boolean }>;
    }>('GET', `/security/clients/${clientId}/contacts`),
  revealContact: (clientId: string, field: string, reason?: string) =>
    request<{ field: string; value: string | null; ttlSeconds: number }>(
      'POST', `/security/clients/${clientId}/reveal`, { field, ...(reason ? { reason } : {}) },
    ),
  /** Корзина задач: что удалено и возврат. */
  taskTrash: () => request<{ items: any[] }>('GET', '/tasks/trash'),
  restoreTask: (id: string) => request<{ restored: boolean }>('POST', `/tasks/${id}/restore`, {}),

  listTags: (archived = false) =>
    request<{ items: TagItem[]; settings: TagSettings }>('GET', `/tags${archived ? '?archived=1' : ''}`),
  createTag: (b: { name: string; color?: string; aiDescription?: string; force?: boolean }) =>
    request<TagItem>('POST', '/tags', b),
  updateTag: (id: string, b: { name?: string; color?: string; aiDescription?: string }) =>
    request<TagItem>('PATCH', `/tags/${id}`, b),
  archiveTag: (id: string) => request<{ ok: boolean }>('POST', `/tags/${id}/archive`, {}),
  restoreTag: (id: string) => request<{ ok: boolean }>('POST', `/tags/${id}/restore`, {}),
  tagSettings: () => request<TagSettings>('GET', '/tags/settings'),
  saveTagSettings: (b: Partial<TagSettings>) => request<TagSettings>('POST', '/tags/settings', b),
  /** Подсказки ИИ по тексту задачи: ничего не сохраняют, решает человек. */
  suggestTags: (b: { title: string; description?: string; checklist?: string[]; projectName?: string }) =>
    request<{
      suggestions: TagSuggestion[]; maybe: TagSuggestion[]; proposed: string | null;
      aiTagging: boolean; offline?: boolean;
    }>('POST', '/tags/suggest', b),
  taskTags: (taskId: string) => request<TagItem[]>('GET', `/tasks/${taskId}/tags`),
  setTaskTags: (taskId: string, tagIds: string[], suggestedTagIds: string[] = []) =>
    request<{ items: TagItem[] }>('POST', `/tasks/${taskId}/tags`, { tagIds, suggestedTagIds }),
  createLabel: (b: { name: string; color?: string }) => request<any>('POST', '/labels', b),
  taskLabels: (taskId: string) => request<any[]>('GET', `/tasks/${taskId}/labels`),
  assignLabel: (taskId: string, labelId: string) => request<any>('POST', `/tasks/${taskId}/labels/${labelId}`),
  unassignLabel: (taskId: string, labelId: string) => request<any>('DELETE', `/tasks/${taskId}/labels/${labelId}`),
  taskActivity: (taskId: string) => request<any[]>('GET', `/tasks/${taskId}/activity`),

  // Этап C — личный кабинет
  updateProfile: (b: { fullName?: string; phone?: string; timezone?: string; locale?: string; radarStuckHours?: number | null; calendarBlockOverlap?: boolean; birthDate?: string | null }) =>
    request<any>('PATCH', '/me', b),
  changePassword: (b: { currentPassword: string; newPassword: string }) =>
    request<any>('POST', '/me/password', b),
  /**
   * Объединение похожих задач: подсказки ИИ, предпросмотр и само объединение.
   *
   * Поиск без `q` — рекомендации по похожести; с `q` — обычный поиск по названию,
   * номеру, проекту, исполнителю и постановщику.
   */
  taskMergeCandidates: (taskId: string, q?: string) => request<{
    items: {
      id: string; title: string; projectId: string; projectName: string | null;
      assigneeName: string | null; managerName: string | null; match: number; reason: string;
    }[];
    searched: boolean;
  }>('GET', `/tasks/${taskId}/merge/candidates${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  /**
   * «Возможно, такая задача уже есть» — проверка до создания.
   *
   * Ищет по набранному названию и описанию; пустой ответ — обычное дело и не ошибка.
   */
  /*
    Шаблоны задач (просьба заказчика: «кнопка сохранить как шаблон»).

    Шаблон — на организацию: смысл в том, чтобы коллега поставил задачу так же, как
    её поставили бы вы. В нём нет ни проекта, ни срока датой, ни файлов — только то,
    что описывает СПОСОБ работы.
  */
  /*
    Путь владельца от регистрации до первой задачи (ТЗ-11).

    Шаги считает сервер по факту работы, а не по нажатиям в подсказке: человек мог
    создать проект мимо неё, и шаг всё равно обязан быть отмечен.
  */
  onboarding: () => request<OnboardingView>('GET', '/onboarding'),
  // ── тариф ИИ (ТЗ-33) ──
  aiPlan: () => request<AiPlanView>('GET', '/ai/plan'),
  aiPlanSelect: (plan: AiPlanCode) => request<AiPlanView>('POST', '/ai/plan/select', { plan_code: plan }),
  aiPlanDowngrade: () => request<AiPlanView>('POST', '/ai/plan/downgrade', {}),
  aiPlanUpgrade: () => request<AiPlanView>('POST', '/ai/plan/upgrade', {}),
  aiLimits: (hardLimit: boolean) => request<AiPlanView>('PATCH', '/ai/limits', { hardLimit }),

  // демо «ИИ-созвон за 30 секунд» (ТЗ-24)
  aiDemoState: () => request<{ invite: boolean; last: AiDemoView | null }>('GET', '/onboarding/ai-call'),
  aiDemoStart: (entryPoint: AiDemoEntry) =>
    request<{ demoId: string; mode: 'ai' | 'rules'; maxSeconds: number }>('POST', '/onboarding/ai-call/start', { entryPoint }),
  aiDemoSkip: (entryPoint: AiDemoEntry) => request<{ skipped: true }>('POST', '/onboarding/ai-call/skip', { entryPoint }),
  aiDemoGet: (demoId: string) => request<AiDemoView>('GET', `/onboarding/ai-call/${demoId}`),
  /** Конец «звонка»: запись голоса или текст. */
  aiDemoFinish: async (demoId: string, input: { audio?: Blob; text?: string }) => {
    const form = new FormData();
    if (input.audio) form.append('audio', input.audio, input.audio.type.includes('mp4') ? 'demo.mp4' : 'demo.webm');
    if (input.text) form.append('text', input.text);
    const res = await fetch(apiUrl(`/api/onboarding/ai-call/${demoId}/finish`), {
      method: 'POST', headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}, body: form,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Не удалось отправить');
    return env.data as { demoId: string; status: string };
  },
  aiDemoCreate: (demoId: string, items: { draftId: string; title?: string; deadlineAt?: string; assignToMe?: boolean }[]) =>
    request<{ projectId: string; created: string[]; failed: { draftId: string; error: string }[] }>(
      'POST', `/onboarding/ai-call/${demoId}/create-tasks`, { items }),
  aiDemoComplete: (demoId: string) => request<{ completed: true }>('POST', `/onboarding/ai-call/${demoId}/complete`),
  aiDemoConvert: (projectId: string, name?: string) =>
    request<{ converted: true }>('POST', `/onboarding/ai-call/projects/${projectId}/convert`, name ? { name } : {}),
  onboardingIndustries: () => request<Industry[]>('GET', '/onboarding/industries'),
  onboardingDepartments: (industry: string) => request<{
    industry: string; title: string;
    departments: { name: string; checked: boolean; exists: boolean }[];
  }>('GET', `/onboarding/departments/suggest?industry=${encodeURIComponent(industry)}`),
  createDepartments: (names: string[]) => request<{ created: number }>('POST', '/onboarding/departments', { names }),
  saveCompany: (b: { name?: string; timezone?: string; industry?: string }) =>
    request<OnboardingView>('POST', '/onboarding/company', b),
  /** Логотип компании: тем же путём, что аватар человека — файл в общее хранилище. */
  uploadLogo: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(apiUrl('/api/onboarding/logo'), {
      method: 'POST',
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      body: fd,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Логотип не загрузился');
    return env.data as { logoFileId: string; logoUrl: string };
  },
  clearLogo: () => request<{ cleared: boolean }>('DELETE', '/onboarding/logo'),
  /** Позвать нескольких разом: ответ по каждому адресу отдельно (ТЗ-11, разд. 25). */
  /** Ответ на догоняющий вопрос «как идёт работа» (ТЗ-11, разд. 50). */
  answerFollowup: (taskId: string, answer: 'on_track' | 'blocked' | 'need_shift', shiftTo?: string) =>
    request<{ answered: string }>('POST', `/tasks/${taskId}/followup`, { answer, shiftTo }),
  inviteMany: (emails: string[], role: string) => request<{
    results: { email: string; ok: boolean; link?: string; error?: string }[];
  }>('POST', '/invites/batch', { emails, role }),
  skipOnboardingStep: (step: string) => request<OnboardingView>('POST', '/onboarding/skip', { step }),
  dismissOnboarding: (dismissed: boolean) => request<OnboardingView>('POST', '/onboarding/dismiss', { dismissed }),

  taskTemplates: () => request<TaskTemplate[]>('GET', '/task-templates'),
  updateTaskTemplate: (id: string, body: {
    name: string; title: string; description: string; priority: string; assigneeId: string | null; projectId: string | null;
    estimateHours: number | null; deadlineDays: number | null; requiresApproval: boolean; checklist: string[]; labelIds: string[]; watcherIds: string[];
  }) => request<TaskTemplate>('PUT', `/task-templates/${id}`, body),
  saveTaskTemplate: (taskId: string, body: { name: string; deadlineDays?: number | null; withProject?: boolean }) =>
    request<TaskTemplate>('POST', `/task-templates/from-task/${taskId}`, {
      name: body.name,
      // null — «без срока»; поле пропускаем, чтобы сервер не считал его по задаче
      ...(body.deadlineDays === undefined ? {} : { deadlineDays: body.deadlineDays ?? 0 }),
    }),
  useTaskTemplate: (id: string) => request<{ used: boolean }>('POST', `/task-templates/${id}/used`),
  deleteTaskTemplate: (id: string) => request<{ removed: boolean }>('DELETE', `/task-templates/${id}`),

  taskDuplicates: (title: string, description?: string) => request<{
    items: {
      id: string; title: string; projectId: string; projectName: string | null;
      assigneeName: string | null; managerName: string | null; match: number; reason: string;
    }[];
  }>('GET', `/tasks/duplicates?title=${encodeURIComponent(title)}`
    + (description ? `&description=${encodeURIComponent(description.slice(0, 4000))}` : '')),
  taskMergePreview: (taskId: string, withId: string) => request<{
    primary: MergeSide; secondary: MergeSide;
    moves: { comments: number; files: number; checklist: number; participants: number; messages: number; meetings: number };
    differentProjects: boolean;
    suggestion: { title: string; description: string; checklist: string[]; byAi: boolean };
  }>('GET', `/tasks/${taskId}/merge/preview?with=${encodeURIComponent(withId)}`),
  mergeTasks: (taskId: string, body: {
    primaryId: string; secondaryId: string; title?: string; description?: string; checklist?: string[];
  }) => request<{ taskId: string; projectId: string; mergedId: string }>('POST', `/tasks/${taskId}/merge`, body),

  /** Личное меню: порядок и скрытые разделы. Настройка человека, а не браузера. */
  /** Настройки интерфейса сливаются на сервере: присылайте только свой кусок. */
  /** #4779: задача из демо на сайте — в новый проект после регистрации. */
  starterDemoTask: (title: string) => request<{ projectId: string | null; taskId: string | null }>('POST', '/onboarding/starter/demo-task', { title }),
  saveUiPrefs: (prefs: { setupNames?: boolean; driveHint?: { never?: boolean }; tgOffer?: { due?: string; later?: number; done?: boolean }; lang?: string; translateChats?: boolean; order?: string[]; hidden?: string[]; home?: string; more?: string[] | null; startup?: string; startProject?: string; chatBar?: { expanded?: boolean; width?: number }; chatSections?: { order?: string[]; collapsed?: string[] }; anthill?: { memoryAuto?: boolean }; checks?: Record<string, boolean>; effects?: EffectsPrefs; tour?: { auto?: boolean; done?: string[]; at?: { key: string; i: number } }; welcome?: { done?: boolean; bot?: unknown; care?: boolean; start?: unknown }; favorites?: { kind: 'project' | 'task' | 'view' | 'file'; id: string; title: string; projectId?: string; url?: string | null; fileId?: string | null; fileName?: string | null }[] }) =>
    { keepPrefs(prefs); return request<{ uiPrefs: any }>('PUT', '/me/ui-prefs', { prefs }); },
  /** Присутствие людей компании — для Chat Bar: в сети, когда видели, что о себе поставили. */
  presence: () => request<{ userId: string; online: boolean; lastSeenAt: string | null; status: 'busy' | 'away' | null }[]>('GET', '/presence'),
  setPresenceStatus: (status: 'busy' | 'away' | null) =>
    request<{ status: 'busy' | 'away' | null }>('PUT', '/presence/status', { status }),

  setNotifications: (prefs: Record<string, unknown>) => request<any>('PUT', '/me/notifications', { prefs }),
  myAvailability: () => request<any[]>('GET', '/me/availability'),
  addMyAvailability: (b: { kind: string; fromDate: string; toDate: string }) => request<any>('POST', '/me/availability', b),
  removeMyAvailability: (id: string) => request<any>('DELETE', `/me/availability/${id}`),
  listSessions: () => request<SessionInfo[]>('GET', '/me/sessions'),
  /** Мобильное устройство (ТЗ-9): регистрация после входа, снятие при выходе. */
  registerDevice: (b: {
    deviceUuid: string; platform: 'android' | 'ios' | 'web'; model?: string; osVersion?: string;
    nativeVersion?: string; webBundleVersion?: string; pushToken?: string;
  }) => request<{ id: string; platform: string; model: string | null }>('POST', '/mobile/devices', b),
  unregisterDevice: (id: string) => request<{ revoked: boolean }>('DELETE', `/mobile/devices/${id}`),
  /** Конфиг оболочки: версии, флаги, политики, авария (ТЗ-9). */
  mobileConfig: () => request<MobileConfig>('GET', '/mobile/config'),
  /** Текущий выпуск Android — для страницы «Скачать приложение», без входа (волна 12). */
  mobileRelease: () => rawRequest<{ android: MobileConfig['android'] }>('GET', '/mobile/release', undefined, false),
  /** Ящик уведомлений по курсору: push — сигнал, ящик — правда. */
  mobileNotifications: (after: string | null) =>
    request<{
      items: InboxItem[]; cursor: string | null; unread: number;
      /** Что ещё не прочитано — по нему чистится шторка (#1531). */
      unreadItems?: { path: string | null; title: string; body: string }[];
    }>('GET', `/mobile/notifications${after ? `?after=${encodeURIComponent(after)}` : ''}`),
  mobileNotificationsRead: (upTo: string) => request<{ ok: boolean }>('POST', '/mobile/notifications/read', { upTo }),
  /** Центр уведомлений (#4655): история, фильтр, поиск; листание назад по `before`. */
  notificationCenter: (q: { before?: string | null; unread?: boolean; category?: NotificationCategory | null; q?: string }) => {
    const p = new URLSearchParams();
    if (q.before) p.set('before', q.before);
    if (q.unread) p.set('unread', '1');
    if (q.category) p.set('category', q.category);
    if (q.q?.trim()) p.set('q', q.q.trim());
    const qs = p.toString();
    return request<CenterPage>('GET', `/notifications/center${qs ? `?${qs}` : ''}`);
  },
  notificationUnread: () => request<{ unread: number }>('GET', '/notifications/center/unread'),
  notificationsRead: (ids: string[]) => request<{ unread: number }>('POST', '/notifications/center/read', { ids }),
  /** #4796: выбранные — снова непрочитанными. */
  notificationsUnread: (ids: string[]) => request<{ unread: number }>('POST', '/notifications/center/unread', { ids }),
  notificationsReadAll: (category?: NotificationCategory | null) =>
    request<{ unread: number }>('POST', '/notifications/center/read-all', category ? { category } : {}),
  /** Политика организации: приватность push и нижняя граница блокировки (владелец). */
  orgPolicy: () => request<OrgPolicy>('GET', '/mobile/org-policy'),
  setOrgPolicy: (b: Partial<OrgPolicy>) => request<OrgPolicy>('POST', '/mobile/org-policy', b),
  /** Устройства и сессии сотрудника — руководству; отзыв гасит сессию сразу. */
  employeeSessions: (userId: string) => request<SessionInfo[]>('GET', `/team/${userId}/sessions`),
  revokeEmployeeSession: (userId: string, sessionId: string) =>
    request<{ revoked: boolean }>('DELETE', `/team/${userId}/sessions/${sessionId}`),
  revokeEmployeeSessions: (userId: string) =>
    request<{ revoked: boolean }>('POST', `/team/${userId}/sessions/revoke-all`, {}),
  revokeSession: (id: string) => request<any>('DELETE', `/me/sessions/${id}`),
  revokeOtherSessions: () => request<any>('POST', '/me/sessions/revoke-all'),
  uploadAvatar: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(apiUrl('/api/me/avatar'), {
      method: 'POST',
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      body: fd,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Upload error');
    return env.data;
  },

  // текущий фокус: над чем человек работает и до какого времени
  getFocus: () => request<Focus | null>('GET', '/focus/me'),
  setFocus: (b: { kind: string; note?: string; minutes?: number; taskId?: string }) =>
    request<Focus>('PUT', '/focus/me', b),
  clearFocus: () => request<{ cleared: boolean }>('DELETE', '/focus/me'),
  /** Кто чем занят прямо сейчас: для ответа «кто свободен» без похода к людям. */
  focusTeam: () => request<Focus[]>('GET', '/focus/team'),

  // AI Секретарь: что система сделала за людей сама
  secretarySummary: () =>
    request<{ actions: number; savedMinutes: number }>(
      'GET', `/secretary/summary?tz=${new Date().getTimezoneOffset()}`,
    ),
  secretaryLog: (limit = 50) => request<AiAction[]>('GET', `/secretary/log?limit=${limit}`),
  /** #4807 §7: строка пользы ИИ под «AI-агентом» — сегодня и 7 дней, только подтверждённое. */
  aiStats: () => request<{ line: string; hint: string; tip: string }>('GET', '/ai/stats'),

  /**
   * Поиск по смыслу: эмбеддинг запроса + pgvector по архиву (задачи, комментарии,
   * встречи, доки, регламенты). Стоит одного дешёвого запроса к модели, поэтому
   * вызывается явным действием, а не на каждую букву.
   */
  semanticSearch: (q: string) =>
    // память компании (ТЗ-21): права до поиска и точная ссылка — встреча с нужной секунды
    request<SemanticHit[]>('GET', `/knowledge/memory?q=${encodeURIComponent(q)}&k=6`),

  /** Разовый вопрос ИИ со ссылками на источники (тот же конвейер и кэш, что у «Спросить ИИ»). */
  brainAnswer: (question: string) =>
    request<{
      answer: string;
      /** #1525: живая ссылка «Вот ссылка на созвон с воспроизведением с 12:15» */
      play?: { link: string; label: string } | null;
      citations: { sourceType: string; sourceId: string; title: string | null; link?: string | null }[];
      cached: boolean;
    }>('POST', '/brain/answer', { question }),

  /** #1525: ранняя проверка нагрузки — до «Создать», ничего не пишет. */
  workloadCheck: (b: { assigneeId: string; projectId: string; priority?: string; deadlineAt?: string | null; deadline?: string | null; directions?: string[] }) =>
    request<{ warn: boolean } & Record<string, any>>('POST', '/workload/check', b),

  /** Поиск командной строки: одна ручка на все источники, права проверяет сервер. */
  search: (q: string) => request<SearchResults>('GET', `/search?q=${encodeURIComponent(q)}`),

  /** Сводка «Пульса команды»: проекты, загрузка людей, узкие места, скорость. */
  /** «Пульс команды» как командный центр (ТЗ-19): всё одним запросом. */
  pulse: () => request<PulseSummary>('GET', `/radar/summary?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || '')}`),
  // изменения по задачам в «Пульсе» (ТЗ-32)
  radarChanges: (q: Record<string, string | undefined>) =>
    request<ChangeSummary>('GET', `/radar/changes?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  radarChangeEvents: (q: Record<string, string | undefined>) =>
    request<{ items: ChangeEvent[]; nextCursor: string | null }>('GET', `/radar/changes/events?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  pulsePreview: (i: { type: PulseActionType; taskId?: string; toUserId?: string; date?: string; text?: string }) =>
    request<{ id: string; preview: string }>('POST', '/radar/actions/preview', i),
  pulseConfirm: (id: string, moves?: { taskId: string; toId: string | null }[]) =>
    request<{ status: string; text: string }>('POST', `/radar/actions/${id}/confirm`, moves ? { moves } : {}),
  pulseReject: (id: string) => request<{ status: string }>('POST', `/radar/actions/${id}/reject`, {}),
  pulseRebalance: (userId: string) => request<PulseRebalance>('POST', `/radar/rebalance/${userId}/preview`, {}),
  pulseFeedback: (kind: string, ref: string, reason: string) => request<{ ok: boolean }>('POST', '/radar/feedback', { kind, ref, reason }),
  pulseTarget: (projectId: string, date: string | null) => request<{ targetDate: string | null }>('PATCH', `/radar/projects/${projectId}/target`, { date }),
  pulseNorm: (userId: string, norm: number | null) => request<{ norm: number }>('PATCH', `/radar/people/${userId}/norm`, { norm }),
  radar: () => request<{
    projects: { id: string; name: string; total: number; closed: number; overdue: number; next_deadline: string | null }[];
    people: { user_id: string; full_name: string; open: number; overdue: number; due_today: number }[];
    stuck: { id: string; project_id: string; title: string; project_name: string; column_name: string; updated_at: string; assignee_name: string | null }[];
    stuckHours: number;
    velocity: { last7: number; prev7: number };
  }>('GET', `/radar?tz=${new Date().getTimezoneOffset()}`),

  /**
   * Счётчики бейджей левой панели одним запросом.
   * Часовой пояс отдаём свой: «сегодня» у человека и на сервере — разные дни.
   */
  navCounters: () =>
    request<{ focus: { decide: number; today: number }; radar: { risks: number } | null }>(
      'GET', `/nav/counters?tz=${new Date().getTimezoneOffset()}`,
    ),

  // projects / board
  listProjects: (includeArchived = false) =>
    request<Project[]>('GET', `/projects${includeArchived ? '?archived=1' : ''}`),
  /**
   * Проекты с цифрами по задачам — для страницы «Проекты».
   *
   * Отдельно от listProjects: панели слева цифры не нужны, а здесь без них таблица
   * бессмысленна.
   */
  projectsStats: (includeArchived = false) =>
    request<(Project & {
      owner_name: string | null; tasks_total: number; tasks_open: number; tasks_overdue: number;
      next_deadline: string | null; members_count: number; visibility?: string;
    })[]>('GET', `/projects/stats${includeArchived ? '?archived=1' : ''}`),
  createProject: (b: { name: string; budget?: number; description?: string; aliases?: string[] }) => request<Project>('POST', '/projects', b),
  /** Правка проекта: переименование и видимость («видят все» / «только участники»). */
  updateProject: (id: string, patch: { name?: string; visibility?: 'all' | 'members'; budget?: number; aliases?: string[]; description?: string }) =>
    request<Project>('PATCH', `/projects/${id}`, patch),
  /** Кто допущен к закрытому проекту. */
  projectMembers: (id: string) =>
    request<{ user_id: string; full_name: string; added_at: string }[]>('GET', `/projects/${id}/members`),
  addProjectMembers: (id: string, userIds: string[]) =>
    request<{ user_id: string; full_name: string }[]>('POST', `/projects/${id}/members`, { userIds }),
  removeProjectMember: (id: string, userId: string) =>
    request<{ user_id: string; full_name: string }[]>('DELETE', `/projects/${id}/members/${userId}`),
  /** Перенести задачу в другой проект: поставили не туда — не надо пересоздавать. */
  moveTaskToProject: (taskId: string, projectId: string) =>
    request<Task>('POST', `/tasks/${taskId}/project`, { projectId }),
  deleteProject: (id: string) => request<{ deleted: boolean }>('DELETE', `/projects/${id}`),
  /** taskId — только эта задача (и колонки): карточка по ссылке не ждёт всю доску (#5492). */
  /** #5435: доска без давно завершённых — в пять раз легче; полная приезжает следом. */
  getBoardRecent: (projectId: string) => request<Board>('GET', `/projects/${projectId}/board?recent=1`),
  getBoard: (projectId: string, taskId?: string) => request<Board>('GET', `/projects/${projectId}/board${taskId ? `?task=${taskId}` : ''}`),
  // колонки доски
  addColumn: (projectId: string, name: string) => request<any>('POST', `/projects/${projectId}/columns`, { name }),
  renameColumn: (projectId: string, colId: string, name: string) => request<any>('PATCH', `/projects/${projectId}/columns/${colId}`, { name }),
  /** ТЗ-30: тип этапа колонки; auto — снова по названию. */
  setColumnStage: (projectId: string, colId: string, stage: string) => request<any>('PATCH', `/projects/${projectId}/columns/${colId}/stage`, { stage }),
  moveColumn: (projectId: string, colId: string, direction: 'left' | 'right') => request<any>('POST', `/projects/${projectId}/columns/${colId}/move`, { direction }),
  reorderColumns: (projectId: string, orderedIds: string[]) => request<any>('POST', `/projects/${projectId}/columns/reorder`, { orderedIds }),
  deleteColumn: (projectId: string, colId: string) => request<{ deleted: boolean }>('DELETE', `/projects/${projectId}/columns/${colId}`),

  // tasks
  createTask: (b: {
    projectId: string; title: string; columnId?: string; description?: string;
    assigneeId?: string; managerId?: string;
    priority?: string; deadlineAt?: string; estimateHours?: number; labelIds?: string[];
    requiresApproval?: boolean; checklist?: string[];
    /** Направления задачи (задача #1295). */
    directions?: string[];
    /* Теги: что предложил ИИ и что подтвердил человек (ТЗ по тегам, п. 52). */
    suggestedTagIds?: string[]; tagsConfirmed?: boolean; confirmedWithoutTags?: boolean;
    /** клиент задачи напрямую (ТЗ-17) */
    clientId?: string;
    /** страж нагрузки (ТЗ-21): видел предупреждение и всё равно ставлю */
    confirmWorkload?: boolean;
    /** соисполнители и наблюдатели сразу при постановке (#4661) */
    coAssigneeIds?: string[]; watcherIds?: string[];
  }) =>
    // #5039: цель Метрики first_task — только для пространства, зарегистрированного здесь, один раз
    request<Task>('POST', '/tasks', b).then((t) => { funnelGoalActive('first_task'); window.dispatchEvent(new Event('qevo:task-created')); return t; }),
  /**
   * Правка полей задачи. `version` — на какую версию правили: сервер сверит (If-Match)
   * и при расхождении ответит 409 с текущей задачей. Без сети — в очередь.
   */
  updateTask: (id: string, b: Partial<{
    title: string; description: string; isBlocked: boolean; priority: string;
    managerId: string | null; assigneeId: string | null;
    /** клиент задачи (ТЗ-17); null — снять */
    clientId: string | null;
  }>, version?: number | null) =>
    queued<Task>('PATCH', `/tasks/${id}`, b, { label: 'Правка задачи', preview: b.title ?? b.description ?? undefined, ifMatch: version ?? null }),
  moveTask: (id: string, b: { columnId: string; position: number; confirmGate?: boolean; noAfterReason?: string }) =>
    request<Task>('POST', `/tasks/${id}/move`, b),

  // условия приёмки работы: читают все, меняет владелец
  handoffGate: () => request<GateSettings>('GET', '/handoff-gate'),
  saveHandoffGate: (b: GateSettings) => request<GateSettings>('PUT', '/handoff-gate', b),

  // клиентский портал (Этап 5)
  portalProjects: () => request<any[]>('GET', '/portal/projects'),
  portalBoard: (id: string) => request<any>('GET', `/portal/projects/${id}/board`),
  portalClients: () => request<any[]>('GET', '/portal/clients'),
  portalCreateClient: (b: { name: string; contact?: string }) => request<any>('POST', '/portal/clients', b),
  portalInviteClient: (cid: string, email: string) => request<{ token: string; email: string }>('POST', `/portal/clients/${cid}/invite`, { email }),
  portalAssignProject: (projectId: string, clientId: string | null) => request<any>('POST', `/portal/projects/${projectId}/assign`, { clientId }),

  // AI Brain (Этап 5, K2)
  brainStart: () => request<{ id: string }>('POST', '/brain/conversations'),
  brainAsk: (id: string, question: string, projectId?: string) => request<{ answer: string; citations: any[]; cached: boolean; promptVersionId: string | null }>('POST', `/brain/conversations/${id}/ask`, { question, projectId }),
  /** Стрим ответа Brain (SSE): onCitations → onDelta* → onDone|onError. Возвращает true, если поток отработал. */
  brainAskStream: async (
    id: string, question: string, projectId: string | undefined,
    on: { onCitations?: (c: any[]) => void; onDelta?: (t: string) => void; onDone?: (d: { messageId: string; cached: boolean; promptVersionId: string | null }) => void; onError?: (m: string) => void },
  ): Promise<boolean> => {
    const res = await fetch(`${BASE}/brain/conversations/${id}/ask/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Tz': deviceTimeZone(), ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}) },
      body: JSON.stringify({ question, projectId }),
    });
    if (!res.ok || !res.body) return false; // вызывающий откатится на нестрим-brainAsk
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const ev = /event: (.+)/.exec(block)?.[1];
        const dm = /data: ([\s\S]+)/.exec(block)?.[1];
        if (!ev || !dm) continue;
        let data: any; try { data = JSON.parse(dm); } catch { continue; }
        if (ev === 'citations') on.onCitations?.(data.citations);
        else if (ev === 'delta') on.onDelta?.(data.text);
        else if (ev === 'done') on.onDone?.(data);
        else if (ev === 'error') on.onError?.(data.message);
      }
    }
    return true;
  },
  /*
    ───── QEVO Bot (ТЗ-6) ─────
    Сессии, вопрос потоком, действия с подтверждением, оценка.
  */
  anthillSessions: () => request<AnthillSession[]>('GET', '/anthill/sessions'),
  /** #4720: шесть последних задач, над которыми работал человек, — «Избранное» в сайдбаре. */
  recentTasks: () => request<RecentTask[]>('GET', '/tasks/my/recent'),
  /** #4726: скриншот, фото или документ → текст, который бот приложит к вопросу. Файл не хранится. */
  anthillAttach: (file: File) => upload<AnthillAttachment>('/api/anthill/attachments', { file }),
  anthillStart: (context?: AnthillContext | null) => request<{ id: string }>('POST', '/anthill/sessions', context ? { context } : {}),
  anthillMessages: (id: string) => request<AnthillMessage[]>('GET', `/anthill/sessions/${id}/messages`),
  // #5176: фоновый помощник
  loopPress: (id: string, index: number) => request<LoopsPressResult>('POST', `/agent-loops/messages/${id}/press`, { index }),
  loopFeedback: (id: string, value: 'useful' | 'mute' | 'why') => request<{ text: string }>('POST', `/agent-loops/messages/${id}/feedback`, { value }),
  loopsPrefs: () => request<LoopsPrefs>('GET', '/agent-loops/prefs'),
  loopsSavePrefs: (p: Partial<Pick<LoopsPrefs, 'enabled' | 'dailyLimit' | 'digestEnabled' | 'digestTime'>>) => request<LoopsPrefs>('PUT', '/agent-loops/prefs', p),
  loopsUnmute: (topic: string) => request<LoopsPrefs>('POST', '/agent-loops/mutes/restore', { topic }),
  anthillDelete: (id: string) => request<{ deleted: boolean }>('DELETE', `/anthill/sessions/${id}`),
  anthillConfirm: (actionId: string) => request<{ status: string; text: string; output: Record<string, unknown>; sources: AnthillSource[]; canUndo: boolean }>('POST', `/anthill/actions/${actionId}/confirm`, {}),
  anthillReject: (actionId: string) => request<{ status: string }>('POST', `/anthill/actions/${actionId}/reject`, {}),
  mailProviders: () => request<MailProvider[]>('GET', '/mailbox/providers'),
  mailAccounts: () => request<MailAccount[]>('GET', '/mailbox/accounts'),
  mailConnect: (i: { provider: string; email: string; password: string; imapHost?: string; imapPort?: number; smtpHost?: string; smtpPort?: number }) =>
    request<MailAccount>('POST', '/mailbox/accounts', i),
  mailDisconnect: (id: string) => request<{ deleted: boolean }>('DELETE', `/mailbox/accounts/${id}`),
  mailMessages: (o: { unread?: boolean; q?: string } = {}) =>
    request<MailMessage[]>('GET', `/mailbox/messages?${new URLSearchParams({ ...(o.unread ? { unread: '1' } : {}), ...(o.q ? { q: o.q } : {}) })}`),
  mailMessage: (id: string) => request<MailMessage & { body: string }>('GET', `/mailbox/messages/${id}`),
  secretaryPrefs: () => request<SecretaryPrefs>('GET', '/anthill/secretary/prefs'),
  saveSecretaryPrefs: (p: Partial<SecretaryPrefs>) => request<SecretaryPrefs>('PATCH', '/anthill/secretary/prefs', p),
  secretaryBrief: (kind: 'morning' | 'evening') => request<{ text: string }>('GET', `/anthill/secretary/brief/${kind}`),
  anthillConfirmRun: (runId: string) => request<{ status: string; text: string; results: { id: string; step: number; status: 'done' | 'failed'; text: string }[] }>('POST', `/anthill/runs/${runId}/confirm`, {}),
  anthillRejectRun: (runId: string) => request<{ status: string }>('POST', `/anthill/runs/${runId}/reject`, {}),
  /** Журнал действий: по нему видно и то, что ещё ждёт подтверждения (разд. 36). */
  anthillActions: () => request<AnthillActionRow[]>('GET', '/anthill/actions'),
  anthillEdit: (actionId: string, patch: Record<string, string>) =>
    request<{ id: string; preview: string; values: Record<string, string> }>('POST', `/anthill/actions/${actionId}/edit`, { patch }),
  anthillUndo: (actionId: string) => request<{ status: string; text: string }>('POST', `/anthill/actions/${actionId}/undo`, {}),
  /* Настройки агента и расход (разд. 52–53): смотрит руководство, меняет владелец. */
  anthillAdmin: () => request<AnthillAdmin>('GET', '/anthill/admin'),
  anthillSaveAdmin: (patch: Partial<Omit<AnthillAdmin, 'hasWebSearchKey'>> & { webSearchKey?: string }) =>
    request<AnthillAdmin>('PATCH', '/anthill/admin', patch),
  anthillUsage: () => request<AnthillUsage>('GET', '/anthill/admin/usage'),

  /* Быстрые ответы (разд. 38): заготовка вместо модели; заводит руководство. */
  anthillResponses: () => request<AnthillResponse[]>('GET', '/anthill/responses'),
  anthillAddResponse: (i: { trigger: string; answer: string; matchKind?: 'keyword' | 'exact'; scope?: 'all' | 'channels' | 'dms'; auto?: boolean }) =>
    request<AnthillResponse>('POST', '/anthill/responses', i),
  anthillEditResponse: (id: string, patch: {
    trigger?: string; answer?: string; matchKind?: 'keyword' | 'exact';
    scope?: 'all' | 'channels' | 'dms'; auto?: boolean; enabled?: boolean;
  }) => request<AnthillResponse>('PATCH', `/anthill/responses/${id}`, patch),
  anthillDeleteResponse: (id: string) => request<{ deleted: boolean }>('DELETE', `/anthill/responses/${id}`),

  /* Навыки (разд. 16–19): записанный порядок работы для того, что делают регулярно. */
  anthillSkills: () => request<AnthillSkill[]>('GET', '/anthill/skills'),
  anthillAddSkill: (i: { name: string; description?: string; whenToUse?: string; steps: string[]; output?: string; visibility?: 'private' | 'company' }) =>
    request<AnthillSkill>('POST', '/anthill/skills', i),
  anthillEditSkill: (id: string, patch: {
    name?: string; description?: string; whenToUse?: string; steps?: string[]; output?: string;
    visibility?: 'private' | 'company'; status?: 'active' | 'archived';
  }) => request<AnthillSkill>('PATCH', `/anthill/skills/${id}`, patch),
  anthillForkSkill: (id: string) => request<AnthillSkill>('POST', `/anthill/skills/${id}/fork`, {}),
  anthillDeleteSkill: (id: string) => request<{ deleted: boolean }>('DELETE', `/anthill/skills/${id}`),

  /* Память агента (ТЗ-6, разд. 20–21): человек видит, что о нём запомнили, и правит это. */
  anthillMemories: () => request<AnthillMemory[]>('GET', '/anthill/memories'),
  anthillRemember: (type: 'preference' | 'topic', title: string, content: string) =>
    request<AnthillMemory>('POST', '/anthill/memories', { type, title, content }),
  anthillEditMemory: (id: string, title: string, content: string) =>
    request<AnthillMemory>('PATCH', `/anthill/memories/${id}`, { title, content }),
  anthillForget: (id: string) => request<{ deleted: boolean }>('DELETE', `/anthill/memories/${id}`),

  /* Регулярные задачи агента (разд. 15). */
  anthillSchedules: () => request<AnthillSchedule[]>('GET', '/anthill/schedules'),
  anthillAddSchedule: (i: { title: string; instruction: string; schedule: string }) =>
    request<AnthillSchedule>('POST', '/anthill/schedules', i),
  anthillPatchSchedule: (id: string, patch: { title?: string; instruction?: string; schedule?: string; status?: 'active' | 'paused' | 'done' }) =>
    request<AnthillSchedule>('PATCH', `/anthill/schedules/${id}`, patch),
  anthillDeleteSchedule: (id: string) => request<{ deleted: boolean }>('DELETE', `/anthill/schedules/${id}`),

  anthillFeedback: (messageId: string, vote: 1 | -1, reason?: string, comment?: string) =>
    request<{ ok: true }>('POST', `/anthill/messages/${messageId}/feedback`, { vote, reason, comment }),
  /**
   * Вопрос потоком (SSE). Возвращает функцию остановки: разрыв соединения = «Остановить»,
   * набранная часть остаётся у человека на экране и в истории.
   */
  anthillAsk: (
    id: string, question: string, context: AnthillContext | null,
    skillId: string | null,
    /** «Глубокий анализ»: несколько волн поиска и отчёт по разделам. */
    deep: boolean,
    on: {
      onStatus?: (t: string) => void; onDelta?: (t: string, replace?: boolean) => void; onSources?: (s: AnthillSource[]) => void;
      onAction?: (a: { id: string; tool: string; preview: string; fields: AnthillField[]; values: Record<string, string> }) => void;
      /** Шаг прогона — готовое сообщение с карточкой; introId — вступление, после которого он встаёт. */
      onStep?: (s: { introId: string; message: { id: string; content: string; action: AnthillAction | null } }) => void;
      onDone?: (d: { messageId: string }) => void; onError?: (m: string) => void;
      /** #4893, п. 4: кнопки следующего шага под ответом. */
      onButtons?: (b: AnthillButton[]) => void;
      /** #5118 п. 1: после кнопок перехода начинается второй ответ (составная фраза) */
      onNext?: () => void;
    },
    /** #4726: вложения, уже прочитанные ботом (anthillAttach) */
    attachments?: AnthillAttachment[],
  ): { stop: () => void; finished: Promise<void> } => {
    const ctrl = new AbortController();
    const finished = (async () => {
      let res: Response;
      try {
        res = await fetch(`${BASE}/anthill/sessions/${id}/ask`, {
          method: 'POST', signal: ctrl.signal,
          // #5311: пояс компьютера и здесь — иначе бот считал даты в поясе профиля (срок 03.12 вместо 04.12)
          headers: { 'Content-Type': 'application/json', 'X-Client-Tz': deviceTimeZone(), ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}) },
          body: JSON.stringify({
            question, screen: window.location.pathname.slice(0, 80), phone: window.matchMedia('(max-width: 720px)').matches,
            context: context ?? undefined, skillId: skillId ?? undefined, deep: deep || undefined,
            attachments: attachments?.length ? attachments.map(({ name, text }) => ({ name, text })) : undefined,
          }),
        });
      } catch (e) { if ((e as Error).name !== 'AbortError') on.onError?.('Нет связи с сервером'); return; }
      if (!res.ok || !res.body) { on.onError?.('Не удалось получить ответ. Попробуйте снова.'); return; }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let sep: number;
          while ((sep = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            const ev = /event: (.+)/.exec(block)?.[1];
            const dm = /data: ([\s\S]+)/.exec(block)?.[1];
            if (!ev || !dm) continue;
            let data: any; try { data = JSON.parse(dm); } catch { continue; }
            if (ev === 'status') on.onStatus?.(data.text);
            else if (ev === 'delta') on.onDelta?.(data.text, !!data.replace);
            else if (ev === 'sources') on.onSources?.(data.sources ?? []);
            else if (ev === 'action') on.onAction?.(data.action);
            else if (ev === 'step') on.onStep?.(data);
            else if (ev === 'buttons') on.onButtons?.(data.buttons ?? []);
            else if (ev === 'next') on.onNext?.();
            else if (ev === 'done') on.onDone?.(data);
            else if (ev === 'error') on.onError?.(data.text ?? data.message);
          }
        }
      } catch (e) { if ((e as Error).name !== 'AbortError') on.onError?.('Связь оборвалась'); }
    })();
    return { stop: () => ctrl.abort(), finished };
  },

  /** Расход ИИ: токены, деньги, по дням и по возможностям (включая незапускавшиеся). */
  /** Проверить выбранную модель настоящим вызовом: отвечает ли она и кто ответил. */
  aiCheckModel: () => request<{
    requested: string; answered: string | null; ok: boolean; fallback: boolean; error: string | null;
  }>('POST', '/ai/settings/check', {}),

  aiUsage: (days = 30) => request<any>('GET', `/ai/usage?days=${days}`),
  aiSettingsGet: () => request<any>('GET', '/ai/settings'),
  aiSettingsSave: (b: { openaiKey?: string; anthropicKey?: string; openrouterKey?: string; kimiKey?: string; yandexKey?: string; brainModel?: string }) => request<any>('PUT', '/ai/settings', b),
  aiSettingsModels: () => request<string[]>('GET', '/ai/settings/models'),

  // PromptOps — версионирование промптов (enh-07)
  prompts: () => request<any[]>('GET', '/prompts'),
  promptVersions: (key: string) => request<any>('GET', `/prompts/${encodeURIComponent(key)}/versions`),
  promptCreateVersion: (key: string, b: { body: string; model?: string; note?: string }) =>
    request<any>('POST', `/prompts/${encodeURIComponent(key)}/versions`, b),
  promptActivate: (key: string, v: number) => request<any>('POST', `/prompts/${encodeURIComponent(key)}/versions/${v}/activate`),
  promptAbTest: (key: string, v: number, split: number) => request<any>('POST', `/prompts/${encodeURIComponent(key)}/versions/${v}/ab`, { split }),
  promptDeprecate: (key: string, v: number) => request<any>('POST', `/prompts/${encodeURIComponent(key)}/versions/${v}/deprecate`),
  promptMetrics: (key: string, days = 30) => request<any>('GET', `/prompts/${encodeURIComponent(key)}/metrics?days=${days}`),
  promptOptimize: (key: string, days = 30) => request<{ key: string; currentVersion: number; current: string; suggestion: string | null; rationale: string | null; warning: string | null; metrics: string; model: string | null }>('POST', `/prompts/${encodeURIComponent(key)}/optimize?days=${days}`),
  promptFeedback: (b: { promptVersionId: string; rating: 1 | -1; reworked?: boolean }) => request<{ ok: boolean }>('POST', '/prompt-feedback', b),

  // база знаний (Этап 5, K1)
  /** «Вторая память» (ТЗ-21): по смыслу и словам, с фильтрами и ссылкой на место в источнике. */
  knowledgeMemory: (q: string, f: { types?: string[]; projectId?: string; from?: string; to?: string; authorId?: string; k?: number } = {}) => {
    const p = new URLSearchParams({ q });
    if (f.types?.length) p.set('types', f.types.join(','));
    if (f.projectId) p.set('projectId', f.projectId);
    if (f.from) p.set('from', f.from);
    if (f.to) p.set('to', f.to);
    if (f.authorId) p.set('authorId', f.authorId);
    if (f.k) p.set('k', String(f.k));
    return request<MemoryHit[]>('GET', `/knowledge/memory?${p.toString()}`);
  },
  supersedeDecision: (id: string, text: string, details?: string) =>
    request<{ decisionId: string; supersededId: string }>('POST', `/chat-analysis/decisions/${id}/supersede`, { text, details }),
  knowledgeSearch: (q: string, k = 8, projectId?: string) => request<any[]>('GET', `/knowledge/search?q=${encodeURIComponent(q)}&k=${k}${projectId ? `&projectId=${projectId}` : ''}`),
  knowledgeStats: () => request<{ chunks: string; sources: string }>('GET', '/knowledge/stats'),
  knowledgeReindex: () => request<{ queued: number }>('POST', '/knowledge/reindex'),
  listRegulations: () => request<any[]>('GET', '/regulations'),
  getRegulation: (id: string) => request<any>('GET', `/regulations/${id}`),
  createRegulation: (b: { title: string; body: string }) => request<any>('POST', '/regulations', b),
  updateRegulation: (id: string, b: { title: string; body: string }) => request<any>('PUT', `/regulations/${id}`, b),
  deleteRegulation: (id: string) => request<any>('DELETE', `/regulations/${id}`),

  // интеграции — Битрикс24 (импорт)
  bitrixConnections: () => request<any[]>('GET', '/integrations/bitrix/connections'),
  bitrixConnect: (webhookUrl: string, label?: string) => request<any>('POST', '/integrations/bitrix/connections', { webhookUrl, label }),
  bitrixDisconnect: (cid: string) => request<any>('DELETE', `/integrations/bitrix/connections/${cid}`),
  bitrixProjects: (cid: string) => request<{ externalId: string; name: string }[]>('GET', `/integrations/bitrix/connections/${cid}/projects`),
  bitrixImport: (cid: string, projectExternalIds: string[], includeGeneralFeed = false) => request<{ runId: string; status: string }>('POST', `/integrations/bitrix/connections/${cid}/import`, { projectExternalIds, includeGeneralFeed }),
  bitrixAnalyzeUngrouped: (cid: string) => request<{ projects: { id: string; name: string }[]; tasks: { externalId: string; title: string; suggestedProjectId: string | null; confidence: number }[] }>('POST', `/integrations/bitrix/connections/${cid}/ungrouped/analyze`),
  bitrixApplyUngrouped: (cid: string, assignments: { externalId: string; projectId: string | null }[]) => request<{ runId: string; status: string }>('POST', `/integrations/bitrix/connections/${cid}/ungrouped/apply`, { assignments }),
  bitrixRun: (id: string) => request<any>('GET', `/integrations/bitrix/runs/${id}`),
  bitrixUnmatched: (cid: string) => request<{ total: number; items: { externalId: string; name: string; email: string }[] }>('GET', `/integrations/bitrix/connections/${cid}/unmatched-users`),
  bitrixDiagnostics: (cid: string) => request<{ scopes: string[]; scopesError: string | null; ungrouped: { count: number | null; error: string | null }; feed: { count: number | null; error: string | null }; groups: { count: number | null; error: string | null } }>('GET', `/integrations/bitrix/connections/${cid}/diagnostics`),
  bitrixMapUser: (cid: string, externalUserId: string, localUserId: string) => request<any>('POST', `/integrations/bitrix/connections/${cid}/user-map`, { externalUserId, localUserId }),
  bitrixMessages: (projectId: string) => request<any[]>('GET', `/integrations/bitrix/projects/${projectId}/messages`),
  // YouGile (E1)
  yougileConnections: () => request<any[]>('GET', '/integrations/yougile/connections'),
  yougileConnect: (apiKey: string, label?: string) => request<any>('POST', '/integrations/yougile/connections', { apiKey, label }),
  yougileDisconnect: (cid: string) => request<any>('DELETE', `/integrations/yougile/connections/${cid}`),
  yougileBoards: (cid: string) => request<{ externalId: string; title: string; projectTitle: string | null }[]>('GET', `/integrations/yougile/connections/${cid}/boards`),
  yougileImport: (cid: string, boardExternalIds: string[]) => request<{ runId: string }>('POST', `/integrations/yougile/connections/${cid}/import`, { boardExternalIds }),
  yougileRun: (id: string) => request<any>('GET', `/integrations/yougile/runs/${id}`),
  yougileUnmatched: (cid: string) => request<{ total: number; items: { externalId: string; name: string; email: string }[] }>('GET', `/integrations/yougile/connections/${cid}/unmatched-users`),
  yougileMapUser: (cid: string, externalUserId: string, localUserId: string) =>
    request<{ mapped: boolean; tasksToRefresh: number }>('POST', `/integrations/yougile/connections/${cid}/user-map`, { externalUserId, localUserId }),
  yougileEnableLive: (cid: string) => request<{ url: string; events: string[]; created: string[] }>('POST', `/integrations/yougile/connections/${cid}/enable-live`),
  // E4: обратная выгрузка CRM → YouGile
  yougileSetPush: (cid: string, enabled: boolean) => request<{ pushEnabled: boolean; liveEvents: string[] }>('POST', `/integrations/yougile/connections/${cid}/push`, { enabled }),
  yougilePushStatus: (cid: string) => request<{
    pushEnabled: boolean; pending: number; done: number; errors: number;
    lastError: { kind: string; message: string; at: string } | null;
  }>('GET', `/integrations/yougile/connections/${cid}/push`),
  // Google-доки из задач → база знаний
  // ИИ-агенты
  agentRun: (taskId: string) => request<{ id: string; status: string; result: string; commentId: string | null; citations: any[] }>('POST', `/agents/tasks/${taskId}/run`),
  agentExecute: (taskId: string, opts?: { presetId?: string; instruction?: string; model?: string }) => request<{ id: string; status: string; declined?: boolean; result: string; commentId: string | null; movedTo: string | null; fileName?: string | null }>('POST', `/agents/tasks/${taskId}/execute`, opts ?? {}),
  agentRuns: (taskId: string) => request<any[]>('GET', `/agents/tasks/${taskId}/runs`),
  agentAccept: (runId: string, toChecklist: boolean) => request<{ accepted: boolean; addedChecklist: number }>('POST', `/agents/runs/${runId}/accept`, { toChecklist }),
  agentReject: (runId: string) => request<{ rejected: boolean }>('POST', `/agents/runs/${runId}/reject`),
  agentRework: (runId: string, feedback: string) => request<{ id: string; status: string; result: string; movedTo: string | null }>('POST', `/agents/runs/${runId}/rework`, { feedback }),
  agentAssign: (taskId: string, autoRun = true, opts?: { presetId?: string; instruction?: string; model?: string }) =>
    request<{ assigned: boolean; run: { status: string; declined?: boolean; movedTo: string | null; fileName?: string | null } | null }>('POST', `/agents/tasks/${taskId}/assign`, { autoRun, ...(opts ?? {}) }),
  agentUnassign: (taskId: string) => request<{ assigned: boolean }>('POST', `/agents/tasks/${taskId}/unassign`),
  // библиотека промптов агента
  agentModels: () => request<string[]>('GET', '/agents/models'),
  agentPrompts: () => request<any[]>('GET', '/agents/prompts'),
  agentPromptCreate: (b: { name: string; instruction: string; model?: string; isShared?: boolean }) => request<any>('POST', '/agents/prompts', b),
  agentPromptUpdate: (id: string, b: { name?: string; instruction?: string; model?: string; isShared?: boolean }) => request<any>('PATCH', `/agents/prompts/${id}`, b),
  agentPromptDelete: (id: string) => request<any>('DELETE', `/agents/prompts/${id}`),
  // NL-команда / Zero-UI
  // Открытая доска едет вместе с командой: задачу почти всегда ставят в проект,
  // на который человек в этот момент смотрит.
  nlParse: (text: string, currentProjectId?: string | null, currentKind?: 'board' | 'last') =>
    request<any>('POST', '/nl/parse', currentProjectId ? { text, currentProjectId, ...(currentKind ? { currentKind } : {}) } : { text }),
  /** Та же команда, но с несколькими поручениями сразу: черновиков столько, сколько задач. */
  /** auto — #4615: проект, руководитель отдела и теги подбираются без вопросов. */
  nlParseMany: (text: string, currentProjectId?: string | null, currentKind?: 'board' | 'last', auto?: boolean) =>
    request<any[]>('POST', '/nl/parse-many', {
      text, ...(currentProjectId ? { currentProjectId, ...(currentKind ? { currentKind } : {}) } : {}), ...(auto ? { auto: true } : {}),
    }),
  // ТЗ 10.11: после 18-й задачи голосом в пробном периоде сервер присылает предупреждение
  nlApply: (body: { intent: string; task?: any; deal?: any }) => request<any>('POST', '/nl/apply', body)
    .then((r) => { if (r?.trialNotice) window.dispatchEvent(new CustomEvent('qevo:notice', { detail: String(r.trialNotice) })); return r; }),
  /** #4665: форма, заполненная голосом, — «Задача поставлена от вас» через 30 секунд. */
  nlConfirmLater: (taskId: string) => request<{ confirmAt: string | null }>('POST', '/nl/confirm-later', { taskId }),
  /** #5271: «Ок» — постановщик проверил автоматически поставленную задачу. */
  nlAutoConfirmOk: (taskId: string) => request<{ ok: true }>('POST', `/nl/auto-confirm/${taskId}/ok`),
  /**
   * Пакет задач из одной команды (ТЗ-10, этап 2).
   *
   * Одна операция вместо N отдельных: у результата есть номер и адрес. Ключ запроса
   * идёт и в заголовке, и в теле — повтор после обрыва связи возвращает тот же пакет,
   * а не создаёт дубли.
   */
  createTaskBatch: (body: {
    drafts: { intent?: string; task?: any }[];
    sourceType?: 'text' | 'voice';
    sourceText?: string;
    clientRequestId: string;
  }) => request<TaskBatch>('POST', '/nl/batches', body, { idempotencyKey: body.clientRequestId }),
  taskBatch: (id: string) => request<TaskBatch>('GET', `/nl/batches/${id}`),
  /** «Подобрать исполнителя» по названию задачи — только по нажатию кнопки. */
  suggestAssignee: (b: { title: string; description?: string; projectId?: string }) =>
    request<AssigneeSuggestion>('POST', '/nl/suggest-assignee', b),
  retryBatchItem: (id: string, itemId: string, task?: any) =>
    request<TaskBatch>('POST', `/nl/batches/${id}/items/${itemId}/retry`, task ? { task } : {}),
  /** Голосовая команда: аудио-запись → Whisper → распознанный текст. */
  /**
   * Длинная надиктовка: отправляем запись и следим за обработкой.
   *
   * Не ждём ответа с задачами в том же запросе — расшифровка десяти минут звука идёт
   * минутами и упирается в любой таймаут по пути. Сервер сохраняет аудио и отвечает
   * сразу, а дальше мы спрашиваем, как дела.
   */
  /** auto — #4666: черновики сразу с автозаполнением, окну не нужен второй разбор. */
  voiceStart: async (blob: Blob, currentProjectId?: string | null, auto?: boolean): Promise<VoiceJob> => {
    const fd = new FormData();
    fd.append('audio', blob, 'voice.webm');
    if (currentProjectId) fd.append('currentProjectId', String(currentProjectId));
    if (auto) fd.append('auto', '1');
    const res = await fetch(`${BASE}/nl/voice`, {
      method: 'POST',
      headers: { 'X-Client-Tz': deviceTimeZone(), ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}) },
      body: fd,
    });
    const env = await res.json().catch(() => ({ ok: false }));
    if (!env.ok) {
      // 413 приходит от прокси без нашего конверта — переводим на человеческий
      const message = res.status === 413
        ? 'Запись слишком большая. Попробуйте продиктовать частями.'
        : env.error?.message ?? 'Не удалось отправить запись';
      throw new ApiError(env.error?.code ?? 'INTERNAL', message);
    }
    return env.data;
  },
  voiceStatus: (id: string) => request<VoiceJob>('GET', `/nl/voice/${id}`),
  voiceRetry: (id: string, currentProjectId?: string | null) =>
    request<VoiceJob>('POST', `/nl/voice/${id}/retry`, currentProjectId ? { currentProjectId } : {}),

  nlTranscribe: async (blob: Blob, signal?: AbortSignal): Promise<{ text: string; reason?: 'no_key' | 'limit' | 'empty' }> => {
    const fd = new FormData();
    fd.append('audio', blob, 'command.webm');
    const res = await fetch(`${BASE}/nl/transcribe`, { method: 'POST', headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}, body: fd, signal });
    const env = await res.json().catch(() => ({ ok: false }));
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Ошибка распознавания речи');
    return env.data;
  },
  // Входящие → авто-задачи
  inboxSources: () => request<any[]>('GET', '/inbox/sources'),
  inboxCreateSource: (label?: string, defaultProjectId?: string) => request<any>('POST', '/inbox/sources', { label, defaultProjectId }),
  inboxDeleteSource: (id: string) => request<any>('DELETE', `/inbox/sources/${id}`),
  inboxItems: (status = 'pending') => request<any[]>('GET', `/inbox/items?status=${status}`),
  /** Голосовая заметка → черновик задачи на ревью (Whisper). */
  inboxVoice: async (blob: Blob, defaultProjectId?: string): Promise<{ itemId: string; text: string }> => {
    const fd = new FormData();
    fd.append('audio', blob, 'note.webm');
    if (defaultProjectId) fd.append('defaultProjectId', defaultProjectId);
    const res = await fetch(`${BASE}/inbox/voice`, { method: 'POST', headers: { 'X-Client-Tz': deviceTimeZone(), ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}) }, body: fd });
    const env = await res.json().catch(() => ({ ok: false }));
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Ошибка распознавания речи');
    return env.data;
  },
  inboxConfirm: (id: string, task: any) => request<any>('POST', `/inbox/items/${id}/confirm`, { task }),
  inboxDismiss: (id: string) => request<any>('POST', `/inbox/items/${id}/dismiss`),
  knowledgeSources: (p: { projectId?: string; type?: string; q?: string; offset?: number }) => {
    const qs = new URLSearchParams();
    if (p.projectId) qs.set('projectId', p.projectId);
    if (p.type) qs.set('type', p.type);
    if (p.q) qs.set('q', p.q);
    if (p.offset) qs.set('offset', String(p.offset));
    return request<{ items: any[]; hasMore: boolean; offset: number; limit: number }>('GET', `/knowledge/sources?${qs.toString()}`);
  },
  knowledgeSource: (type: string, id: string) => request<{ sourceType: string; title: string | null; text: string; url?: string | null; projectName?: string | null }>('GET', `/knowledge/sources/${type}/${id}`),
  gdocsScan: () => request<{ started: boolean }>('POST', '/integrations/gdocs/scan'),
  gdocsStatus: () => request<{ scanning: boolean; total: number; byStatus: Record<string, number> }>('GET', '/integrations/gdocs/status'),

  // deals
  listDeals: () => request<any[]>('GET', '/deals'),
  createDeal: (b: { title: string; amount?: number; plannedMargin?: number }) =>
    request<any>('POST', '/deals', b),
  convertDeal: (id: string) => request<any>('POST', `/deals/${id}/convert`),

  // Этап 2 — time tracking & economics
  startTimer: (taskId: string) => request<import('../types').ActiveTimer>('POST', `/tasks/${taskId}/timer/start`),
  stopTimer: (taskId: string) => request<import('../types').ActiveTimer>('POST', `/tasks/${taskId}/timer/stop`),
  myTimer: () => request<import('../types').ActiveTimer | null>('GET', '/me/timer'),
  getPnl: (projectId: string) => request<import('../types').Pnl>('GET', `/projects/${projectId}/pnl`),
  getProjectCostOfWork: (projectId: string) => request<import('../types').CostOfWork>('GET', `/projects/${projectId}/cost-of-work`),
  createRate: (b: { userId: string; hourlyRate: number }) => request<any>('POST', '/rates', b),

  // Этап 3 — Telegram binding & standup
  telegramLinkCode: () => request<{ code: string; expiresAt: string; botUrl?: string | null; startUrl?: string | null }>('POST', '/me/telegram/link-code'),
  // Спросить секретаря о текущих делах обычным языком
  // «Сделаю сегодня» — ответ делом; по нему считается отклик на напоминания
  actedPing: (id: string) => request<{ done: true }>('POST', `/assistant/pings/${id}/acted`),
  assistantReaction: () => request<{ rate: number; sent: number; muted: string[] }>('GET', '/assistant/reaction'),

  assistantAsk: (question: string) =>
    request<{ kind: string; answer: string }>('POST', '/assistant/ask', { question }),
  assistantEvening: () =>
    request<{ text: string; facts: any }>('GET', '/assistant/evening/preview'),

  // Дыры в данных: задачи без исполнителя и срока — с готовыми предложениями
  assistantGaps: () => request<{
    noAssignee: { taskId: string; title: string; projectId: string; projectName: string;
      assignee?: { userId: string; fullName: string; reason: string } }[];
    noDeadline: { taskId: string; title: string; projectId: string; projectName: string;
      deadline?: { date: string; reason: string } }[];
    counts: { noAssignee: number; noDeadline: number };
  }>('GET', '/assistant/gaps'),
  applyGap: (body: { taskId: string; assigneeId?: string; deadline?: string; confirmOverload?: boolean }) =>
    request<any>('POST', '/assistant/gaps/apply', body),
  skipGap: (taskId: string, kind: 'assignee' | 'deadline') =>
    request<{ skipped: true }>('POST', '/assistant/gaps/skip', { taskId, kind }),

  /** #4779: лимит ИИ пространства — 1 млн токенов в месяц общим ключом. */
  aiLimit: () => request<{ own: boolean; platform: boolean; allowed: boolean; tokensUsed: number; tokensLimit: number | null; resetsAt: string | null; forecast: number | null; serverKey: boolean }>('GET', '/ai/limit'),
  telegramStatus: () => request<{ linked: boolean; botUrl: string | null; invite?: boolean }>('GET', '/me/telegram/status'),
  telegramUnlink: () => request<{ ok: true }>('DELETE', '/me/telegram/link'),
  /** #5467: номер WhatsApp или ник для связи с командой Qevo. */
  telegramContact: (value: string) => request<{ ok: true }>('POST', '/me/telegram/contact', { value }),
  listStandups: () => request<any[]>('GET', '/standup/submissions'),

  // users / team
  listUsers: () => request<any[]>('GET', '/users').then((list) => {
    // #5175: в новом пространстве стало трое — цель team_3plus (один раз, см. metrika)
    if (list.filter((u) => (u.role ?? u.role_code) !== 'client' && u.is_active !== false).length >= 3) funnelGoalActive('team_3plus');
    return list;
  }),
  createUser: (b: { email: string; fullName: string; password: string; role?: string; positionId?: string; groupIds?: string[] }) =>
    request<any>('POST', '/users', b),
  updateUser: (id: string, b: {
    role?: string; positionId?: string | null; groupIds?: string[]; isActive?: boolean;
    /** Чем занимается и можно ли ставить задачи автоматически (ТЗ-10, этап 3). */
    skills?: string[]; canReceiveAutoTasks?: boolean; autoAssignmentWeight?: number;
  }) => request<any>('PATCH', `/users/${id}`, b),
  // positions
  listPositions: () => request<any[]>('GET', '/positions'),
  createPosition: (name: string) => request<any>('POST', '/positions', { name }),
  /** Кому доверено публиковать новости компании. Право на ДОЛЖНОСТИ — см. ленту. */
  setPositionNewsRight: (id: string, canPostNews: boolean) =>
    request<any>('PATCH', `/positions/${id}/news-right`, { canPostNews }),
  deletePosition: (id: string) => request<any>('DELETE', `/positions/${id}`),
  // groups
  // почтовые уведомления
  notificationPrefs: () => request<{ eventKey: string; title: string; enabled: boolean }[]>('GET', '/notifications/prefs'),
  setNotificationPref: (eventKey: string, enabled: boolean) =>
    request<{ ok: true }>('PUT', '/notifications/prefs', { eventKey, enabled }),
  listGroups: () => request<any[]>('GET', '/groups'),
  createGroup: (b: { name: string; kind?: string }) => request<any>('POST', '/groups', b),
  deleteGroup: (id: string) => request<any>('DELETE', `/groups/${id}`),
  groupMembers: (id: string) => request<any[]>('GET', `/groups/${id}/members`),
  addGroupMember: (id: string, userId: string) => request<any>('POST', `/groups/${id}/members`, { userId }),
  /** #4615: руководитель и направления отдела. */
  updateGroup: (id: string, b: { name?: string; leadUserId?: string | null; directions?: string[] }) => request<any>('PATCH', `/groups/${id}`, b),
  removeGroupMember: (id: string, userId: string) => request<any>('DELETE', `/groups/${id}/members/${userId}`),
  // invites
  createInvite: (b: { email: string; role: string; positionId?: string }) =>
    request<{ token: string; email: string }>('POST', '/invites', b).then((r) => { funnelGoalActive('invite_sent'); return r; }),
  acceptInvite: (b: { token: string; fullName: string; password: string; acceptPrivacy: boolean }) =>
    rawRequest<any>('POST', '/invites/accept', b, false),
  // многоразовые ссылки-приглашения
  createInviteLink: (b: { role?: string; positionId?: string; maxUses?: number; expiresInDays?: number }) =>
    request<{ token: string; id: string; role: string; maxUses: number | null; expiresAt: string | null }>('POST', '/invites/links', b)
      .then((r) => { funnelGoalActive('invite_sent'); return r; }),
  listInviteLinks: () => request<any[]>('GET', '/invites/links'),
  deleteInviteLink: (id: string) => request<any>('DELETE', `/invites/links/${id}`),
  inviteLinkInfo: (token: string) => rawRequest<{ tenantName: string; role: string }>('GET', `/invites/links/${token}/info`, undefined, false),
  acceptInviteLink: (b: { token: string; email: string; fullName: string; password: string; acceptPrivacy: boolean }) =>
    rawRequest<any>('POST', '/invites/links/accept', b, false),

  // мессенджер команды
  listChats: () => request<any>('GET', '/chats'),
  /** Переслать сообщение в другой чат — с автором оригинала и вложениями. */
  forwardMessage: (chatId: string, messageId: string, toChatId: string) =>
    request<any>('POST', `/chats/${chatId}/messages/${messageId}/forward`, { toChatId }),
  /** Пакетная пересылка выделенных (#4640): одним запросом, порядок — по времени. */
  forwardMessages: (chatId: string, messageIds: string[], toChatId: string) =>
    request<any>('POST', `/chats/${chatId}/messages/forward`, { toChatId, messageIds }),
  openDm: (userId: string) => request<{ id: string; kind: string }>('POST', '/chats/dm', { userId }),
  createChatGroup: (title: string, userIds: string[]) => request<any>('POST', '/chats/groups', { title, userIds }),
  openProjectChat: (projectId: string) => request<{ id: string; kind: string }>('POST', `/chats/project/${projectId}`),
  /** Человек открыл чат: лента и отметка «прочитано». Только этот запрос снимает ручную пометку «непрочитанное» (#5503). */
  openChatMessages: (chatId: string) => request<any[]>('GET', `/chats/${chatId}/messages?open=1`),
  /** Лента чата: без ключей — хвост, `before` — страница выше, `after` — страница ниже. */
  chatMessages: (chatId: string, before?: string, after?: string) => {
    const q = before ? `?before=${before}` : after ? `?after=${after}` : '';
    return request<any[]>('GET', `/chats/${chatId}/messages${q}`);
  },
  /** Перечитать ленту, не отмечая чат прочитанным: экран обновился сам, человек чат не открывал (#5503). */
  chatMessagesPeek: (chatId: string) => request<any[]>('GET', `/chats/${chatId}/messages?peek=1`),
  /**
   * Сообщение в чат.
   *
   * `thread.rootId` уводит реплику в ветку (в ленте её не будет), `reply` оставляет
   * в ленте, но с шапкой-цитатой — как в Telegram. Это разные вещи, и одна другую
   * не отменяет.
   */
  sendChatMessage: (
    chatId: string, body: string,
    thread?: { rootId?: string; alsoInChannel?: boolean },
    mentionIds?: string[],
    reply?: { toId?: string | null; excerpt?: string | null },
  ) => {
    // #4786: длиннее 8000 знаков — несколькими сообщениями подряд; упоминания и цитата —
    // у первого, наружу — последнее (его и доматывает лента)
    const send = (part: string, first: boolean) =>
      queued<any>('POST', `/chats/${chatId}/messages`, {
        body: part, threadRootId: thread?.rootId, alsoInChannel: thread?.alsoInChannel,
        mentionIds: first ? mentionIds : undefined,
        replyToId: first ? reply?.toId ?? undefined : undefined, replyExcerpt: first ? reply?.excerpt ?? undefined : undefined,
      }, { label: 'Сообщение в чате', preview: part });
    const parts = splitMessage(body);
    if (parts.length === 1) return send(body, true);
    return parts.reduce<Promise<any>>((prev, part, i) => prev.then(() => send(part, i === 0)), Promise.resolve(null));
  },
  // #4832: прочитанный чат гасит и свои всплывашки (Toasts слушает SEEN_EVENT)
  markChatRead: (chatId: string) => request<any>('POST', `/chats/${chatId}/read?open=1`).then((r) => (seen({ chatId: String(chatId) }), r)),
  /** #5503: чат просто на экране, его не открывали. Помеченный вручную непрочитанным сервер не трогает (read: false). */
  markChatReadAuto: (chatId: string) => request<{ read: boolean }>('POST', `/chats/${chatId}/read?auto=1`)
    .then((r) => { if (r.read) seen({ chatId: String(chatId) }); return r; }),
  markAllChatsRead: () => request<{ read: number }>('POST', '/chats/read-all'),
  chatMembers: (chatId: string) => request<{
    canManage: boolean; createdBy: string | null; members: { userId: string; fullName: string }[];
  }>('GET', `/chats/${chatId}/members`),
  addChatMembers: (chatId: string, userIds: string[]) => request<{ added: number }>('POST', `/chats/${chatId}/members`, { userIds }),
  removeChatMember: (chatId: string, userId: string) => request<any>('DELETE', `/chats/${chatId}/members/${userId}`),
  renameChat: (chatId: string, title: string) => request<{ title: string }>('PATCH', `/chats/${chatId}`, { title }),
  leaveChat: (chatId: string) => request<any>('POST', `/chats/${chatId}/leave`),
  deleteChat: (chatId: string) => request<{ deleted: boolean }>('DELETE', `/chats/${chatId}`),
  removeChatGuest: (chatId: string, name: string) => request<{ removed: boolean }>('POST', `/chats/${chatId}/guests/remove`, { name }),
  /**
   * Сайдбар чата (ТЗ-5, этап 2): сведения и участники по ролям одним запросом,
   * материалы по вкладкам, своё сохранённое в этом чате, журнал действий.
   */
  chatInfo: (chatId: string) => request<ChatInfo>('GET', `/chats/${chatId}/info`),
  chatMaterials: (chatId: string, kind: 'media' | 'voice' | 'docs' | 'files' | 'links') =>
    request<{ items: MaterialItem[] }>('GET', `/chats/${chatId}/materials?kind=${kind}`),
  chatSavedIn: (chatId: string) => request<any[]>('GET', `/chats/${chatId}/saved`),
  chatAudit: (chatId: string) => request<{ id: string; action: string; detail: Record<string, unknown>; created_at: string; actor_name: string | null }[]>('GET', `/chats/${chatId}/audit`),
  setChatMemberRole: (chatId: string, userId: string, role: 'admin' | 'member') =>
    request<{ role: string }>('PATCH', `/chats/${chatId}/members/${userId}/role`, { role }),
  /** Задачи чата: выросшие из сообщений и отправленные карточкой (ТЗ-5, этап 3). */
  chatTasks: (chatId: string) => request<{
    total: number; projectId: string | null;
    items: { id: string; title: string; status: string; closed: boolean; deadlineAt: string | null; projectId: string; assigneeName: string | null; relation: string }[];
  }>('GET', `/chats/${chatId}/tasks`),
  /** Миты чата: созвоны отсюда и связанные встречи — с итогом, говорившими и задачами (ТЗ-5, этап 4). */
  chatMeetings: (chatId: string) => request<{
    id: string; title: string; at: string; durationSec: number | null; status: string; summary: string | null;
    tasksCreated: number; participants: string[]; projectId: string | null;
  }[]>('GET', `/chats/${chatId}/meetings`),
  /** «+ Отправить текущую задачу / проект» карточкой в чат. */
  chatShare: (chatId: string, entityType: 'task' | 'project', entityId: string) =>
    request<any>('POST', `/chats/${chatId}/share`, { entityType, entityId }),
  /** Задача коротко — шапка окна чата задачи поверх CRM. */
  taskBrief: (taskId: string) => request<{
    id: string; title: string; projectId: string; projectName: string | null; status: string; closed: boolean;
    assigneeId: string | null; createdBy: string | null; participants: { user_id: string; role: string; full_name: string }[];
  }>('GET', `/tasks/${taskId}/brief`),
  /** Уведомления по чату: все · только упоминания · выключены (ТЗ-5, этап 5). */
  setChatNotify: (chatId: string, notify: 'all' | 'mentions' | 'none') =>
    request<{ notify: string }>('PUT', `/chats/${chatId}/notify`, { notify }),
  /** Проект группы/канала: задачи из переписки ставятся в него; null — отвязать. */
  setChatProject: (chatId: string, projectId: string | null) =>
    request<{ projectId: string | null; projectName: string | null }>('PATCH', `/chats/${chatId}/project`, { projectId }),
  setChatDescription: (chatId: string, description: string) =>
    request<{ description: string | null }>('PATCH', `/chats/${chatId}/description`, { description }),
  deleteChatMessage: (chatId: string, messageId: string) => request<any>('DELETE', `/chats/${chatId}/messages/${messageId}`),
  /**
   * Клип в чат: голосовое сообщение или запись экрана.
   *
   * Расшифровка делается на сервере и ложится в тело сообщения — иначе аудио и видео
   * становятся чёрной дырой: их не найдёт поиск и не разберёт помощник.
   */
  sendChatClip: (chatId: string, blob: Blob, kind: 'voice' | 'screen', signal?: AbortSignal, onProgress?: (part: number) => void) =>
    // загрузка с ходом — отдельным куском: первому экрану она не нужна (#4643)
    import('./clip-upload').then((m) => m.uploadClip(chatId, blob, kind, signal, onProgress)),

  /** Вопрос помощнику в чате: ответ ложится в ту же переписку, при всех. */
  askChatAi: (chatId: string, question: string) =>
    request<any>('POST', `/chats/${chatId}/ai`, { question }),
  /** Сводка непрочитанного в чате: «47 непрочитанных» — не ответ на вопрос «что там». */
  chatAiDigest: (chatId: string) =>
    request<{ text: string; messages: number }>('POST', `/chats/${chatId}/ai/digest`, {}),
  /** «Что я пропустил»: сводка по всем доступным чатам. */
  aiMissed: () => request<{ text: string; messages: number }>('POST', '/chats/ai/digest', {}),
  /** Поиск по переписке словами — только по тому, что доступно спрашивающему. */
  aiSearchChats: (query: string) => request<{
    answer: string;
    refs: { messageId: string; chatId: string; chat: string; author: string | null; at: string; text: string }[];
  }>('POST', '/chats/ai/search', { query }),

  /** Канал — общая тема: публичный виден всем, приватный как группа с названием темы. */
  createChannel: (b: { title: string; description?: string; isPrivate?: boolean; userIds?: string[] }) =>
    request<{ id: string; kind: string; title: string }>('POST', '/chats/channels', b),
  /** Витрина «Все каналы»: только публичные — приватные сюда не приходят вовсе. */
  listChannels: () => request<{
    id: string; title: string | null; description: string | null;
    members: number; joined: boolean; last_message_at: string | null;
  }[]>('GET', '/chats/channels'),
  joinChannel: (chatId: string) => request<{ id: string }>('POST', `/chats/${chatId}/join`, {}),
  /** Закрепить чат сверху списка или снять — порядок личный. */
  toggleChatFavorite: (chatId: string) => request<{ favorite: boolean }>('POST', `/chats/${chatId}/favorite`, {}),
  /** «Пометить как непрочитанное» — как в Telegram: вернуться к разговору позже. Снимается открытием чата. */
  markChatUnread: (chatId: string) => request<{ unread: boolean }>('POST', `/chats/${chatId}/unread`, {}),
  /** #5063: кто прочитал моё сообщение (только автору). */
  messageReaders: (chatId: string, messageId: string) =>
    request<{ read: { id: string; name: string; at: string }[]; unread: { id: string; name: string }[] }>('GET', `/chats/${chatId}/messages/${messageId}/readers`),
  /** С этого сообщения и дальше — снова непрочитанное; чат покажет их число. Только для чужих сообщений. */
  markUnreadFromMessage: (chatId: string, messageId: string) =>
    request<{ unread: boolean }>('POST', `/chats/${chatId}/messages/${messageId}/unread`, {}),
  /**
   * Внешний чат: разговор с клиентом или подрядчиком по ссылке.
   *
   * Отдельный от внутренних намеренно: «клиент опять поменял требования» говорят во
   * внутреннем чате проекта, и уехать клиенту оно не может.
   */
  createExternalChat: (b: { title: string; clientId?: string; userIds?: string[] }) =>
    request<{ id: string; kind: string; title: string }>('POST', '/chats/external', b),

  /** Переписка глазами гостя: токен из ссылки, один-единственный разговор. */
  guestChatMessages: (token: string) =>
    rawRequest<any[]>('POST', '/meet/guest/chat/messages', { token }, false),
  guestChatSend: (token: string, body: string) =>
    rawRequest<any>('POST', '/meet/guest/chat/send', { token, body }, false),

  /** Чат с собой: ссылки и мысли на потом. Открывается один и тот же. */
  openSelfChat: () => request<{ id: string; kind: string; title: string }>('POST', '/chats/self', {}),

  /**
   * Задача из сообщения: сначала черновик (ИИ раскладывает фразу на постановку,
   * шаги и срок), потом создание — формулировку человек правит сам.
   */
  messageTaskDraft: (chatId: string, messageId: string) =>
    request<any>('POST', `/chats/${chatId}/messages/${messageId}/task/draft`, {}),
  /*
    Черновик задачи из сообщения (ТЗ «Создание задач из сообщений в чате»).

    Живёт на сервере, а не в окне: между «Создать задачу» и «Создать» бот может спросить
    автора о проекте и ждать ответа, и всё это обязано пережить перезагрузку страницы.
  */
  startMessageTaskDraft: (chatId: string, messageId: string, catcherFactId?: string | null) =>
    request<any>('POST', `/chats/${chatId}/messages/${messageId}/task-draft`, catcherFactId ? { catcherFactId } : {}),
  messageTaskDraftById: (draftId: string) => request<any>('GET', `/chats/task-drafts/${draftId}`),
  patchMessageTaskDraft: (draftId: string, body: Record<string, unknown>) =>
    request<any>('PATCH', `/chats/task-drafts/${draftId}`, body),
  askMessageTaskDraft: (draftId: string) => request<any>('POST', `/chats/task-drafts/${draftId}/ask`, {}),
  confirmMessageTaskDraft: (
    draftId: string,
    tags?: {
      tagIds?: string[]; suggestedTagIds?: string[]; tagsConfirmed?: boolean; confirmedWithoutTags?: boolean;
      /** ТЗ-26: «оставить как есть» в предупреждении о перегрузе, несколько задач, фрагмент голосового */
      confirmWorkload?: boolean; mode?: 'single' | 'split'; audio?: 'allow' | 'none';
    },
  ) =>
    request<{ taskId: string; title: string; projectId: string; already: boolean; taskIds?: string[] }>(
      'POST', `/chats/task-drafts/${draftId}/confirm`, tags ?? {},
    ),
  /** «Сделай короче», «разбей на 3», «поставь Сергея», «срок пятница» (ТЗ-26). */
  instructMessageTaskDraft: (draftId: string, text: string) => request<any>('POST', `/chats/task-drafts/${draftId}/instruct`, { text }),
  retryMessageTaskDraft: (draftId: string) => request<any>('POST', `/chats/task-drafts/${draftId}/retry`, {}),
  cancelMessageTaskDraft: (draftId: string) => request<any>('POST', `/chats/task-drafts/${draftId}/cancel`, {}),
  /** Незавершённые черновики чата — строки состояния под сообщениями. */
  openTaskDrafts: (chatId: string) => request<{ items: any[] }>('GET', `/chats/${chatId}/task-drafts`),
  createTaskFromMessage: (chatId: string, messageId: string, task: Record<string, unknown>) =>
    request<{ taskId: string; title: string; projectId: string }>('POST', `/chats/${chatId}/messages/${messageId}/task`, task),
  /**
   * Порядок досок — общий для компании.
   *
   * `saveProjectOrder` сохраняет перетаскивание, `setProjectDefault` помечает доску
   * основной (такие всегда первыми), `resetProjectOrder` возвращает понятный вид
   * после импорта: основные наверх, остальные по алфавиту.
   */
  saveProjectOrder: (ids: string[]) => request<{ saved: number }>('POST', '/projects/order', { ids }),
  resetProjectOrder: () => request<import('../types').Project[]>('POST', '/projects/order/default'),
  /** Ответственный за проект — показывается в шапке чата проекта; пусто — снять. */
  setProjectOwner: (id: string, userId: string | null) =>
    request<{ ownerUserId: string | null }>('POST', `/projects/${id}/owner`, { userId }),
  setProjectDefault: (id: string, isDefault: boolean) =>
    request<{ isDefault: boolean }>('POST', `/projects/${id}/default`, { isDefault }),
  /**
   * Поддержка: обращение — обычная задача владельцу в проекте поддержки.
   * Какой проект принимает обращения, выбирает руководитель в настройках проекта.
   */
  // ── служба заботы (ТЗ-8): живой разговор, а не заявки ──
  /** Что показать в панели: живой разговор, история, дежурные и честное время ответа. */
  supportDesk: () => request<SupportDesk>('GET', '/support/desk'),
  /** Разговор целиком. */
  supportConversation: (id: string) => request<SupportConversation>('GET', `/support/desk/${id}`),
  /**
   * Написать в поддержку.
   *
   * Разговор заводится сам при первом сообщении — ни темы, ни категории у человека
   * не спрашиваем. Контекст уходит вместе с сообщением: адрес, раздел, сущность,
   * браузер, сборка, последняя ошибка — и ничего сверх этого.
   */
  supportSend: (text: string, context?: SupportContextInput) =>
    request<SupportConversation>('POST', '/support/desk/messages', { text, context }),
  supportCallHuman: (id: string) => request<SupportConversation>('POST', `/support/desk/${id}/human`, {}),
  supportConfirm: (id: string, ok: boolean, csat?: number, reason?: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/confirm`, { ok, csat, reason }),
  /** «Вопрос снят»: закрыть свой разговор, не дожидаясь ответа специалиста. */
  supportClose: (id: string, csat?: number) =>
    request<SupportConversation>('POST', `/support/desk/${id}/close`, { csat }),
  supportReopen: (id: string, text?: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/reopen`, { text }),
  /** Сторона дежурного: очередь, подключение, ответ, «кажется, решено». */
  /**
   * Очередь дежурного с отборами.
   *
   * Пустой отбор отдаёт очередь целиком — так же, как раньше. `assigned: 'me'`
   * разбирается на сервере: номер человека знает он, а не браузер.
   */
  supportQueue: (f: SupportQueueFilter = {}) => {
    const q = new URLSearchParams();
    if (f.skill) q.set('skill', f.skill);
    if (f.priority) q.set('priority', f.priority);
    if (f.assigned) q.set('assigned', f.assigned);
    if (f.waiting) q.set('waiting', String(f.waiting));
    const tail = q.toString();
    return request<SupportQueueItem[]>('GET', `/support/desk/queue${tail ? `?${tail}` : ''}`);
  },
  /** Назначить обращение: себе или, если можно, другому. */
  supportAssign: (id: string, agentId?: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/assign`, { agentId }),
  /** Снять с себя: разговор вернётся в очередь и сразу поищет нового исполнителя. */
  supportUnassign: (id: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/unassign`, {}),
  supportJoin: (id: string) => request<SupportConversation>('POST', `/support/desk/${id}/join`, {}),
  supportReply: (id: string, text: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/reply`, { text }),
  supportResolve: (id: string, text?: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/resolve`, { text }),
  /** Снимок экрана к обращению: его присылают вместо тысячи слов. */
  supportAttach: async (file: File, text: string, conversationId?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (text) fd.append('text', text);
    // Специалист прикладывает файл в чужой разговор — он должен лечь туда же.
    if (conversationId) fd.append('conversationId', conversationId);
    const res = await fetch(apiUrl('/api/support/desk/messages/file'), {
      method: 'POST', headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}, body: fd,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Файл не отправился');
    return env.data as SupportConversation;
  },

  /** Подключить инженера: он приходит в тот же разговор и видит его целиком. */
  supportAddEngineer: (id: string, userId: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/engineer`, { userId }),
  /** Завести баг из разговора: контекст уезжает в задачу сам. */
  supportCreateBug: (id: string, title?: string, kind: 'bug' | 'feedback' = 'bug') =>
    request<{ taskId: string; projectId: string; conversation: SupportConversation }>(
      'POST', `/support/desk/${id}/bug`, { title, kind },
    ),
  // консьерж-поддержка (ТЗ-29)
  supportConcierge: () => request<SupportConcierge>('GET', '/support/desk/concierge'),
  supportSetMyStatus: (status: 'available' | 'busy' | 'away') => request<SupportConcierge>('PATCH', '/support/desk/concierge/me', { status }),
  supportShifts: () => request<{ id: string; userId: string; name: string; startsAt: string; endsAt: string }[]>('GET', '/support/desk/concierge/shifts'),
  supportAddShift: (userId: string, startsAt: string, endsAt: string) =>
    request<{ id: string; userId: string; name: string; startsAt: string; endsAt: string }[]>('POST', '/support/desk/concierge/shifts', { userId, startsAt, endsAt }),
  supportCancelShift: (id: string) => request<{ id: string; userId: string; name: string; startsAt: string; endsAt: string }[]>('DELETE', `/support/desk/concierge/shifts/${id}`),
  supportConciergeMetrics: () => request<{ huddleOffered: number; huddleAcceptRate: number | null; resolved: number; firstContactResolution: number | null }>('GET', '/support/desk/concierge/metrics'),
  supportCallbackState: () => request<{ waiting: boolean; since: string | null }>('GET', '/support/desk/concierge/callback'),
  supportCallback: () => request<{ waiting: boolean; since: string | null }>('POST', '/support/desk/concierge/callback'),
  supportCancelCallback: () => request<{ waiting: boolean }>('DELETE', '/support/desk/concierge/callback'),
  supportRecording: (id: string, allow: boolean) => request<SupportConversation>('POST', `/support/desk/${id}/recording`, { allow }),
  supportResolution: (id: string, works: boolean) => request<SupportConversation>('POST', `/support/desk/${id}/resolution`, { works }),
  supportOfferTest: (id: string) => request<SupportConversation>('POST', `/support/desk/${id}/offer-test`),
  supportAccess: (id: string) => request<SupportAccessGrant[]>('GET', `/support/desk/${id}/access`),
  supportRequestAccess: (id: string, reason?: string) => request<SupportAccessGrant[]>('POST', `/support/desk/${id}/access`, reason ? { reason } : {}),
  supportDecideAccess: (id: string, grantId: string, allow: boolean, projectId?: string) =>
    request<SupportAccessGrant[]>('POST', `/support/desk/${id}/access/${grantId}/decide`, { allow, ...(projectId ? { projectId } : {}) }),
  supportRevokeAccess: (id: string, grantId: string) => request<SupportAccessGrant[]>('POST', `/support/desk/${id}/access/${grantId}/revoke`),
  supportAccessView: (id: string, grantId: string) => request<{
    project: { id: string; name: string; visibility: string; owner_name: string | null; created_at: string; client_name: string | null } | null;
    columns: { name: string; position: number; tasks: number }[];
    members: { full_name: string }[];
    expiresAt: string;
  }>('GET', `/support/desk/${id}/access/${grantId}/view`),
  /**
   * Созвон по просьбе и согласию.
   *
   * «Попросить» никому не звонит: вторая сторона видит карточку и отвечает. Комнату и
   * гостевую ссылку поднимает тот, кто СОГЛАСИЛСЯ, и передаёт их сюда.
   */
  supportRequestCall: (id: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/call/request`, {}),
  supportAcceptCall: (id: string, roomId: string, joinUrl?: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/call/accept`, { roomId, joinUrl }),
  supportDeclineCall: (id: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/call/decline`, {}),
  /** Пометить, что созвон идёт по этому обращению: итог вернётся в разговор. */
  supportHuddle: (id: string, roomId: string) =>
    request<{ roomId: string }>('POST', `/support/desk/${id}/huddle`, { roomId }),
  /** Диагностика для специалиста: контекст, заведённые баги, время ответов. */
  supportDiagnostics: (id: string) => request<{
    context: Record<string, string | null> | null;
    issues: { taskId: string; projectId: string; title: string; type: string; closed: boolean }[];
    sla: { createdAt: string; firstResponseAt: string | null; resolvedAt: string | null; reopens: number };
  }>('GET', `/support/desk/${id}/diagnostics`),
  /** Сводка службы заботы — для руководителя. */
  supportDashboard: () => request<{
    total: number; active: number; waiting: number; resolved: number;
    firstResponseSeconds: number | null; aiResponseSeconds: number | null;
    queueWaitSeconds: number | null; resolutionSeconds: number | null;
    escalated: number; escalatedUnsure: number;
    csatAvg: number | null; csatCount: number; reopened: number; solvedByAi: number;
  }>('GET', '/support/desk/dashboard'),
  supportSla: () => request<SupportSla>('GET', '/support/desk/sla'),

  /** Предложить действие человеку (право дежурного). */
  supportProposeAction: (id: string, kind: string, entityId: string, value?: string | null) =>
    request<SupportConversation>('POST', `/support/desk/${id}/actions`, { kind, entityId, value }),
  /** ТЗ-34: прогресс инженера и журнал нажатий на экране клиента */
  supportSetProgress: (id: string, p: { text: string; percent: number; minutesLeft: number | null }) =>
    request<SupportConversation>('PATCH', `/support/desk/${id}/progress`, p),
  supportScreenTap: (id: string, event: 'allow' | 'deny' | 'tap', label?: string) =>
    request<{ ok: boolean }>('POST', `/support/desk/${id}/screen-tap`, { event, label }),
  /** Слово человека: разрешить или отклонить. Без него не происходит ничего. */
  supportDecideAction: (id: string, actionId: string, allow: boolean) =>
    request<SupportConversation>('POST', `/support/desk/${id}/actions/${actionId}`, { allow }),
  supportUndoAction: (id: string, actionId: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/actions/${actionId}/undo`, {}),
  /** Вернуть помощника в разговор — явным решением специалиста. */
  supportReturnAi: (id: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/ai/return`, {}),
  /**
   * Перевести обращение в другое состояние.
   *
   * Правила «кто что может» проверяет сервер: недопустимый переход возвращает понятный
   * отказ, а не молчаливое изменение.
   */
  supportSetStatus: (id: string, to: string, note?: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/status`, { to, note }),
  /** Внутренние заметки специалиста: клиенту они не отдаются ни одной ручкой. */
  supportNotes: (id: string) => request<{
    id: string; authorId: string; authorName: string; body: string; createdAt: string;
  }[]>('GET', `/support/desk/${id}/notes`),
  supportAddNote: (id: string, text: string) => request<{
    id: string; authorId: string; authorName: string; body: string; createdAt: string;
  }[]>('POST', `/support/desk/${id}/notes`, { text }),
  /** Лента событий обращения: что с ним происходило — одним экраном. */
  supportTimeline: (id: string) => request<{
    escalationLevel: number; reopens: number;
    events: { at: string; kind: string; text: string }[];
  }>('GET', `/support/desk/${id}/timeline`),
  /** Копилот дежурного: суть, что проверить, что сказать человеку. */
  supportCopilot: (id: string) => request<{
    summary: string | null;
    known: { id: string; taskId: string; title: string } | null;
  }>('POST', `/support/desk/${id}/copilot`, {}),
  /**
   * Инженер: только те обращения, куда его позвали.
   *
   * Общей очереди у инженера нет намеренно — он подключается по эскалации, а не
   * разбирает поток обращений.
   */
  supportEscalations: () => request<SupportEscalation[]>('GET', '/support/desk/escalations'),
  /** Кому из инженеров открыт разговор и до какого времени. */
  supportEngineers: (id: string) => request<SupportEngineerGrant[]>('GET', `/support/desk/${id}/engineers`),
  /** Закрыть инженеру доступ: эскалация кончилась — кончается и право читать. */
  supportRevokeEngineer: (id: string, engineerId: string) =>
    request<SupportConversation>('POST', `/support/desk/${id}/engineer/${engineerId}/revoke`, {}),

  /** Известные проблемы. */
  supportKnownIssues: () => request<{
    id: string; taskId: string; title: string; pattern: string; active: boolean; fixed: boolean;
  }[]>('GET', '/support/desk/known/list'),
  supportAddKnownIssue: (taskId: string, title: string, pattern?: string) =>
    request<{ id: string; taskId: string }>('POST', '/support/desk/known', { taskId, title, pattern }),
  supportSetKnownIssue: (id: string, active: boolean) =>
    request<unknown[]>('POST', `/support/desk/known/${id}`, { active }),
  /** Массовый сбой: объявить и закрыть. */
  supportDeclareIncident: (title: string, message: string) =>
    request<{ id: string; title: string }>('POST', '/support/desk/incident', { title, message }),
  supportResolveIncident: (id: string) =>
    request<{ resolved: true }>('POST', `/support/desk/incident/${id}/resolve`, {}),

  /**
   * Справочник по системе — то, из чего отвечает помощник службы заботы.
   *
   * Документация лежит рядом с кодом и загружается в базу знаний регламентами:
   * помощник и QEVO Bot читают один источник, а не каждый свой.
   */
  supportHandbook: () => request<SupportHandbook>('GET', '/support/desk/handbook/state'),
  /** Под каким именем и каким тоном первая линия говорит с клиентами (руководству службы). */
  supportPersona: () => request<{ name: string; tone: string }>('GET', '/support/desk/settings/persona'),
  supportSetPersona: (body: { name: string; tone?: string }) =>
    request<{ name: string; tone: string }>('POST', '/support/desk/settings/persona', body),
  supportLoadHandbook: () =>
    request<SupportHandbook & { added: number; updated: number; total: number }>(
      'POST', '/support/desk/handbook/load', {},
    ),
  /**
   * Консоль техотдела: кабинет разработчика продукта.
   *
   * Служба заботы у коробочного продукта вендорская — отвечает разработчик, а не сама
   * компания-клиент. Поэтому её настройки живут здесь, и клиенту этих ручек не видно.
   */
  platformMe: () => request<{ staff: boolean; admin: boolean; configured: boolean }>('GET', '/platform/me'),
  platformStaff: () => request<PlatformStaff[]>('GET', '/platform/staff'),
  platformRoles: () => request<{ id: string; title: string }[]>('GET', '/platform/roles'),
  platformCandidates: () => request<PlatformCandidate[]>('GET', '/platform/staff/candidates'),
  platformSetStaff: (
    userId: string,
    patch: { active?: boolean; role?: string; skills?: string[]; maxConversations?: number; remove?: boolean },
  ) =>
    request<PlatformStaff[]>('POST', '/platform/staff', { userId, ...patch }),
  // Разбор переписки (ТЗ-12): агент читает затихшие разговоры и показывает, что понял.
  chatAnalysisSettings: () => request<import('../types').ChatAnalysisSettings>('GET', '/chat-analysis/settings'),
  saveChatAnalysisSettings: (b: {
    enabled?: boolean; quietMinutes?: number; mode?: string; askInChat?: boolean; monthlyLimitUsd?: number | null;
    dailyEnabled?: boolean; dailyHour?: number; dailySummary?: boolean;
  }) =>
    request<import('../types').ChatAnalysisSettings>('PATCH', '/chat-analysis/settings', b),
  chatAnalysisActions: (chatId?: string) =>
    request<import('../types').ChatAnalysisAction[]>('GET', `/chat-analysis/actions${chatId ? `?chatId=${chatId}` : ''}`),
  chatAnalysisRuns: () => request<import('../types').ChatAnalysisRun[]>('GET', '/chat-analysis/runs'),
  /** «ИИ определил правильно?» — о наблюдении или о задаче, заведённой по переписке. */
  chatActionFeedback: (id: string, b: { correct: boolean; reasons?: string[] }) =>
    request<{ actionId: string; correct: boolean }>('POST', `/chat-analysis/actions/${id}/feedback`, b),
  aiTaskFeedback: (taskId: string, b: { correct: boolean; reasons?: string[] }) =>
    request<{ actionId: string; correct: boolean }>('POST', `/chat-analysis/tasks/${taskId}/feedback`, b),
  /** Примеры для проверки качества: рассмотренные наблюдения с сообщениями. */
  chatAnalysisExamples: () => request<unknown[]>('GET', '/chat-analysis/examples'),
  /** Суточная сверка по кнопке: сводку возвращает на экран, никому не шлёт. */
  runChatDaily: () => request<{ chats: number; digest: string | null }>('POST', '/chat-analysis/daily', {}),
  chatAnalysisStats: () => request<import('../types').ChatAnalysisStats>('GET', '/chat-analysis/stats'),
  undoChatAction: (id: string) =>
    request<{ actionId: string; status: string }>('POST', `/chat-analysis/actions/${id}/undo`, {}),
  /** Отмена из карточки: задача, которую агент завёл сам, уходит в корзину. */
  /** Направления задачи отметками (задача #1295). */
  setTaskDirections: (taskId: string, directions: string[]) =>
    request<import('../types').Task>('PATCH', `/tasks/${taskId}/directions`, { directions }),
  /**
   * Автоподбор без модели (задачи #1295, #1363): направления по словам текста и
   * исполнитель по ним. Бесплатный — форма зовёт его на лету.
   */
  autoAssign: (b: { title: string; description?: string; projectId?: string; directions?: string[] }) =>
    request<{
      directions: string[]; assigneeId: string | null; assigneeName: string | null; reason: string; items: number;
      /** #5598: «на меня» в тексте; срок — как написал человек; title — дело без «на меня» и даты */
      self?: boolean; title?: string; deadline?: string | null; deadlineAt?: string | null; deadlineUnclear?: boolean;
    }>(
      'POST', '/nl/auto-assign', b),
  /** «Не принимать без выполненного чек-листа» — решает постановщик. */
  /** #4763: не принимать без скриншотов результата */
  setShotsRequired: (taskId: string, required: boolean) => request<any>('PATCH', `/tasks/${taskId}/shots-required`, { required }),
  setChecklistRequired: (taskId: string, required: boolean) =>
    request<import('../types').Task>('PATCH', `/tasks/${taskId}/checklist-required`, { required }),
  undoAiTask: (taskId: string) =>
    request<{ actionId: string; status: string }>('POST', `/chat-analysis/tasks/${taskId}/undo`, {}),
  runChatAnalysis: () => request<{ analyzed: number }>('POST', '/chat-analysis/run', {}),
  /** Завести задачу по наблюдению: постановщиком станет тот, кто поручил в переписке. */
  confirmChatAction: (id: string, b: {
    projectId?: string; assigneeId?: string; title?: string; taskId?: string; startsAt?: string;
  } = {}) =>
    request<{
      actionId: string;
      /** Поручение стало задачей. */
      task?: { id: string; project_id: string; title: string };
      /** Решение записано в журнал. */
      decisionId?: string;
      /** Статус или блокер добавлен строкой в эту задачу. */
      taskId?: string;
      /** Встреча поставлена в календарь. */
      eventId?: string;
      /** Изменение применено к задаче: cancel | reassign | deadline. */
      change?: string;
    }>('POST', `/chat-analysis/actions/${id}/confirm`, b),
  /** Журнал решений: из переписки — по видимым чатам, со встреч — всем сотрудникам. */
  decisions: (q: { chatId?: string; projectId?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][]).toString();
    return request<import('../types').Decision[]>('GET', `/chat-analysis/decisions${qs ? `?${qs}` : ''}`);
  },
  revokeDecision: (id: string) =>
    request<{ decisionId: string; revoked: boolean }>('POST', `/chat-analysis/decisions/${id}/revoke`, {}),
  rejectChatAction: (id: string) =>
    request<{ actionId: string; status: string }>('POST', `/chat-analysis/actions/${id}/reject`, {}),
  setChatAnalysisFlag: (chatId: string, enabled: boolean) =>
    request<{ chatId: string; enabled: boolean }>('PATCH', `/chat-analysis/chats/${chatId}`, { enabled }),
  platformTenants: () => request<PlatformTenant[]>('GET', '/platform/tenants'),
  /** Консоль: тариф ИИ организации — как договорились с клиентом (ТЗ-33). */
  platformSetAiPlan: (tenantId: string, b: { plan: AiPlanCode; status: AiPlanStatus; webCredits?: number; trialDays?: number; hardLimit?: boolean }) =>
    request<AiPlanView>('POST', `/platform/tenants/${tenantId}/ai-plan`, b),
  /** Воронка онбординга: считается по фактам, поэтому запрос не из дешёвых — берём по требованию. */
  platformFunnel: () => request<import('../types').FunnelReport>('GET', '/platform/funnel'),
  /** Воронка демо «ИИ-созвон за 30 секунд» (ТЗ-24) за период, без вендора. */
  platformAiDemoFunnel: (days = 30) => request<{
    started: number; spoke: number; reviewed: number; accepted: number; completed: number; skipped: number;
    failed: number; by_text: number; median_ttfv_sec: number | null; converted: number;
  }>('GET', `/platform/ai-demo-funnel?days=${days}`),

  supportOverview: () => request<{
    project: { id: string; name: string } | null;
    tickets: { id: string; title: string; status: string; closed: boolean; createdAt: string; projectId: string; assigneeName: string | null }[];
  }>('GET', '/support'),
  supportCreate: (input: { title: string; description?: string }) =>
    request<{ id: string; projectId: string; title: string }>('POST', '/support', input),
  setSupportProject: (projectId: string, isSupport: boolean) =>
    request<{ isSupport: boolean }>('POST', `/support/project/${projectId}`, { isSupport }),
  /**
   * Доски по умолчанию внутри проекта: недостающие заводятся и встают в начало,
   * перед созданными вручную. Ничего не удаляется — свои колонки уезжают правее.
   */
  ensureDefaultColumns: (projectId: string) =>
    request<{ added: string[]; columns: { id: string; name: string }[] }>(
      'POST', `/projects/${projectId}/columns/default`),

  /**
   * Поиск по ВСЕМ чатам — как в мессенджерах: ищет буквы, а не смысл.
   *
   * Отличается от `chatAiSearch`: тот пересказывает найденное, а здесь нужно само
   * сообщение — человек помнит обрывок фразы и хочет увидеть её в разговоре.
   */
  /** `chatId` — искать только в этом чате, по всей его переписке (лупа в шапке). */
  searchChatMessages: (q: string, chatId?: string) => request<{
    items: {
      messageId: string; chatId: string; chatTitle: string; chatKind: string;
      authorName: string | null; body: string; createdAt: string; threadRootId: string | null;
    }[];
  }>('GET', `/chats/search?q=${encodeURIComponent(q)}${chatId ? `&chatId=${encodeURIComponent(chatId)}` : ''}`),
  /** Окно сообщений вокруг найденного: увидеть реплику в разговоре, а не в пустоте. */
  chatMessagesAround: (chatId: string, messageId: string) =>
    request<any[]>('GET', `/chats/${chatId}/around/${messageId}`),

  /** Отложенные сообщения: написать сейчас, отправить в назначенное время. */
  scheduleChatMessage: (chatId: string, body: {
    body: string; sendAt: string; repeat?: 'none' | 'daily';
    rootId?: string; alsoInChannel?: boolean; mentionIds?: string[];
  }) =>
    request<Scheduled>('POST', `/chats/${chatId}/scheduled`, body),
  listScheduled: (chatId: string) => request<{ items: Scheduled[] }>('GET', `/chats/${chatId}/scheduled`),
  cancelScheduled: (id: string) => request<{ cancelled: boolean }>('DELETE', `/chats/scheduled/${id}`),
  /** «Отправить сейчас»: передумал ждать. */
  sendScheduledNow: (id: string) => request<{ sent: boolean }>('POST', `/chats/scheduled/${id}/send`),
  editScheduled: (id: string, body: string) => request<{ body: string }>('PATCH', `/chats/scheduled/${id}`, { body }),
  rescheduleMessage: (id: string, sendAt: string) =>
    request<{ sendAt: string }>('PATCH', `/chats/scheduled/${id}`, { sendAt }),

  /** Правка своего сообщения: помечается как изменённое, чужие править нельзя. */
  /** #4931: поправить расшифровку своего голосового (запись остаётся). */
  /** #4933: автор убирает (или возвращает) карточку ссылки под своим сообщением — у всех. */
  setCardsHidden: (chatId: string, messageId: string, hidden: boolean) =>
    request<{ hidden: boolean }>('PATCH', `/chats/${chatId}/messages/${messageId}/cards`, { hidden }),
  editTranscript: (chatId: string, messageId: string, body: string) =>
    request<{ transcript: string; body: string }>('PATCH', `/chats/${chatId}/messages/${messageId}/transcript`, { body }),
  editMessage: (chatId: string, messageId: string, body: string) =>
    request<{ edited: boolean; body: string }>('PATCH', `/chats/${chatId}/messages/${messageId}`, { body }),
  deleteMessage: (chatId: string, messageId: string) =>
    request<{ deleted: boolean }>('DELETE', `/chats/${chatId}/messages/${messageId}`),
  /** Что за сущность стоит за чатом: проект, статус, сколько задач горит. */
  chatContext: (chatId: string) => request<{
    project_id: string | null; project_name: string | null; status: string | null;
    open_tasks: number; overdue: number; client_name: string | null;
  } | null>('GET', `/chats/${chatId}/context`),
  /** Откуда выросла задача: чат, автор и сама фраза. */
  taskSourceMessage: (taskId: string) => request<{
    message_id: string; chat_id: string; body: string; created_at: string;
    author_name: string | null; chat_kind: string; chat_title: string | null; project_name: string | null;
  } | null>('GET', `/chats/of-task/${taskId}`),

  /** Сохранить сообщение себе — переключатель. Раздел «Сохранённое» его и показывает. */
  saveChatMessage: (chatId: string, messageId: string) =>
    request<{ saved: boolean }>('POST', `/chats/${chatId}/messages/${messageId}/save`, {}),
  /** Напомнить об этом сообщении в назначенный момент. Момент считает клиент. */
  remindAboutMessage: (chatId: string, messageId: string, remindAt: string) =>
    request<{ remindAt: string }>('POST', `/chats/${chatId}/messages/${messageId}/remind`, { remindAt }),
  listSavedMessages: () => request<any[]>('GET', '/chats/saved'),
  listChatMentions: () => request<any[]>('GET', '/chats/mentions'),
  /**
   * «Входящие» — только личное: позвали по имени, написали в личку, ответили на ваше
   * сообщение, ответили в вашей ветке. Обычные сообщения общих чатов сюда не идут:
   * у них свой счётчик на самом чате.
   */
  chatInbox: () => request<{
    mentions: any[]; threads: any[]; dms: any[]; replies: any[];
    counts: { mentions: number; threads: number; dms: number; replies: number };
  }>('GET', '/chats/inbox'),

  /** «В текст» у голосового (#4719): расшифровка только по просьбе. */
  transcribeChatVoice: (chatId: string, messageId: string) =>
    request<{ status: string | null; transcript: string | null; body?: string }>('POST', `/chats/${chatId}/messages/${messageId}/transcribe`),
  /** Реакция на сообщение чата — переключатель: повторное нажатие снимает свою. */
  reactToChatMessage: (chatId: string, messageId: string, emoji: string) =>
    request<{ ok: true }>('POST', `/chats/${chatId}/messages/${messageId}/reactions`, { emoji }),
  /** #5166: перевод сообщений на язык читателя (нейросеть компании, с запоминанием). */
  translateMessages: (chatId: string, ids: string[], lang: string) =>
    request<{ translations: Record<string, { text: string; from: string }> }>('POST', `/chats/${chatId}/messages/translations`, { ids, lang }),
  /** Закрепить сообщение в шапке чата или снять закрепление. */
  pinChatMessage: (chatId: string, messageId: string, pinned: boolean) =>
    request<{ pinned: boolean }>('POST', `/chats/${chatId}/messages/${messageId}/pin`, { pinned }),
  chatPinned: (chatId: string) => request<any[]>('GET', `/chats/${chatId}/pinned`),

  /** Ветка обсуждения: корневое сообщение и ответы. Открытие помечает её прочитанной. */
  chatThread: (chatId: string, rootId: string) =>
    // #4832: открытая ветка прочитана — её всплывашки уходят
    request<any[]>('GET', `/chats/${chatId}/threads/${rootId}`).then((r) => (seen({ threadId: String(rootId) }), r)),
  /** Мои ветки: где я начал разговор или отвечал, с числом новых ответов. */
  myThreads: () => request<any[]>('GET', '/chats/threads'),

  /**
   * Файлы сообщением: несколько снимков — ОДНО сообщение, как в мессенджерах.
   *
   * Принимает и один файл, и пачку: отдельного метода на «один» не заводим, чтобы
   * два пути отправки не разошлись в мелочах.
   */
  sendChatFile: async (
    chatId: string, file: File | File[], body: string,
    thread?: { rootId?: string; alsoInChannel?: boolean },
    reply?: { toId?: string | null; excerpt?: string | null },
  ) => {
    const fd = new FormData();
    for (const f of Array.isArray(file) ? file : [file]) fd.append('files', f);
    if (thread?.rootId) fd.append('threadRootId', thread.rootId);
    if (thread?.alsoInChannel) fd.append('alsoInChannel', 'true');
    // Снимок тоже бывает ответом: «вот о чём я» — и цитата исходной реплики.
    if (reply?.toId) fd.append('replyToId', String(reply.toId));
    if (reply?.excerpt) fd.append('replyExcerpt', String(reply.excerpt).slice(0, 600));
    if (body) fd.append('body', body);
    const res = await fetch(apiUrl(`/api/chats/${chatId}/files`), {
      method: 'POST', headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}, body: fd,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Не удалось отправить файл');
    return env.data;
  },

  // созвоны (mediasoup)
  mediaHealth: () => request<{ available: boolean; workers: number; error: string | null }>('GET', '/media/health'),
  iceServers: () => request<{ iceServers: RTCIceServer[] }>('GET', '/media/ice'),
  /** canJoin — свой ли человек комнате: войти по кнопке можно только в свой созвон, в чужой — постучаться. */
  activeCalls: () => request<{
    id: string; projectId: string | null; canJoin: boolean; startedAt?: number;
    /** я уже был в этом созвоне — «вернуться», а не «присоединиться» */
    wasIn?: boolean;
    participants: { userId: string; displayName: string }[];
  }[]>('GET', '/media/rooms'),
  /**
   * Поднять комнату созвона.
   *
   * `chatId` — чат, из которого звонят: туда после разбора вернётся карточка с итогом.
   * `taskId` — то же самое для задачи: итог ляжет в её обсуждение.
   */
  startCall: (projectId?: string, withAi = false, chatId?: string, taskId?: string) =>
    request<{ id: string; projectId: string | null; aiEnabled: boolean }>('POST', '/media/rooms', { projectId, withAi, chatId, taskId }),

  // лента компании: сообщения и объявления
  // ── «Новости» (ТЗ-20) ──
  /** Лента: закреплённые и хайлайт дня (`top`) + по времени, «ещё» — курсором `before`. */
  feedList: (o: { filter?: NewsFilter; q?: string; before?: string } = {}) => {
    const qs = new URLSearchParams();
    if (o.filter && o.filter !== 'all') qs.set('filter', o.filter);
    if (o.q) qs.set('q', o.q);
    if (o.before) qs.set('before', o.before);
    const tail = qs.toString();
    return request<{ top: NewsPost[]; items: NewsPost[]; nextCursor: string | null; can: NewsCan }>('GET', `/feed${tail ? `?${tail}` : ''}`);
  },
  feedGet: (id: string) => request<NewsPost>('GET', `/feed/${id}`),
  feedUnread: () => request<{ items: unknown[]; count: number }>('GET', '/feed/unread'),
  /** Открыл раздел — всё до этого момента уже не «новое». */
  feedSeen: () => request<{ ok: boolean }>('POST', '/feed/seen'),
  /** Правая колонка: объявления, открытые опросы, дни рождения, новички. */
  feedSidebar: () => request<{
    announcements: { id: string; title: string | null; body: string; createdAt: string; needsAck: boolean }[];
    polls: { id: string; question: string; deadlineAt: string | null }[];
    birthdays: { userId: string; fullName: string; avatarUrl: string | null; date: string; inDays: number }[];
    newcomers: { userId: string; fullName: string; avatarUrl: string | null; positionName: string | null; joinedAt: string }[];
  }>('GET', '/feed/sidebar'),
  feedCreate: (b: {
    type?: 'manual' | 'announcement'; title?: string; body: string; visibility?: NewsVisibility;
    groupIds?: string[]; userIds?: string[]; projectId?: string; mentionIds?: string[];
    requiresAck?: boolean; activeUntil?: string; ctaLabel?: string; ctaUrl?: string; pin?: boolean;
  }) => request<NewsPost>('POST', '/feed', b),
  feedUpdate: (id: string, b: { title?: string; body?: string; ctaLabel?: string; ctaUrl?: string; requiresAck?: boolean; activeUntil?: string }) =>
    request<NewsPost>('PATCH', `/feed/${id}`, b),
  feedCheck: (text: string) => request<{ warning: string | null }>('POST', '/feed/check', { text }),
  feedKudos: (b: { toUserId: string; text: string; badge?: string; visibility?: 'all' | 'department'; groupIds?: string[] }) =>
    request<NewsPost>('POST', '/feed/kudos', b),
  feedPoll: (b: {
    question: string; options: string[]; deadlineAt?: string; anonymous?: boolean; multiple?: boolean;
    visibility?: NewsVisibility; groupIds?: string[]; userIds?: string[]; projectId?: string;
  }) => request<NewsPost>('POST', '/feed/polls', b),
  feedVote: (id: string, optionIds: string[]) => request<NewsPost>('POST', `/feed/${id}/vote`, { optionIds }),
  feedClosePoll: (id: string) => request<NewsPost>('POST', `/feed/${id}/close`),
  feedVoters: (id: string) => request<{ options: { optionId: string; names: string[] }[] }>('GET', `/feed/${id}/voters`),
  feedReact: (id: string, reaction: string) => request<NewsPost>('POST', `/feed/${id}/reactions`, { reaction }),
  feedAck: (id: string) => request<{ acked: boolean }>('POST', `/feed/${id}/ack`),
  feedReleaseTasks: (projectId: string) =>
    request<{ id: string; title: string; closedAt: string; assigneeName: string | null }[]>('GET', `/feed/releases/tasks?projectId=${encodeURIComponent(projectId)}`),
  feedRelease: (b: { projectId: string; title: string; body?: string; taskIds?: string[] }) => request<NewsPost>('POST', '/feed/releases', b),
  /** Очередь одобрения: черновики системы и кандидаты на вехи и релизы. */
  feedReview: () => request<{ drafts: NewsPost[]; candidates: NewsCandidate[] }>('GET', '/feed/review'),
  feedPublishDraft: (id: string, b: { title?: string; body?: string } = {}) => request<NewsPost>('POST', `/feed/${id}/publish`, b),
  feedSkipDraft: (id: string) => request<{ skipped: boolean }>('POST', `/feed/${id}/skip`),
  feedPublishCandidate: (id: string, b: { title?: string; body?: string } = {}) => request<NewsPost>('POST', `/feed/candidates/${id}/publish`, b),
  feedRejectCandidate: (id: string) => request<{ rejected: boolean }>('POST', `/feed/candidates/${id}/reject`),
  feedDetectCandidates: () => request<{ added: number }>('POST', '/feed/candidates/detect'),
  feedGenerateHighlight: () => request<{ status: string; postId?: string | null }>('POST', '/feed/highlights/generate'),
  feedGenerateLearnings: () => request<{ status: string; postId?: string | null }>('POST', '/feed/learnings/generate'),
  feedSettings: () => request<NewsSettings>('GET', '/feed/settings'),
  feedSaveSettings: (b: Partial<NewsSettings>) => request<NewsSettings>('PATCH', '/feed/settings', b),
  /** Вложение прикладывается к УЖЕ опубликованному посту: сорвётся загрузка — текст не пропадёт. */
  feedAttach: async (postId: string, file: File) => {
    const fd = new FormData(); fd.append('file', file);
    const res = await fetch(apiUrl(`/api/feed/${postId}/files`), {
      method: 'POST',
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      body: fd,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Не удалось приложить файл');
    return env.data;
  },

  // смарт-пинги ассистента
  assistantMode: () =>
    request<{ mode: AssistantMode; autoTasks: boolean; maintenance: boolean }>('GET', '/assistant/mode'),
  setAssistantMode: (mode: AssistantMode) =>
    request<{ mode: AssistantMode; autoTasks: boolean; maintenance: boolean }>('PUT', '/assistant/mode', { mode }),
  assistantPings: () => request<Ping[]>('GET', '/assistant/pings'),
  // уборка брошенного (Zero-Maintenance)
  maintenanceList: () => request<Proposal[]>('GET', '/assistant/maintenance'),
  applyMaintenance: (id: string) => request<any>('POST', `/assistant/maintenance/${id}/apply`),
  dismissMaintenance: (id: string) => request<any>('POST', `/assistant/maintenance/${id}/dismiss`),
  undoMaintenance: (id: string) => request<any>('POST', `/assistant/maintenance/${id}/undo`),
  setMaintenanceEnabled: (enabled: boolean) =>
    request<{ maintenance: boolean }>('PUT', '/assistant/maintenance-enabled', { enabled }),

  // модератор встреч
  assistantAgendas: () => request<Agenda[]>('GET', '/assistant/agendas'),
  assistantAgenda: (eventId: string) => request<Agenda & { facts: unknown }>('GET', `/assistant/agendas/${eventId}`),
  setMeetingAutoTasks: (enabled: boolean) =>
    request<{ autoTasks: boolean }>('PUT', '/assistant/meeting-tasks', { enabled }),
  assistantProposed: () => request<Ping[]>('GET', '/assistant/pings/proposed'),
  // ящик предложений секретаря (ТЗ-21)
  proposals: (o: { section?: string; history?: boolean } = {}) =>
    request<{ items: AssistantProposal[] }>('GET', `/assistant/proposals?${o.section ? `section=${o.section}&` : ''}${o.history ? 'history=1' : ''}`),
  proposalsSummary: () => request<ProposalSummary>('GET', '/assistant/proposals/summary'),
  proposal: (id: string) => request<AssistantProposal>('GET', `/assistant/proposals/${id}`),
  proposalsSeen: (ids: string[]) => request<{ ok: true }>('POST', '/assistant/proposals/seen', { ids }),
  proposalAct: (id: string, action: string, params?: Record<string, unknown>) =>
    request<{ done: true; text: string; link: string | null; proposal: AssistantProposal }>('POST', `/assistant/proposals/${id}/confirm`, { action, params }),
  proposalDismiss: (id: string, o: { mute?: boolean; reason?: string } = {}) =>
    request<{ dismissed: true; muted: boolean }>('POST', `/assistant/proposals/${id}/dismiss`, o),
  proposalSnooze: (id: string, preset: 'hour' | 'afternoon' | 'tomorrow') =>
    request<{ snoozedUntil: string }>('POST', `/assistant/proposals/${id}/snooze`, { preset }),
  proposalFeedback: (id: string, useful: boolean, reason?: string) =>
    request<{ ok: true }>('POST', `/assistant/proposals/${id}/feedback`, { useful, reason }),
  proactivePrefs: () => request<ProactivePrefs>('GET', '/assistant/proposals/prefs'),
  saveProactivePrefs: (b: Partial<Omit<ProactivePrefs, 'mutes'>>) => request<ProactivePrefs>('PATCH', '/assistant/proposals/prefs', b),
  proactiveUnmute: (skill: string, kind: string) =>
    request<ProactivePrefs>('DELETE', `/assistant/proposals/mutes/${skill}?kind=${encodeURIComponent(kind)}`),
  proactiveSettings: () => request<ProactiveSettings>('GET', '/assistant/proposals/settings'),
  saveProactiveSettings: (b: Partial<ProactiveSettings>) => request<ProactiveSettings>('PATCH', '/assistant/proposals/settings', b),
  proactiveQuality: (days = 30) => request<{ skills: ProactiveQuality[]; extra: ProactiveQualityExtra | null }>('GET', `/assistant/proposals/quality?days=${days}`),
  commitments: () => request<Commitment[]>('GET', '/assistant/commitments'),
  commitmentFulfilled: (id: string) => request<{ ok: true }>('POST', `/assistant/commitments/${id}/fulfilled`),
  commitmentFocus: (id: string) => request<{ text: string; link?: string | null }>('POST', `/assistant/commitments/${id}/focus`),
  commitmentDismiss: (id: string) => request<{ ok: true }>('POST', `/assistant/commitments/${id}/dismiss`),
  sendPing: (id: string) => request<any>('POST', `/assistant/pings/${id}/send`),
  dismissPing: (id: string) => request<any>('POST', `/assistant/pings/${id}/dismiss`),
  feedReaders: (id: string) =>
    request<{ read: { userId: string; fullName: string }[]; pending: { userId: string; fullName: string }[]; total: number }>('GET', `/feed/${id}/readers`),
  /**
   * Комментарии новости: последние десять. `before` — идентификатор самого верхнего
   * показанного, им поднимают предыдущие: обсуждение читают с конца, а не с начала.
   */
  feedComments: (id: string, before?: string) =>
    request<{ items: NewsComment[]; total: number; hasMore: boolean }>(
      'GET', `/feed/${id}/comments${before ? `?before=${before}` : ''}`),
  feedComment: (id: string, body: string, mentionIds?: string[]) =>
    request<{ items: NewsComment[]; total: number; hasMore: boolean }>('POST', `/feed/${id}/comments`, { body, mentionIds }),
  feedDeleteComment: (id: string) => request<{ deleted: boolean }>('DELETE', `/feed/comments/${id}`),
  feedPin: (id: string, pinned: boolean) => request<{ pinned: boolean }>('POST', `/feed/${id}/pin`, { pinned }),
  feedDelete: (id: string) => request<{ deleted: boolean }>('DELETE', `/feed/${id}`),

  // календарь: события людей и компании
  calendarRange: (from: string, to: string, withTasks = true) =>
    request<{
      events: any[]; external?: any[]; tasks: any[];
      /** #4787: просроченные открытые задачи — отдельным списком над расписанием */
      overdue?: any[];
      /** #4787: время на задачи и запланированный фокус */
      blocks?: CalBlock[];
      work: { workStart: string; workEnd: string; weekendDays: number[]; holidays: string[] };
    }>('GET', `/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tasks=${withTasks ? '1' : '0'}`),
  calendarBlockCreate: (b: { kind: 'task' | 'focus'; taskId?: string; taskIds?: string[]; title?: string; startsAt: string; endsAt: string }) =>
    request<{ block: CalBlock; conflicts: BlockConflict[] }>('POST', '/calendar/blocks', b),
  calendarBlockMove: (id: string, startsAt: string, endsAt: string) =>
    request<{ block: CalBlock; conflicts: BlockConflict[] }>('PATCH', `/calendar/blocks/${id}`, { startsAt, endsAt }),
  calendarBlockDelete: (id: string) => request<{ ok: true }>('DELETE', `/calendar/blocks/${id}`),
  /** #4787, п. 6–8: запись по ссылке — виды встреч, правила, ближайшие записи. */
  bookingTypes: () => request<BookingType[]>('GET', '/calendar/booking/types'),
  bookingTypeCreate: (t: BookingTypeInput) => request<BookingType>('POST', '/calendar/booking/types', t),
  bookingTypeUpdate: (id: string, t: BookingTypeInput) => request<BookingType>('PATCH', `/calendar/booking/types/${id}`, t),
  bookingTypeDelete: (id: string) => request<{ ok: true }>('DELETE', `/calendar/booking/types/${id}`),
  bookingRules: () => request<BookingRules>('GET', '/calendar/booking/rules'),
  bookingRulesSave: (r: Omit<BookingRules, 'saved'>) => request<BookingRules>('PUT', '/calendar/booking/rules', r),
  bookingUpcoming: () => request<{ id: string; typeTitle: string; guestName: string; guestEmail: string; startsAt: string; endsAt: string; eventId: string | null }[]>('GET', '/calendar/booking/upcoming'),
  calendarTaskBlocks: (taskId: string) => request<CalBlock[]>('GET', `/calendar/blocks/task/${taskId}`),
  calendarPlanTasks: () => request<PlanTask[]>('GET', '/calendar/plan-tasks'),
  /** #4787, п. 10–11: карточка встречи до и после созвона. */
  calendarEventCard: (id: string) => request<EventCard>('GET', `/calendar/events/${id}/card`),
  calendarEventGoal: (id: string, goal: string | null) => request<EventCard>('PATCH', `/calendar/events/${id}/goal`, { goal }),
  calendarEventLinkTask: (id: string, taskId: string) => request<EventCard>('POST', `/calendar/events/${id}/tasks`, { taskId }),
  calendarEventUnlinkTask: (id: string, taskId: string) => request<EventCard>('DELETE', `/calendar/events/${id}/tasks/${taskId}`),
  /** #4787, п. 14: «Помоги спланировать день» — предложение и «Применить план». */
  calendarPlanDay: (b: { date?: string; items: { taskId: string; minutes?: number }[] }) => request<DayPlan>('POST', '/calendar/plan-day', b),
  /** #4787, п. 15: общее время и опрос времени. */
  calendarCommonTime: (b: { participantIds: string[]; optionalIds?: string[]; minutes: number }) =>
    request<{ minutes: number; timeZone: string; options: { startsAt: string; endsAt: string; busyOptional: string[]; note: string }[] }>('POST', '/calendar/common-time', b),
  timePolls: () => request<TimePoll[]>('GET', '/calendar/booking/polls'),
  timePollCreate: (b: { title: string; minutes: number; options: string[]; participantIds?: string[] }) => request<TimePoll>('POST', '/calendar/booking/polls', b),
  timePollDecide: (id: string, optionId: string) => request<TimePoll>('POST', `/calendar/booking/polls/${id}/decide`, { optionId }),
  calendarApplyPlan: (plan: { taskId: string; startsAt: string; endsAt: string }[]) => request<{ created: CalBlock[] }>('POST', '/calendar/plan-day/apply', { plan }),
  calendarFindTime: (q: { taskId?: string; minutes?: number; before?: string; exceptBlockId?: string }) => {
    const p = new URLSearchParams();
    if (q.taskId) p.set('taskId', q.taskId);
    if (q.minutes) p.set('minutes', String(q.minutes));
    if (q.before) p.set('before', q.before);
    if (q.exceptBlockId) p.set('exceptBlockId', q.exceptBlockId);
    return request<FindTimeResult>('GET', `/calendar/find-time?${p.toString()}`);
  },
  /**
   * Синхронизация с внешним календарём — двумя обычными ссылками, без OAuth.
   * Наш календарь отдаём по секретному адресу, чужой читаем по «секретному адресу
   * в формате iCal» из настроек Google.
   */
  calendarLinks: () => request<CalendarLink[]>('GET', '/calendar/links'),
  calendarExportLink: (rotate = false) => request<CalendarLink>('POST', '/calendar/links/export', { rotate }),
  calendarAddImport: (url: string, title?: string) =>
    request<{ id: string; imported: number }>('POST', '/calendar/links/import', { url, title }),
  calendarSyncLink: (id: string) => request<{ synced: number }>('POST', `/calendar/links/${id}/sync`),
  calendarRemoveLink: (id: string) => request<{ removed: boolean }>('DELETE', `/calendar/links/${id}`),
  calendarPending: () => request<{ count: number }>('GET', '/calendar/pending'),
  /** Занятость людей: только интервалы, без названий чужих встреч. */
  calendarBusy: (from: string, to: string, userIds: string[], exceptEventId?: string) =>
    request<{ busy: Record<string, { startsAt: string; endsAt: string; kind: string }[]> }>(
      'GET', `/calendar/busy?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&userIds=${userIds.join(',')}`
        + (exceptEventId ? `&exceptEventId=${exceptEventId}` : '')),
  calendarCreate: (b: Record<string, unknown>) => request<any>('POST', '/calendar/events', b),
  /** scope (#4787, п. 17): встреча из серии — только эта, эта и последующие или вся серия. */
  calendarUpdate: (id: string, b: Record<string, unknown>, scope?: 'one' | 'following' | 'all') =>
    request<any>('PATCH', `/calendar/events/${id}${scope && scope !== 'one' ? `?scope=${scope}` : ''}`, b),
  calendarDelete: (id: string, scope?: 'one' | 'following' | 'all') =>
    request<any>('DELETE', `/calendar/events/${id}${scope && scope !== 'one' ? `?scope=${scope}` : ''}`),
  calendarRespond: (id: string, status: 'accepted' | 'declined') =>
    request<any>('POST', `/calendar/events/${id}/respond`, { status }),
  calendarWork: () => request<any>('GET', '/calendar/work'),
  /** Файл встречи: за авторизацией, поэтому тянем с токеном и отдаём как blob. */
  calendarIcs: async (id: string) => {
    const res = await fetch(apiUrl(`/api/calendar/events/${id}/ics`), {
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
    });
    if (!res.ok) throw new ApiError('INTERNAL', 'Не удалось получить файл встречи');
    return res.blob();
  },
  /** Надиктованная встреча → заполненный черновик события. `now` — местное время клиента. */
  nlParseEvent: (text: string, now: string) =>
    request<{
      title: string; description: string | null; startsAt: string | null; endsAt: string | null;
      allDay: boolean; location: string | null; participantIds: string[];
      /** Распознанная фраза — показываем человеку: он должен видеть, что услышала система. */
      source: string; warnings: string[];
    }>('POST', '/nl/parse-event', { text, now }),

  saveCalendarWork: (b: { workStart: string; workEnd: string; weekendDays: number[]; holidays: string[] }) =>
    request<any>('POST', '/calendar/work', b),

  // встреча по постоянной ссылке /meet/{publicId} (ТЗ-14)
  /** Открытая часть: видна любому со ссылкой, без входа. */
  meetingInfo: (publicId: string) => rawRequest<MeetingInfo>('GET', `/meet/m/${encodeURIComponent(publicId)}`, undefined, false),
  /** Своя часть: роль и приглашённые. */
  meetingMe: (publicId: string) => request<MeetingMe>('GET', `/meet/m/${encodeURIComponent(publicId)}/me`),
  /** Сотрудник входит: комната поднимается, пускать ли — решает сервер по правилам встречи. */
  meetingEnter: (publicId: string) => request<{ roomId: string; state: MeetingState }>('POST', `/meet/m/${encodeURIComponent(publicId)}/enter`),
  /** Гости встречи по email (ТЗ-14): у каждого своя ссылка, отзыв — поштучно. */
  meetingInvites: (eventId: string) => request<MeetingInvite[]>('GET', `/calendar/events/${eventId}/guests`),
  meetingInvite: (eventId: string, email: string, name?: string) =>
    request<MeetingInvite & { url: string }>('POST', `/calendar/events/${eventId}/guests`, { email, name: name || undefined }),
  meetingInviteResend: (eventId: string, inviteId: string) =>
    request<MeetingInvite>('POST', `/calendar/events/${eventId}/guests/${inviteId}/resend`),
  meetingInviteRevoke: (eventId: string, inviteId: string) =>
    request<{ id: string; kicked: number }>('DELETE', `/calendar/events/${eventId}/guests/${inviteId}`),
  /** Человек со стороны по общей ссылке встречи. */
  meetingGuestJoin: (publicId: string, name: string, identity: GuestIdentityInput = {}) =>
    rawRequest<{ token: string; roomId: string; name: string; userId: string; iceServers: RTCIceServer[]; chatId: string | null; startsAt: string | null; opensAt: string | null; sessionKey?: string | null }>(
      'POST', `/meet/m/${encodeURIComponent(publicId)}/guest`, { name, ...identity }, false),
  /** Повторный вход по гостевой сессии (ТЗ-28): имя и согласие уже есть. */
  guestRejoin: (session: string) =>
    rawRequest<{ token: string; roomId: string; name: string; userId: string; iceServers: RTCIceServer[]; chatId: string | null; startsAt: string | null; opensAt: string | null }>(
      'POST', '/meet/guest-session/rejoin', { session }, false),
  // гостевой портал (ТЗ-28) — без учётной записи
  guestBrand: (q: { publicId?: string; token?: string; session?: string }) =>
    rawRequest<GuestBrand>('GET', `/guest/brand?${new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][]).toString()}`, undefined, false),
  guestPostcall: (c: GuestCred) => rawRequest<GuestPostcall>('POST', '/guest/postcall', c, false),
  guestAcknowledge: (c: GuestCred, version: number) => rawRequest<{ acknowledged: true }>('POST', '/guest/postcall/acknowledge', { ...c, version }, false),
  guestFeedback: (c: GuestCred, kind: 'question' | 'correction' | 'comment', body: string) =>
    rawRequest<{ saved: true }>('POST', '/guest/postcall/feedback', { ...c, kind, body }, false),
  guestFile: (c: GuestCred, fileId: string) => rawRequest<{ url: string; expiresAt: string }>('POST', `/guest/postcall/files/${encodeURIComponent(fileId)}`, c, false),
  guestIcsUrl: (c: GuestCred) => apiUrl(`/api/guest/postcall/next.ics?${new URLSearchParams(Object.entries(c).filter(([, v]) => !!v) as [string, string][]).toString()}`),
  guestEvent: (c: GuestCred & { publicId?: string }, event: string) =>
    rawRequest<{ saved: true }>('POST', '/guest/event', { ...c, event }, false).catch(() => undefined),
  // клиентский протокол глазами хозяина
  guestSummary: (meetingId: string) => request<GuestSummaryHost>('GET', `/meetings/${meetingId}/guest-summary`),
  guestSummaryDraft: (meetingId: string, language?: string) => request<GuestSummaryHost>('POST', `/meetings/${meetingId}/guest-summary/draft`, language ? { language } : {}),
  guestSummarySave: (meetingId: string, d: { language: string; text: string; agreements: GuestAgreement[]; nextMeeting?: { title: string; at: string; url?: string | null } | null }) =>
    request<GuestSummaryHost>('PUT', `/meetings/${meetingId}/guest-summary`, d),
  /** show (#4787, п. 20): что показать гостю — не отмеченное не публикуется. */
  guestSummaryPublish: (meetingId: string, show?: { summary?: boolean; agreements?: boolean; files?: boolean; nextMeeting?: boolean }) =>
    request<GuestSummaryHost & { mailed: number }>('POST', `/meetings/${meetingId}/guest-summary/publish`, show ? { show } : {}),
  guestSummaryAddFile: (meetingId: string, fileId: string) => request<GuestSummaryHost>('POST', `/meetings/${meetingId}/guest-summary/files`, { fileId }),
  guestSummaryRemoveFile: (meetingId: string, fileId: string) => request<GuestSummaryHost>('DELETE', `/meetings/${meetingId}/guest-summary/files/${fileId}`),
  guestFeedbackHandled: (meetingId: string, id: string) => request<GuestSummaryHost>('POST', `/meetings/${meetingId}/guest-summary/feedback/${id}/handled`),
  guestBrandSettings: () => request<GuestBrandSettings>('GET', '/settings/guest-brand'),
  guestBrandSave: (p: Partial<Omit<GuestBrandSettings, 'tenantName' | 'preview'>>) => request<GuestBrandSettings>('PATCH', '/settings/guest-brand', p),
  guestBrandMetrics: () => request<{ days: number; opened: number; joined: number; published: number; viewed: number; acknowledged: number; feedback: number; cta: number; ackRate: number | null }>('GET', '/settings/guest-brand/metrics'),

  // отчёты из личного кабинета
  /** Сводка отчёта по задачам — те же цифры, что попадут в PDF. */
  reportSummary: (q: ReportQuery) => request<ReportSummary>('GET', `/reports/tasks/summary?${reportParams(q)}`),
  /** Сам PDF: файл, а не JSON, — поэтому мимо общего конверта. */
  reportPdf: async (q: ReportQuery): Promise<Blob> => {
    const res = await fetch(apiUrl(`/api/reports/tasks/pdf?${reportParams(q)}`), {
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new ApiError(body?.error?.code ?? 'INTERNAL', body?.error?.message ?? `Не удалось собрать PDF (${res.status})`);
    }
    return res.blob();
  },

  // гостевой доступ в созвон по ссылке
  /** startsAt — время встречи: гость до него видит отсчёт, автору перед ним напомнят. eventId — из события календаря. */
  createGuestLink: (b: {
    roomId?: string; projectId?: string; label?: string; ttlHours?: number; chatId?: string;
    startsAt?: string; eventId?: string;
  }) =>
    request<{ id: string; roomId: string; url: string; expiresAt: string; startsAt: string | null; label: string | null }>(
      'POST', '/meet/guest-links', b),
  listGuestLinks: () => request<any[]>('GET', '/meet/guest-links'),
  /** Войти в комнату ранее выданной ссылки — гость ждёт именно её. */
  openGuestLink: (id: string) =>
    request<{ roomId: string; projectId: string | null; label: string | null }>(
      'POST', `/meet/guest-links/${id}/open`),
  revokeGuestLink: (id: string) =>
    request<{ id: string; roomId: string; kicked: number }>('DELETE', `/meet/guest-links/${id}`),
  /** Гостевые вызовы идут БЕЗ токена: у гостя нет учётной записи и быть не может. */
  guestLinkInfo: (token: string) =>
    rawRequest<
      | {
        valid: true; orgName: string; label: string | null; roomActive: boolean; hostPresent: boolean;
        /** Время встречи и момент, с которого можно войти; null — открыто сразу. */
        startsAt: string | null; opensAt: string | null; hasChat: boolean;
        /** Персональное приглашение по email: как зовут гостя. */
        invitedAs?: string | null;
      }
      | { valid: false; reason: string }
    >('GET', `/meet/guest/${encodeURIComponent(token)}`, undefined, false),
  guestJoin: (token: string, name: string, identity: GuestIdentityInput = {}) =>
    rawRequest<{
      token: string; roomId: string; name: string; userId: string; iceServers: RTCIceServer[];
      chatId: string | null; startsAt: string | null; opensAt: string | null; sessionKey?: string | null;
    }>(
      'POST', `/meet/guest/${encodeURIComponent(token)}/join`, { name, ...identity }, false),

  // встречи: запись → стенограмма → сводка → черновики задач
  listMeetings: () => request<any[]>('GET', '/meetings'),
  meetingDetails: (id: string) => request<{ meeting: any; segments: any[]; summary: any; drafts: any[] }>('GET', `/meetings/${id}`),
  uploadMeeting: async (form: FormData) => {
    const res = await fetch(apiUrl('/api/meetings'), {
      method: 'POST',
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      body: form,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Не удалось загрузить запись');
    return env.data;
  },
  retryMeeting: (id: string) => request<any>('POST', `/meetings/${id}/retry`),
  /** #5338 п. 2: проект созвона — итоги и расшифровка попадут в Инфоцентр проекта. */
  setMeetingProject: (id: string, projectId: string | null) => request<{ projectId: string | null }>('POST', `/meetings/${id}/project`, { projectId }),
  /** Итоги и задачи заново по готовой стенограмме — без повторного распознавания (13.10). */
  reanalyzeMeeting: (id: string) => request<{ restarted: boolean; mode?: string }>('POST', `/meetings/${id}/reanalyze`),
  /** Дополнить сводку встречи (голосом или текстом): ИИ встраивает, ничего не удаляя. */
  addToMeetingSummary: (id: string, text: string) => request<{ summary: string }>('POST', `/meetings/${id}/summary/add`, { text }),
  applyMeetingDraft: (draftId: string, b: { title?: string; assigneeId?: string; projectId?: string; deadlineAt?: string; audio?: 'allow' | 'none' }) =>
    request<any>('POST', `/meetings/drafts/${draftId}/apply`, b),
  /** Правка черновика ДО создания задачи — она переживает перезагрузку страницы. */
  updateMeetingDraft: (draftId: string, b: {
    title?: string; description?: string | null; assigneeId?: string | null; projectId?: string | null;
    /** ISO или '' — убрать срок */
    deadlineAt?: string;
    /** теги (#4604): набор целиком */
    tagIds?: string[];
  }) => request<any>('POST', `/meetings/drafts/${draftId}`, b),
  rejectMeetingDraft: (draftId: string) => request<any>('POST', `/meetings/drafts/${draftId}/reject`),

  // итоги встречи после звонка (ТЗ-22)
  postcall: (meetingId: string) => request<PostcallView>('GET', `/meetings/${meetingId}/postcall`),
  postcallByRoom: (roomId: string) =>
    request<{ meetingId: string | null }>('GET', `/meetings/postcall/by-room/${encodeURIComponent(roomId)}`),
  postcallQuality: (days = 30) => request<PostcallQualityStats>('GET', `/meetings/postcall/quality?days=${days}`),
  postcallPending: () => request<PostcallPending[]>('GET', '/meetings/postcall/pending'),
  /** «Создать выбранные задачи»: упавшие остаются черновиками с причиной, созданные не дублируются. */
  postcallCreateBatch: (
    meetingId: string,
    items: { draftId: string; assigneeId?: string; projectId?: string; deadlineAt?: string; audio?: 'allow' | 'none' }[],
    confirmAll = false,
  ) =>
    request<{ created: { draftId: string; taskId: string; title: string }[]; failed: { draftId: string; error: string }[]; skipped: number }>(
      'POST', `/meetings/${meetingId}/postcall/tasks/create-batch`, { items, confirmAll }),
  // аудио-доказательство задачи (ТЗ-25)
  taskAudioProof: (taskId: string) => request<TaskAudioProof | null>('GET', `/tasks/${taskId}/audio-proof`),
  taskAudioProofAdjust: (taskId: string, d: { startDelta?: number; endDelta?: number }) =>
    request<TaskAudioProof>('PATCH', `/tasks/${taskId}/audio-proof`, d),
  taskAudioProofReprocess: (taskId: string) => request<TaskAudioProof>('POST', `/tasks/${taskId}/audio-proof/reprocess`),
  taskAudioProofRevoke: (taskId: string) => request<{ revoked: true }>('DELETE', `/tasks/${taskId}/audio-proof`),
  postcallNews: (meetingId: string) => request<{ candidateId: string | null; already: boolean }>('POST', `/meetings/${meetingId}/postcall/news`),
  postcallRecap: (meetingId: string) => request<{ sent: number }>('POST', `/meetings/${meetingId}/postcall/recap`),
  postcallSnooze: (meetingId: string) => request<{ snoozedUntil: string }>('POST', `/meetings/${meetingId}/postcall/snooze`),
  postcallComplete: (meetingId: string, followupSent = false) =>
    request<{ status: string }>('POST', `/meetings/${meetingId}/postcall/complete`, { followupSent }),

  /** Сквозные вкладки: мои задачи и порученные другим (по всем проектам). */
  // согласования: вопросы, на которые нужен ответ «да» или «нет»
  approvalsInbox: () => request<Approval[]>('GET', '/approvals'),
  approvalsSent: (all = false) => request<Approval[]>('GET', `/approvals/sent${all ? '?all=1' : ''}`),
  createApproval: (b: { approverId: string; subject: string; kind?: string; details?: string; taskId?: string }) =>
    request<Approval>('POST', '/approvals', b),
  decideApproval: (id: string, approve: boolean, note?: string) =>
    request<Approval>('POST', `/approvals/${id}/decide`, { approve, note }),
  cancelApproval: (id: string) => request<Approval>('POST', `/approvals/${id}/cancel`),

  /** План на день: дата ГГГГ-ММ-ДД или null, чтобы снять. Дату считаем по часам человека. */
  setFocusDate: (taskId: string, date: string | null) =>
    request<Task>('PATCH', `/tasks/${taskId}/focus-date`, { date }),
  /** Незакрытое, запланированное на прошедшие дни, — хвосты для разбора. */
  leftovers: (today: string) =>
    request<(Task & { project_name: string })[]>('GET', `/tasks/my/leftovers?today=${today}`),

  /** «Фокус дня» одним запросом (ТЗ-9): мои (с закрытыми — для полосы дня), порученные, на проверке, согласования. */
  /** «Фокус дня» (ТЗ-16): план на сегодня одним запросом — собирается при первом открытии. */
  // ── Клиенты (ТЗ-17) ──
  /** Загрузить файл в хранилище (без привязки) — потом его привязывают к клиенту. */
  uploadFile: (file: File, ownerKind = 'generic', ownerId?: string) =>
    upload<{ id: string; fileName: string; contentType: string; sizeBytes: number }>('/api/files', { file, ownerKind, ...(ownerId ? { ownerId } : {}) }),
  clients: (query: string) => request<{ items: ClientRow[]; total: number; page: number; pageSize: number;
    counters: { mine: number; no_owner: number; overdue: number; total: number }; can: ClientCan }>('GET', `/clients?${query}`),
  clientOptions: () => request<{ users: { id: string; name: string }[]; departments: { id: string; name: string }[]; segments: string[] }>('GET', '/clients/options'),
  clientDuplicates: (q: string) => request<ClientDuplicate[]>('GET', `/clients/duplicates?${q}`),
  createClient: (b: Record<string, unknown>) => request<{ id: string }>('POST', '/clients', b),
  clientCard: (id: string) => request<ClientCard>('GET', `/clients/${id}`),
  clientBrief: (id: string) => request<{ id: string; name: string; status: string; archived: boolean }>('GET', `/clients/${id}/brief`),
  updateClient: (id: string, b: Record<string, unknown>) => request<ClientCard>('PATCH', `/clients/${id}`, b),
  archiveClient: (id: string) => request<{ ok: true }>('DELETE', `/clients/${id}`),
  restoreClient: (id: string) => request<{ ok: true }>('POST', `/clients/${id}/restore`),
  deleteClient: (id: string) => request<{ ok: true }>('DELETE', `/clients/${id}/permanent`),
  clientPeople: (id: string) => request<ClientContacts>('GET', `/clients/${id}/contacts`),
  addClientContact: (id: string, b: Record<string, unknown>) => request<ClientContacts>('POST', `/clients/${id}/contacts`, b),
  updateClientContact: (cid: string, b: Record<string, unknown>) => request<ClientContacts>('PATCH', `/client-contacts/${cid}`, b),
  removeClientContact: (cid: string) => request<ClientContacts>('DELETE', `/client-contacts/${cid}`),
  revealClientContact: (cid: string, field: string, reason?: string) =>
    request<{ field: string; value: string | null; ttlSeconds: number }>('POST', `/client-contacts/${cid}/reveal`, { field, ...(reason ? { reason } : {}) }),
  setClientMember: (id: string, userId: string, role: string) => request<ClientCard>('POST', `/clients/${id}/members`, { userId, role }),
  removeClientMember: (id: string, userId: string) => request<ClientCard>('DELETE', `/clients/${id}/members/${userId}`),
  clientNotes: (id: string) => request<ClientNote[]>('GET', `/clients/${id}/notes`),
  addClientNote: (id: string, b: { body: string; pinned?: boolean; isPrivate?: boolean }) => request<ClientNote[]>('POST', `/clients/${id}/notes`, b),
  updateClientNote: (nid: string, b: { body?: string; pinned?: boolean; isPrivate?: boolean }) => request<ClientNote[]>('PATCH', `/client-notes/${nid}`, b),
  deleteClientNote: (nid: string) => request<ClientNote[]>('DELETE', `/client-notes/${nid}`),
  clientDeals: (id: string) => request<ClientDeal[]>('GET', `/clients/${id}/deals`),
  addClientDeal: (id: string, b: Record<string, unknown>) => request<ClientDeal[]>('POST', `/clients/${id}/deals`, b),
  updateClientDeal: (did: string, b: Record<string, unknown>) => request<ClientDeal[]>('PATCH', `/client-deals/${did}`, b),
  removeClientDeal: (did: string) => request<ClientDeal[]>('DELETE', `/client-deals/${did}`),
  clientProjects: (id: string) => request<ClientCard['projects']>('GET', `/clients/${id}/projects`),
  linkClientProject: (id: string, pid: string) => request<ClientCard['projects']>('POST', `/clients/${id}/projects/${pid}`),
  unlinkClientProject: (id: string, pid: string) => request<ClientCard['projects']>('DELETE', `/clients/${id}/projects/${pid}`),
  clientTasks: (id: string, filter: string) => request<ClientTask[]>('GET', `/clients/${id}/tasks?filter=${filter}`),
  clientMeetings: (id: string) => request<{ upcoming: ClientMeeting[]; past: ClientMeeting[] }>('GET', `/clients/${id}/meetings`),
  clientChats: (id: string) => request<{ id: string; title: string | null; kind: string; external: boolean; lastMessageAt: string | null }[]>('GET', `/clients/${id}/chats`),
  clientFiles: (id: string) => request<ClientFile[]>('GET', `/clients/${id}/files`),
  addClientFile: (id: string, fileId: string, category: string) => request<ClientFile[]>('POST', `/clients/${id}/files`, { fileId, category }),
  removeClientFile: (id: string, fid: string) => request<ClientFile[]>('DELETE', `/clients/${id}/files/${fid}`),
  clientActivity: (id: string, kind?: string) => request<ClientActivity[]>('GET', `/clients/${id}/activity${kind ? `?kind=${kind}` : ''}`),
  clientViews: () => request<{ id: string; name: string; filter: Record<string, string>; sort: Record<string, string> }[]>('GET', '/clients/views'),
  addClientView: (name: string, filter: Record<string, string>, sort: Record<string, string>) =>
    request<{ id: string; name: string; filter: Record<string, string>; sort: Record<string, string> }[]>('POST', '/clients/views', { name, filter, sort }),
  removeClientView: (id: string) => request<{ id: string; name: string; filter: Record<string, string>; sort: Record<string, string> }[]>('DELETE', `/clients/views/${id}`),
  clientsBulk: (ids: string[], action: string, value?: string | null) => request<{ updated: number }>('POST', '/clients/bulk', { ids, action, value: value ?? null }),
  clientMergePreview: (keepId: string, dropId: string) => request<{ keep: any; drop: any }>('POST', '/clients/merge-preview', { keepId, dropId }),
  clientMerge: (keepId: string, dropId: string, nameFrom: 'keep' | 'drop') => request<{ id: string }>('POST', '/clients/merge', { keepId, dropId, nameFrom }),
  clientImportPreview: (file: File) => upload<{ headers: string[]; mapping: Record<string, string | null>; total: number; sample: string[][]; fields: { key: string; title: string }[] }>(
    '/api/clients/import/preview', { file }),
  clientImport: (file: File, mapping: Record<string, string | null>, onDuplicate: 'skip' | 'create') =>
    upload<{ total: number; imported: number; skipped: number; review: number; errors: { row: number; reason: string; name?: string }[] }>(
      '/api/clients/import', { file, mapping: JSON.stringify(mapping), onDuplicate }),
  focusToday: () => request<FocusToday>('GET', '/focus/today'),
  focusBacklog: () => request<FocusCandidate[]>('GET', '/focus/today/backlog'),
  focusAccept: () => request<FocusToday>('POST', '/focus/today/accept'),
  focusRecalculate: () => request<FocusToday>('POST', '/focus/today/recalculate'),
  /** «Пересмотреть с ИИ»: сделанное уходит из тройки, свободные места — новыми задачами. */
  focusRefresh: () => request<FocusToday>('POST', '/focus/today/refresh'),
  focusAdd: (key: string, rank?: number, reason?: FocusChangeReason) =>
    request<FocusToday>('POST', '/focus/today/items', { key, ...(rank ? { rank } : {}), ...(reason ? { reason } : {}) }),
  focusRemove: (itemId: string, reason?: FocusChangeReason) =>
    request<FocusToday>('DELETE', `/focus/today/items/${itemId}`, reason ? { reason } : {}),
  /** #5049: «Поменять через ИИ» — на это место лучшая из ещё не предложенных сегодня */
  focusSwap: (itemId: string, reason?: FocusChangeReason) =>
    request<FocusToday>('POST', `/focus/today/items/${itemId}/swap`, reason ? { reason } : {}),
  /** #5115: «Добавить через ИИ» у свободного слота — лучшая из ещё не предложенных сегодня */
  focusFill: (rank: number) => request<FocusToday>('POST', `/focus/today/slots/${rank}/fill`, {}),
  focusPin: (itemId: string, pinned: boolean) => request<FocusToday>('PATCH', `/focus/today/items/${itemId}/pin`, { pinned }),
  focusReorder: (ids: string[]) => request<FocusToday>('POST', '/focus/today/items/reorder', { ids }),
  focusDismiss: (key: string) => request<FocusToday>('POST', '/focus/today/dismiss', { key }),
  focusFeedback: (value: 1 | -1) => request<{ ok: true }>('POST', '/focus/today/feedback', { value }),
  focusSessionCurrent: () => request<FocusSession | null>('GET', '/focus/sessions/current'),
  focusPreflight: (minutes = 50) =>
    request<{ meeting: { title: string; startsAt: string; minutesLeft: number } | null }>('GET', `/focus/sessions/preflight?minutes=${minutes}`),
  focusSummary: (id: string) => request<FocusSummary>('GET', `/focus/sessions/${id}/summary`),
  focusOutcomes: (id: string, results: { taskId: string; result: 'done' | 'later' | 'more' }[]) =>
    request<FocusSummary>('POST', `/focus/sessions/${id}/outcomes`, { results }),
  focusStart: (b: {
    taskId?: string | null; itemId?: string | null; minutes?: number;
    taskIds?: string[]; urgentMode?: 'all' | 'selected' | 'nobody'; urgentUserIds?: string[];
  }) =>
    request<FocusSession>('POST', '/focus/sessions', b),
  focusPause: (id: string) => request<FocusSession>('POST', `/focus/sessions/${id}/pause`),
  focusResume: (id: string) => request<FocusSession>('POST', `/focus/sessions/${id}/resume`),
  focusNotes: (id: string, notes: string) => request<{ ok: true }>('PUT', `/focus/sessions/${id}/notes`, { notes }),
  focusFinish: (id: string, outcome: 'completed' | 'cancelled', takeBreak = false) =>
    request<{ id: string; status: string; notes: string; taskId: string | null; minutes: number }>('POST', `/focus/sessions/${id}/finish`, { outcome, takeBreak }),
  knock: (userId: string, reason?: string) => request<{ ok: true; until: string }>('POST', `/users/${userId}/knock`, reason ? { reason } : {}),
  teamPulse: () => request<TeamPresence[]>('GET', '/team/pulse'),
  teamPulseOne: (userId: string) => request<TeamPresence | null>('GET', `/team/pulse/${userId}`),
  focusCloseSummary: () => request<FocusCloseSummary>('GET', '/focus/today/close'),
  focusClose: (tomorrow: string[], quiet: boolean) => request<FocusToday>('POST', '/focus/today/close', { tomorrow, quiet }),
  focusReopen: () => request<FocusToday>('POST', '/focus/today/reopen'),
  focusWorkday: () => request<{ closedUntil: string | null; quiet: boolean }>('GET', '/focus/workday'),
  focusSettingsView: () => request<{
    enabled: boolean; days: number; plans: number; people: number;
    acceptedAsIs: number | null; corrected: number | null; rank1Kept: number | null; wrongPriority: number;
    topCompletion: number | null; deepStart: number | null; deepCompletion: number | null; sessions: number;
    closeDay: number | null; huddleInFocus: number; thumbsUp: number; thumbsDown: number;
  }>('GET', '/focus/today/settings'),
  focusSettings: (enabled: boolean) => request<{ enabled: boolean }>('PATCH', '/focus/today/settings', { enabled }),
  // брифинг «Фокуса дня» (ТЗ-27)
  /** ТЗ-29: звонок поддержки ли в этой комнате — согласие перед показом, запись по разрешению. */
  supportRoom: (roomId: string) => request<{ support: boolean; conversationId?: string; requester?: boolean; recordingConsent?: boolean | null }>('GET', `/support/desk/concierge/room/${encodeURIComponent(roomId)}`),
  focusBrief: () => request<FocusBrief>('GET', '/focus/today/brief'),
  focusBriefGenerate: () => request<FocusBrief>('POST', '/focus/today/brief/generate'),
  focusBriefRefresh: () => request<FocusBrief>('POST', '/focus/today/brief/refresh'),
  focusBriefAudio: () => request<{ status: FocusBriefAudioStatus; durationSec: number | null; playbackUrl: string | null; expiresAt: string | null; canRetry?: boolean }>('GET', '/focus/today/brief/audio'),
  focusBriefAudioRegenerate: () => request<{ status: 'pending' }>('POST', '/focus/today/brief/audio/regenerate'),
  focusBriefFeedback: (value: 1 | -1, reason?: string) => request<{ saved: true }>('POST', '/focus/today/brief/feedback', { value, ...(reason ? { reason } : {}) }),
  focusBriefEvent: (event: FocusBriefEvent) => request<{ saved: true }>('POST', '/focus/today/brief/event', { event }),
  focusBriefSettings: () => request<FocusBriefSettings>('GET', '/focus/today/brief/settings'),
  focusBriefSaveSettings: (patch: Partial<Omit<FocusBriefSettings, 'effective' | 'boss' | 'voices'>>) => request<FocusBriefSettings>('PATCH', '/focus/today/brief/settings', patch),
  focusBriefMetrics: () => request<{
    days: number; briefs: number; viewRate: number | null; audioPlayRate: number | null; briefToAction: number | null;
    briefToDeep: number | null; polishedShare: number | null; thumbsUp: number; thumbsDown: number;
  }>('GET', '/focus/today/brief/metrics'),
  focusTakeToWork: (itemId: string) => request<FocusToday & { started?: { itemId: string; taskId: string; column: string | null } }>('POST', `/focus/today/items/${itemId}/start`),
  mobileFocus: () => request<{ mine: any[]; delegated: any[]; review: any[]; approvals: Approval[] }>('GET', '/mobile/focus'),
  myTasks: (scope: 'mine' | 'delegated' | 'review', closed = false) =>
    request<any[]>('GET', `/tasks/my?scope=${scope}${closed ? '&closed=1' : ''}`),

  /**
   * Реестр задач по всем проектам. Строку запроса собирает task-registry-view:
   * пустые фильтры отправлять нельзя — сервер отвечает на них 400.
   */
  taskRegistry: (query: string) =>
    request<{
      items: (Task & {
        project_name: string; column_name: string; assignee_name: string | null;
        manager_name: string | null; is_mine: boolean; overdue: boolean; unread: number;
        /** Теги строки: их рисуют плашками прямо в списке. */
        tags: { id: string; name: string; color: string }[];
      })[];
      total: number; page: number; pageSize: number; pages: number;
    }>('GET', `/tasks/registry?${query}`),
  /** Исполнители, встречающиеся в задачах, — для фильтра реестра. */
  taskRegistryAssignees: () =>
    request<{ id: string; full_name: string }[]>('GET', '/tasks/registry/assignees'),
  // архив проектов
  archiveProject: (id: string) => request<{ archived: boolean }>('POST', `/projects/${id}/archive`),
  unarchiveProject: (id: string) => request<{ archived: boolean }>('POST', `/projects/${id}/unarchive`),

  // сброс пароля: владелец выдаёт одноразовую ссылку, человек задаёт пароль сам
  createPasswordResetLink: (userId: string) =>
    request<{ token: string; expiresAt: string; email: string; fullName: string; alsoAffectsOrgs: string[] }>(
      'POST', '/auth/password/reset-link', { userId }),
  passwordResetInfo: (token: string) =>
    rawRequest<{ email: string; fullName: string }>('GET', `/auth/password/reset/${token}`, undefined, false),
  resetPassword: (b: { token: string; password: string }) =>
    rawRequest<{ reset: boolean; email: string }>('POST', '/auth/password/reset', b, false),

  // Этап 4 — прогноз срока, назначение с проверкой перегруза, velocity
  assignTask: (id: string, b: { assigneeId: string; confirmOverload?: boolean; estimateHours?: number | null; deadlineAt?: string | null }) =>
    request<any>('POST', `/tasks/${id}/assign`, b),
  /** confirmTimeLoss — второе подтверждение для задачи с учтённым временем (только владельцу). */
  deleteTask: (id: string, confirmTimeLoss = false) =>
    request<{ deleted: true }>('DELETE', `/tasks/${id}${confirmTimeLoss ? '?confirmTimeLoss=1' : ''}`),
  /** Оценка и срок без назначения: задаче можно поставить дату, ещё не выбрав исполнителя. */
  /**
   * Спросить помощника по конкретной задаче: он уже знает постановку, участников,
   * чек-лист, сроки, обсуждение и итог встречи, из которой задача выросла.
   */
  askTaskAssistant: (taskId: string, question: string) => request<{
    answer: string;
    checklist: string[];
    suggestion: { field: string; value: string; label: string } | null;
  }>('POST', `/tasks/${taskId}/assistant`, { question }),
  /** Принять предложенный ИИ чек-лист — решение человека. */
  applyAssistantChecklist: (taskId: string, items: string[]) =>
    request<{ added: number }>('POST', `/tasks/${taskId}/assistant/checklist`, { items }),

  /** Кто ещё в задаче: соисполнители (делают работу) и наблюдатели (следят). */
  taskParticipants: (id: string) => request<{
    user_id: string; role: string; full_name: string; avatar_file_id: string | null;
  }[]>('GET', `/tasks/${id}/participants`),
  addTaskParticipant: (id: string, userId: string, role: 'co_assignee' | 'watcher') =>
    request<any[]>('POST', `/tasks/${id}/participants`, { userId, role }),
  removeTaskParticipant: (id: string, userId: string, role: 'co_assignee' | 'watcher') =>
    request<any[]>('DELETE', `/tasks/${id}/participants`, { userId, role }),

  /** Постановщик принял работу — задача завершается по-настоящему. */
  approveTask: (id: string) => request<Task>('POST', `/tasks/${id}/approve`, {}),
  /**
   * «Сделал»: перенести срок на следующую среду 17:00.
   *
   * Постановщику уходит письмо и кнопка «Подтвердите»; до его ответа срок прежний.
   * Если жмёт сам постановщик — переносится сразу, подтверждать себе нечего.
   */
  askDeadlineShift: (id: string) => request<Task>('POST', `/tasks/${id}/deadline-shift`, {}),
  /** Решение постановщика по переносу срока. */
  decideDeadlineShift: (id: string, approve: boolean) =>
    request<Task>('POST', `/tasks/${id}/deadline-shift/decide`, { approve }),
  /** Вернуть в работу: причина обязательна и попадает в историю задачи. */
  returnTask: (id: string, reason: string) => request<Task>('POST', `/tasks/${id}/return`, { reason }),
  /** Включить или снять согласование по задаче. */
  setTaskApproval: (id: string, enabled: boolean) =>
    request<Task>('POST', `/tasks/${id}/approval-required`, { enabled }),
  /** Из какой встречи выросла задача (null — задача заведена руками). */
  meetingOfTask: (taskId: string) =>
    request<{ meeting_id: string; title: string | null; happened_at: string | null; source_sec: string | null } | null>(
      'GET', `/meetings/of-task/${taskId}`),

  /** Карточку открыли — изменения по ней перестают быть новыми. */
  markTaskRead: (id: string) => request<{ read: true }>('POST', `/tasks/${id}/read`, {}),
  /** #4691: всё новое по моим задачам — прочитано (или только в одном проекте). */
  markAllTasksRead: (projectId?: string) =>
    request<{ read: number }>('POST', `/tasks/read-all${projectId ? `?projectId=${projectId}` : ''}`, {}),

  /** Файл сообщением в чат задачи: скриншот показывают в разговоре, а не «см. вложение». */
  /** Файлы сообщением в обсуждение задачи: можно несколько сразу, как в переписке. */
  addCommentFile: async (
    taskId: string, file: File | File[], body: string, replyToId?: string, replyExcerpt?: string,
    threadRootId?: string | null, signal?: AbortSignal,
  ) => {
    // #4955: длинная подпись — первая часть с файлом, остальное следом сообщениями
    const [head, ...rest] = body ? splitMessage(body, TASK_COMMENT_MAX) : [''];
    // общий загрузчик: обновит истёкший токен и переведёт ответ nginx в понятную ошибку (#4664)
    const res = await upload<any>(`/api/tasks/${taskId}/comments/file`, {
      files: Array.isArray(file) ? file : [file],
      body: head || undefined, replyToId, replyExcerpt, threadRootId: threadRootId || undefined,
    }, signal);
    for (const part of rest) {
      await queued<any>('POST', `/tasks/${taskId}/comments`, { body: part, threadRootId: threadRootId || undefined },
        { label: 'Сообщение в задаче', preview: part });
    }
    return res;
  },

  /**
   * Оценка и срок.
   *
   * `deadlineAt: null` — УБРАТЬ срок, отсутствие поля — не трогать. Разница важная:
   * пустое поле в карточке должно стирать срок, а не оставлять прежний.
   */
  saveTaskPlan: (id: string, b: { estimateHours?: number | null; deadlineAt?: string | null }) =>
    request<{ saved: true }>('POST', `/tasks/${id}/plan`, b),
  /**
   * Повтор задачи. Расписание живёт при задаче-образце: «повторять еженедельно» —
   * свойство этой задачи, и искать его человек будет в её карточке.
   */
  taskRecurrence: (id: string) => request<TaskRecurrence | null>('GET', `/tasks/${id}/recurrence`),
  setTaskRecurrence: (id: string, b: {
    freq: 'daily' | 'weekly' | 'monthly' | 'days';
    weekdays?: number[];
    monthday?: number;
    intervalDays?: number;
    atTime: string;
    tz?: string;
    every?: number;
    dueDays?: number | null;
    dueTime?: string | null;
    endsAfter?: number | null;
    endsOn?: string | null;
  }) => request<TaskRecurrence>('PUT', `/tasks/${id}/recurrence`, b),
  clearTaskRecurrence: (id: string) => request<{ cleared: boolean }>('DELETE', `/tasks/${id}/recurrence`),
  /**
   * Импорт задач из файла (CSV/Excel) — переезд с чужой системы.
   *
   * Два шага и оба обязательны: предпросмотр (что в файле и куда поедут колонки) и
   * только потом запись. Файл между шагами лежит на сервере — второй раз его не гоняем.
   */
  /**
   * Trello — слой 2 переезда. Доступ по паре «ключ + токен»: OAuth-приложение для
   * переноса своих досок не нужно и только добавило бы ожидание администратора.
   */
  trelloConnect: (apiKey: string, token: string, label?: string) =>
    request<any>('POST', '/integrations/trello/connections', { apiKey, token, label }),
  trelloConnections: () => request<any[]>('GET', '/integrations/trello/connections'),
  trelloDisconnect: (cid: string) => request<any>('DELETE', `/integrations/trello/connections/${cid}`),
  trelloBoards: (cid: string) =>
    request<{ id: string; name: string; closed: boolean; url: string | null }[]>('GET', `/integrations/trello/connections/${cid}/boards`),
  trelloImport: (cid: string, boardIds: string[]) =>
    request<{ runId: string }>('POST', `/integrations/trello/connections/${cid}/import`, { boardIds }),
  trelloRun: (runId: string) => request<any>('GET', `/integrations/trello/runs/${runId}`),
  trelloUnmatched: (cid: string) =>
    request<{ total: number; items: { externalId: string; name: string }[] }>('GET', `/integrations/trello/connections/${cid}/unmatched-users`),
  trelloMapUser: (cid: string, externalUserId: string, localUserId: string) =>
    request<any>('POST', `/integrations/trello/connections/${cid}/user-map`, { externalUserId, localUserId }),
  /**
   * Notion — слой 3 переезда. Токен внутренней интеграции; доступ к каждой базе
   * человек открывает в самом Notion через «Connections» (об этом сказано в панели).
   */
  notionConnect: (token: string, label?: string) =>
    request<any>('POST', '/integrations/notion/connections', { token, label }),
  notionConnections: () => request<any[]>('GET', '/integrations/notion/connections'),
  notionDisconnect: (cid: string) => request<any>('DELETE', `/integrations/notion/connections/${cid}`),
  notionDatabases: (cid: string) =>
    request<{ items: { id: string; name: string; statusProperty: string | null }[]; hint: string | null }>(
      'GET', `/integrations/notion/connections/${cid}/databases`),
  notionImport: (cid: string, databaseIds: string[]) =>
    request<{ runId: string }>('POST', `/integrations/notion/connections/${cid}/import`, { databaseIds }),
  notionRun: (runId: string) => request<any>('GET', `/integrations/notion/runs/${runId}`),
  notionUnmatched: (cid: string) =>
    request<{ total: number; items: { externalId: string; name: string; email: string }[] }>(
      'GET', `/integrations/notion/connections/${cid}/unmatched-users`),
  notionMapUser: (cid: string, externalUserId: string, localUserId: string) =>
    request<any>('POST', `/integrations/notion/connections/${cid}/user-map`, { externalUserId, localUserId }),
  /**
   * Google-документы — слой 4 переезда (scan и status объявлены выше, рядом с базой
   * знаний). Без OAuth: читаем то, что открыто «по ссылке». Граница честная —
   * закрытый документ попадёт в список с причиной, а не молча пропадёт.
   */
  gdocsList: () => request<any[]>('GET', '/integrations/gdocs/list'),
  gdocsAddLinks: (text: string, projectId?: string) =>
    request<{ added: number; skipped: number }>('POST', '/integrations/gdocs/links', { text, projectId }),
  importFields: () => request<{ key: string; label: string; hint: string }[]>('GET', '/integrations/file/fields'),
  importPreview: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(apiUrl('/api/integrations/file/preview'), {
      method: 'POST',
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      body: fd,
    });
    const env = await res.json();
    if (!env.ok) throw new ApiError(env.error?.code ?? 'INTERNAL', env.error?.message ?? 'Файл не прочитался');
    return env.data as ImportPreview;
  },
  importRun: (b: { token: string; mapping: Record<string, number>; projectId?: string; newProjectName?: string }) =>
    request<ImportStats>('POST', '/integrations/file/run', b),
  getForecast: (id: string) => request<any>('GET', `/tasks/${id}/forecast`),
  getVelocity: (userId: string) => request<any>('GET', `/users/${userId}/velocity`),
  getLoad: (userId: string) => request<any>('GET', `/users/${userId}/load`),
};

/** Сведения о чате для сайдбара. */
export interface ChatInfo {
  chat: {
    id: string; kind: string; title: string | null; description: string | null;
    isPrivate: boolean; isExternal: boolean;
    projectId: string | null; projectName: string | null;
    /** Проект группы/канала — куда ставятся задачи из переписки. */
    linkedProjectId?: string | null; linkedProjectName?: string | null;
    clientId: string | null; clientName: string | null;
    createdAt: string; createdBy: string | null; createdByName: string | null;
  };
  members: ChatMember[];
  /** Внешние участники по ссылке — без учётки, только имена. */
  guests: { name: string; lastAt: string | null }[];
  /** Живые ссылки этого чата: срок — для обратного отсчёта, id — чтобы отозвать. */
  guestLinks: { id: string; label: string | null; expiresAt: string; startsAt: string | null; uses: number; author: string | null; mine: boolean }[];
  me: {
    role: string | null; canManage: boolean; notify: 'all' | 'mentions' | 'none';
    /** Удалить чат целиком — создатель или владелец компании. */
    canDelete: boolean;
    /** Убирать внешних участников и отзывать ссылки. */
    canManageGuests: boolean;
  };
  counts: { media: number; voice: number; docs: number; files: number; links: number; pinned: number };
}
export interface ChatMember {
  userId: string; fullName: string; avatarUrl: string | null;
  role: 'owner' | 'admin' | 'member' | 'external' | string;
  online: boolean; lastSeenAt: string | null; status: 'busy' | 'away' | null;
}
export interface MaterialItem {
  messageId: string; fileId?: string; name?: string; mime?: string; size?: number;
  url?: string; authorName: string | null; createdAt: string;
}

/** QEVO Bot: с чем открыт разговор. */
export interface AnthillContext { type: 'task' | 'project' | 'chat' | 'meeting'; id: string; title?: string }
/** `web` — страница из интернета: открывается в новой вкладке, а не внутри CRM. */
export interface AnthillSource { kind: 'task' | 'message' | 'meeting' | 'project' | 'chat' | 'web' | 'client'; id: string; title: string; url: string }
export interface AnthillSession { id: string; title: string; messages: number; updatedAt: string; context: { type: string; id: string } | null }
/** Поле карточки действия: состав задаёт инструмент на сервере. */
export interface AnthillField { key: string; label: string; type: 'text' | 'multiline' | 'date' | 'datetime' | string }
export interface AnthillAction {
  id: string;
  tool: string;
  status: string;
  output: Record<string, unknown> | null;
  /** Что можно поправить до «Создать»; пусто — карточка уже обработана. */
  fields: AnthillField[];
  values: Record<string, string>;
  /** Шаг прогона из нескольких действий (ТЗ-18): по нему собирается «Выполнить все шаги». */
  runId?: string | null;
  /** Выполнено само — так настроено для действий «для себя». */
  auto?: boolean;
  canUndo?: boolean;
}
/** Что агенту позволено в организации и сколько ему можно. */
export interface AnthillAdmin {
  enabled: boolean;
  /** #5061: владельцы организации — кто меняет права и лимиты */
  owners?: string[];
  allowedRoles: string[];
  webSearch: boolean;
  /** Ключ наружу не отдаётся — только признак, что он задан. */
  hasWebSearchKey: boolean;
  filesAllowed: boolean;
  actionsAllowed: boolean;
  integrations: boolean;
  limits: {
    requestsPerDay: number; deepPerDay: number;
    maxScheduled: number; maxSkills: number; contextMessages: number;
  };
  /** Автономность по группам действий (ТЗ-18): off · suggest · confirm · auto. */
  autonomy: Record<AnthillGroup, AnthillMode>;
}
/** Личная почта (ТЗ-18). */
export type MailCategory = 'critical' | 'action' | 'client' | 'invoice' | 'fyi' | 'newsletter';
export interface MailProvider { id: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; hint: string }
export interface MailAccount { id: string; provider: string; email: string; status: string; lastError: string | null; lastSyncAt: string | null }
export interface MailMessage {
  id: string; from: string | null; fromEmail: string | null; subject: string; sentAt: string | null;
  category: MailCategory; reason: string | null; client: string | null; isRead: boolean; preview: string; mailbox: string | null;
}
/** Личные настройки секретаря (ТЗ-18): сводки, каналы, справка перед встречей, важные люди. */
export interface SecretaryPrefs {
  morningAt: string | null; eveningAt: string | null; weekdaysOnly: boolean;
  channels: { push: boolean; telegram: boolean };
  meetingBriefMin: number | null; vipUserIds: string[];
}
/** «Пульс команды» (ТЗ-19). */
export type PulseActionType = 'TASK_NUDGE' | 'TASK_REASSIGN' | 'TASK_RESCHEDULE' | 'TASK_CREATE_MEETING' | 'REVIEW_REMINDER' | 'TASK_FOCUS' | 'PUBLISH_NEWS';
export type PulseZone = 'healthy' | 'attention' | 'risk' | 'critical';
export interface PulseForecast {
  date: string | null; perWeek: number; confidence: number; reliable: boolean; delayDays: number | null;
  neededPerWeek: number | null; factors: string[]; version: string;
  /** #1577: вероятность не успеть к плану, %; стоит — ни одной закрытой задачи за 4 недели */
  missChance?: number | null; stalled?: boolean;
}
export interface PulseSummary {
  generatedAt: string;
  health: { score: number; zone: PulseZone; components: Record<'delivery' | 'deadlines' | 'flow' | 'capacity' | 'velocity', number>; version: string };
  verdict: {
    headline: string; lines: string[]; sources: { projects: number; tasks: number; stuck: number; people: number; last7: number; prev7: number };
    /** #1573: задачи главного узкого места — по клику на «застряли N задач» */
    stuck?: { title: string; count: number; items: PulseSummary['bottlenecks'] } | null;
  };
  decisions: { kind: string; id: string; title: string; who: string | null; since: string; dueAt: string | null; taskId: string | null; projectId: string | null; clientId: string | null; urgent: boolean; score: number }[];
  bottlenecks: { taskId: string; title: string; projectId: string; projectName: string; assignee: string | null; type: string; typeTitle: string; why: string; actions: PulseActionType[]; severity: number; priority: string }[];
  workload: { id: string; name: string; pct: number; band: 'available' | 'normal' | 'high' | 'overloaded'; norm: number; risk: string; available: boolean; points: number; active: number; urgent: number; overdue: number; dueSoon: number; reviews: number; meetingHours: number; submitted?: number; returned?: number }[];
  velocity: { last7: number; prev7: number; delta: number | null; label: string };
  victories: string[];
  projects: { id: string; name: string; targetDate: string | null; open: number; progress: number; overdue: number; stuck: number; risk: { score: number; level: 'high' | 'medium' | 'low' }; forecast: PulseForecast; catchUp: string[] }[];
  allProjects: { id: string; name: string; targetDate: string | null; open: number; forecast: PulseForecast; catchUp: string[] }[];
  can: { act: boolean; rebalance: boolean; publish: boolean; editNorms: boolean };
}
export interface PulseRebalance {
  id: string | null; moves: { taskId: string; title: string; toId: string; toName: string; reason: string }[];
  before: number; after: number; loads: { id: string; name: string; before: number; after: number }[]; fromName?: string; note?: string;
  /** #1575: все задачи, которые можно передать, — у каждой совет ИИ (toId) или null */
  items?: { taskId: string; title: string; cost: number; toId: string | null; reason: string | null; allowedIds: string[] | null }[];
  people?: { id: string; name: string; points: number; norm: number; available: boolean }[];
  fromPoints?: number; fromNorm?: number;
}
/** Напоминание бота (ТЗ-18): разовое или с повтором. */
export type AnthillGroup = 'self' | 'tasks' | 'messages' | 'calendar' | 'documents' | 'mail';
export type AnthillMode = 'off' | 'suggest' | 'confirm' | 'auto';
export interface AnthillUsage {
  /** Качество действий по инструментам (ТЗ-18, §22). */
  quality: { tool: string; total: number; done: number; rejected: number; failed: number; undone: number; auto: number; edited: number; thinkSec: number | null }[];
  complaints: { reason: string; count: number }[];
  days: { day: string; requests: number; tokens: number; cost: number }[];
  errors: { kind: string; id: string; title: string; text: string; at: string; who: string | null }[];
}

/** Заготовленный ответ на частый вопрос. */
export interface AnthillResponse {
  id: string; trigger: string; answer: string;
  matchKind: string; scope: string; auto: boolean; enabled: boolean; hits: number;
}

/** Навык: порядок работы, который агент берёт сам или по выбору человека. */
export interface AnthillSkill {
  id: string; name: string; description: string; whenToUse: string;
  steps: string[]; inputs: string[]; output: string;
  visibility: string; uses: number; version: number;
  /** Мой навык — его можно править и удалять. */
  mine: boolean;
  /** Общий для компании. */
  shared: boolean;
}

/** Строка журнала действий агента. */
export interface AnthillActionRow {
  id: string; tool: string; status: string;
  input: Record<string, unknown>; output: Record<string, unknown> | null;
  error: string | null; createdAt: string;
  /** #5061: «Создать задачу» — что именно создастся */
  preview?: { title: string | null; assigneeName: string | null; deadline: string | null; projectName: string | null };
}

/** Что агент помнит о человеке: предпочтение (как работать) или рабочая тема. */
export interface AnthillMemory {
  id: string; type: 'preference' | 'topic' | string; title: string; content: string;
  /** auto — подметил сам, manual — попросили запомнить. */
  source: string; updatedAt: string;
}
export interface AnthillSchedule {
  id: string; title: string; instruction: string;
  schedule: { kind: string; time: string; weekday?: number; day?: number };
  /** Расписание по-русски: «каждый понедельник в 9:00». */
  label: string;
  status: 'active' | 'paused' | 'done' | string;
  nextRunAt: string | null; lastRunAt: string | null;
  /** #4893: «сегодня в 18:00 МСК» — в поясе расписания, а не браузера */
  nextRunLabel?: string | null;
  lastResult: string | null; lastError: string | null;
  runs: number; sessionId: string | null;
}
/** #5127: след ответа — «Как бот думал»: промпты и их версии, план, инструменты, время. */
export interface BotTrace {
  startedAt: string; ms: number; path: 'rules' | 'model'; fast: string | null; skill: string | null;
  prompts: { key: string; version: number | null }[];
  plan: { calls: { tool: string; params: Record<string, unknown> }[]; actions: { tool: string; params: Record<string, unknown> }[]; skill: string | null; byRules: boolean } | null;
  tools: { tool: string; params: Record<string, unknown>; ms: number; chars: number; sources: number; error?: boolean }[];
  answer?: { feature: string; ms: number; chars: number };
}
export interface AnthillMessage {
  id: string; role: 'user' | 'assistant'; content: string; citations: AnthillSource[]; createdAt: string;
  action: AnthillAction | null;
  buttons?: AnthillButton[];
  trace?: BotTrace | null;
}
/** #4893, п. 4: кнопка следующего шага — просьба боту, заготовка, регулярное, файл, переход. */
export type AnthillButton =
  | { kind: 'prompt'; label: string; prompt: string }
  | { kind: 'fill'; label: string; text: string }
  | { kind: 'schedule'; label: string; title: string; instruction: string; phrase: string }
  | { kind: 'download'; label: string; format: 'xlsx' }
  | { kind: 'link'; label: string; href: string }
  /** #5271 п. 2: «Ок» под «Задача поставлена от вас» */
  | { kind: 'task_ok'; label: string; taskId: string }
  | { kind: 'connect_mail'; label: string; resume: string }
  /** #5118 п. 1: переход только по нажатию; side — открыть страницу, оставив бота окном рядом */
  | { kind: 'nav'; label: string; href: string; side?: boolean }
  /** #5118 п. 2: действие в приложении; task_draft — только с этого устройства (черновики живут в браузере) */
  | { kind: 'ui'; label: string; action: 'support' | 'call' | 'switch_org' | 'dm' | 'task_draft'; arg?: string }
  /** #5118 п. 3: действие прямо в ответе — к строке `group`; после выполнения «Принято · отменить» 10 секунд */
  | { kind: 'act'; label: string; group: string; do: AnthillActDo };

export type AnthillActDo =
  | { type: 'decide'; key: string; action: 'accept' | 'return' | 'ask' }
  | { type: 'proposal'; id: string; action: string }
  | { type: 'open'; href: string }
  | { type: 'fill'; text: string }
  /** #5176: кнопка фонового помощника — index в buttons его сообщения */
  | { type: 'loop'; id: string; index: number }
  /** #5176: «Полезно» / «Больше не предлагать» / «Почему мне?» */
  | { type: 'loop_feedback'; id: string; value: 'useful' | 'mute' | 'why' };

/** #5176: настройки фонового помощника в профиле. */
export interface LoopsPrefs { enabled: boolean; dailyLimit: number; digestEnabled: boolean; digestTime: string | null; muted: { loop: string | null; topic: string; at: string }[]; active: boolean }
export type LoopsPressResult =
  | { kind: 'closed'; text: string }
  | { kind: 'open'; href: string }
  | { kind: 'ui'; action: 'support' }
  | { kind: 'decide'; key: string; action: 'accept' | 'return' }
  | { kind: 'bot'; sessionId: string; messageId: string; status: 'done' | 'pending' | 'suggest' | 'failed'; text: string };

export interface ReportQuery { from: string; to: string; projectId?: string; userId?: string }
export interface ReportKpi {
  key: string; label: string; value: number | null; prev: number | null;
  unit: 'num' | 'pct' | 'days' | 'hours'; goodWhenUp: boolean | null; hint: string;
}
export interface ReportSummary {
  periodLabel: string; prevLabel: string; scopeLabel: string; ongoing: boolean; empty: boolean;
  kpis: ReportKpi[]; insights: string[];
  counts: { completed: number; overdue: number; soon: number; review: number };
}
function reportParams(q: ReportQuery): string {
  const p = new URLSearchParams({ from: q.from, to: q.to });
  if (q.projectId) p.set('projectId', q.projectId);
  if (q.userId) p.set('userId', q.userId);
  return p.toString();
}

/** Состояние встречи — считается сервером от его часов (ТЗ-14). */
export type MeetingState = 'scheduled' | 'early' | 'open' | 'live' | 'ended' | 'cancelled' | 'unavailable';
export type MeetingInfo =
  | {
    valid: true; state: MeetingState; title: string; orgName: string; organizer: string | null;
    startsAt: string | null; endsAt: string | null; opensAt: string | null; earlyJoinMin: number;
    accessPolicy: 'trusted' | 'waiting_room' | 'host_required'; guestsAllowed: boolean;
    hostPresent: boolean; people: number; serverNow: string;
  }
  | { valid: false; reason: string };
export type MeetingMe =
  | { member: false }
  | {
    member: true; role: 'organizer' | 'co_organizer' | 'participant' | 'employee'; roomId: string; eventId: string | null;
    people: { userId: string; name: string; status: string; role: 'organizer' | 'co_organizer' | 'participant' }[];
  };

export interface MeetingInvite {
  id: string; email: string; name: string | null; invitedAt: string;
  active: boolean; revokedAt: string | null; opened: boolean; lastUsedAt: string | null;
}

// ── «Новости» (ТЗ-20) ──
export type NewsType = 'manual' | 'announcement' | 'kudos' | 'poll' | 'highlight' | 'learnings' | 'milestone' | 'release' | 'victory';
export type NewsFilter = 'all' | 'highlights' | 'kudos' | 'releases' | 'polls' | 'announcements';
export type NewsVisibility = 'all' | 'department' | 'project' | 'custom';
export interface NewsFile { fileId: string; name: string; mime: string; size: number }
export interface NewsCan { post: boolean; announce: boolean; poll: boolean; pin: boolean; approve: boolean; manage: boolean; kudos: boolean }
export interface NewsPost {
  id: string;
  type: NewsType;
  status: string;
  title: string | null;
  body: string;
  authorId: string | null;
  authorName: string | null;
  authorAvatar: string | null;
  byAgent: boolean;
  visibility: NewsVisibility;
  projectId: string | null;
  projectName: string | null;
  groups: string[];
  isPinned: boolean;
  isNew: boolean;
  publishedAt: string;
  createdAt: string;
  editedAt: string | null;
  activeUntil: string | null;
  requiresAck: boolean;
  acked: boolean;
  acks: number;
  cta: { label: string; url: string } | null;
  comments: number;
  reactions: { emoji: string; count: number; mine: boolean }[];
  files: NewsFile[];
  kudos: { toUserId: string | null; toName: string; toAvatar: string | null; badge: { key: string; label: string } | null } | null;
  contributors: { userId: string; name: string }[];
  sources: { label: string; path: string }[];
  /** Цифры хайлайта дня для плиток карточки (#1526). */
  highlight?: {
    subtitle: string; date: string; tasks: number; projects: number; meetings: number; minutes: number;
    decisions: number; blockers: number; kudos: number;
    main: { title: string; path: string; project?: string | null; release: boolean } | null;
    hero: { userId: string; name: string; why: string } | null;
    trendPct: number | null;
  } | null;
  poll: {
    question: string; deadlineAt: string | null; anonymous: boolean; multiple: boolean; closed: boolean;
    voters: number; totalVotes: number; voted: boolean; result: string | null;
    options: { id: string; label: string; votes: number; mine: boolean }[];
  } | null;
  can: { edit: boolean; delete: boolean; pin: boolean; close: boolean; readers: boolean; voters: boolean };
}
export interface NewsComment { id: string; authorId: string; fullName: string | null; avatarUrl: string | null; body: string; createdAt: string; canDelete: boolean }
export interface NewsCandidate {
  id: string; type: 'milestone' | 'release'; title: string; body: string; projectId: string | null; projectName: string | null;
  visibility: string; createdAt: string; contributors: { userId: string; name: string }[];
}
export interface NewsSettings {
  highlightsEnabled: boolean; highlightsAuto: boolean; highlightHour: number; heroEnabled: boolean;
  learningsEnabled: boolean; learningsDow: number; learningsHour: number;
}

/** Предложение секретаря (ТЗ-21): что увидел, почему, что предлагаю, что изменится. */
export interface AssistantProposal {
  id: string;
  skill: 'commitment' | 'workload' | 'reply' | 'followup' | 'brief' | 'decision' | 'postcall' | 'autotask';
  kind: string;
  section: 'attention' | 'commitments' | 'replies' | 'meetings' | 'morning';
  title: string; summary: string | null; why: string | null; recommend: string | null; effect: string | null;
  priority: number; priorityLabel: string; confidence: number;
  status: 'new' | 'seen' | 'snoozed' | 'executing' | 'executed' | 'dismissed' | 'expired' | 'failed';
  source: { type: string | null; id: string | null; at: string | null; label: string | null; link: string | null };
  /** link — кнопка просто открывает адрес (#4615 «Править»), без запроса к серверу. */
  actions: { key: string; label: string; risk?: string; primary?: boolean; link?: string }[];
  payload: Record<string, unknown>;
  snoozeUntil: string | null; createdAt: string; resolvedAt: string | null; resolvedAction: string | null;
  result: string | null; error?: string | null;
}
export interface ProposalSummary {
  total: number; urgent: number; bySection: Record<string, number>; line: string;
  elsewhere: { pings: number; chatActions: number; meetingDrafts: number; news: number };
}
export interface ProactivePrefs {
  level: 'normal' | 'quiet' | 'off'; dailyLimit: number; smartReply: boolean; morningAudio: boolean;
  /** #1525: время утреннего аудио-кофе HH:MM; null — выключен; при сохранении '' — выключить */
  briefAt?: string | null;
  /** поле времени брифа показывать (владелец и руководители) */
  briefAvailable?: boolean;
  mutes: { skill: string; kind: string }[];
}
export interface ProactiveSettings {
  enabled: boolean; commitments: boolean; workloadGuard: boolean; smartReply: boolean; clientFollowup: boolean;
  morningAudio: boolean; secondBrain: boolean; externalSend: boolean; telegramDelivery: boolean;
  commitmentCheckHours: number; commitmentEscalateHours: number;
  /** порог уверенности обещаний 0.5–0.99 (этап 9) */
  commitmentMinConfidence: number;
  /** дневные лимиты вызовов ИИ по навыкам на компанию (этап 10) */
  aiDailyLimits: Record<string, number>;
}
export interface ProactiveQualityExtra {
  replies: { total: number; acceptedPct: number | null; editedPct: number | null; dismissedPct: number | null };
  commitments: { total: number; fulfilledPct: number | null; untrackedPct: number | null; remindedPct: number | null };
}
export interface ProactiveQuality {
  skill: string; total: number; executed: number; dismissed: number; expired: number; acceptRate: number; falsePositiveRate: number | null;
}
export interface Commitment {
  id: string; action: string; quote: string; status: string; mine: boolean; speaker: string; assigner: string | null;
  deadlineAt: string | null; deadlineText: string | null; sourceAt: string;
  source: { type: string; label: string; link: string | null }; taskId: string | null; confidence: number;
}

/** Находка «второй памяти»: что, откуда, когда, кто — и куда вести (секунда записи, сообщение). */
export interface MemoryHit {
  sourceType: string; typeLabel: string; sourceId: string; title: string | null; snippet: string;
  link: string | null; sec: number | null; at: string | null; author: string | null;
  projectId: string | null; projectName: string | null; private: boolean; score: number;
}

/** Изменения по задачам (ТЗ-32). */
export type ChangeKindKey = 'entered_testing' | 'returned_to_work' | 'moved_to_done' | 'reopened' | 'blocked' | 'unblocked';
export interface ChangeSummary {
  by: 'actor' | 'assignee';
  kinds: { key: ChangeKindKey; label: string }[];
  totals: Record<ChangeKindKey, number>;
  unique: Record<ChangeKindKey, number>;
  returnRate: number | null;
  transitions: number;
  users: { userId: string | null; name: string; counts: Record<ChangeKindKey, number>; total: number }[];
  /** Смена исполнителя, срока, приоритета, проекта. */
  fields: Record<'assignee' | 'deadline' | 'priority' | 'project', number>;
  fieldKinds: { key: 'assignee' | 'deadline' | 'priority' | 'project'; label: string }[];
  /** Сводка словами — те же цифры. */
  digest: string | null;
  journalSince: string | null;
}
export interface ChangeEvent {
  id: string; taskId: string; title: string; projectId: string | null; projectName: string | null;
  from: string; to: string; fromLabel: string; toLabel: string;
  actorName: string | null; actorType: string; assigneeName: string | null;
  source: string; sourceLabel: string; changedAt: string;
}

/** #4787: блок своего расписания — время на задачу или запланированный фокус. */
export interface CalBlock {
  id: string;
  kind: 'task' | 'focus';
  taskId: string | null;
  taskIds: string[];
  title: string;
  projectId: string | null;
  projectName: string | null;
  deadlineAt: string | null;
  taskDone: boolean;
  startsAt: string;
  endsAt: string;
}
export interface BlockConflict { title: string; startsAt: string; endsAt: string }
export interface PlanTask {
  id: string; title: string; projectId: string; projectName: string; deadlineAt: string | null;
  priority: string | null; estimateMin: number | null; plannedMin: number;
}
export interface FindTimeResult {
  minutes: number; deadlineAt: string | null; timeZone: string;
  options: { startsAt: string; endsAt: string; note: string }[];
  message: string | null;
}

/** #4787: вид встречи для записи по ссылке. weekly — свои дни и часы: {"2":[["11:00","16:00"]]}. */
export type WeeklyHours = Record<string, [string, string][]>;
export interface BookingTypeInput {
  /** #4787, п. 16: к себе, к любому из команды, ко всем сразу, группа */
  mode?: 'personal' | 'round_robin' | 'collective' | 'group'; memberIds?: string[]; rrRule?: 'nearest' | 'even' | 'turn'; seats?: number | null;
  /** #4892, п. 11: кто может записаться, лимит в день, привязка к задаче или клиенту */
  audience?: 'all' | 'staff'; maxPerDay?: number | null; taskId?: string | null; clientId?: string | null;
  title: string; description?: string | null; durationMin: number; weekly?: WeeklyHours | null;
  locationKind?: 'call' | 'place' | 'phone'; location?: string | null; bufferBefore?: number; bufferAfter?: number;
  questions?: { text: string; required?: boolean }[]; reminders?: number[];
}
export interface BookingType extends Required<Omit<BookingTypeInput, 'description' | 'weekly' | 'location' | 'seats' | 'maxPerDay' | 'taskId' | 'clientId'>> {
  seats: number | null; maxPerDay: number | null; taskId: string | null; clientId: string | null;
  id: string; slug: string; url: string; description: string | null; weekly: WeeklyHours | null; location: string | null;
}
export interface BookingRules {
  weekly: WeeklyHours; blockedDates: string[]; vacations: { from: string; to: string }[];
  maxPerDay: number | null; minNoticeMin: number; horizonDays: number; timezone: string | null; saved?: boolean;
}

export interface EventCard {
  goal: string | null;
  tasks: { id: string; title: string; projectId: string; assignee: string | null; deadlineAt: string | null; done: boolean; source: 'linked' | 'meeting' }[];
  after: {
    meetingId: string; status: string; summary: string | null; decisions: string[];
    assignments: { title: string; assignee: string | null; deadlineAt: string | null; status: string; taskId: string | null; projectId: string | null }[];
  } | null;
}
export interface DayPlan {
  date: string; timeZone: string; needMin: number; freeMin: number; message: string | null;
  meetings: { title: string; startsAt: string; endsAt: string }[];
  plan: { taskId: string; title: string; startsAt: string; endsAt: string }[];
  unplaced: { taskId: string; title: string }[];
}
export interface TimePoll {
  id: string; title: string; minutes: number; status: 'open' | 'decided' | 'closed'; url: string; eventId: string | null;
  options: { id: string; startsAt: string; yes: number; maybe: number; no: number }[];
  votes: { name: string; email: string | null; answers: Record<string, 'yes' | 'maybe' | 'no'> }[];
}
