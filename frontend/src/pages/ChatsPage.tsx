import { isTouch } from '../lib/region';
import { fromWall, fromZonedInput, wall } from '../lib/app-tz';
import { callNoteText } from '../lib/call-note';
import { useIsPhone } from '../hooks/useMediaQuery';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { en } from '../lib/locale';
import './chat-notes.css';
import { QevoBotMark } from '../components/QevoBotMark';
import { Avatar } from '../components/Avatar';
import { editFocusTarget } from '../lib/chat-focus';
import { Icon } from '../components/Icon';
import { api, ApiError, QUEUED, request, Scheduled } from '../lib/api';
import { loadChats, markChatReadLocal, subscribeChats } from '../lib/chats-feed';
import { feedback } from '../lib/feedback';
import { OFFLINE_FLUSHED_EVENT, useQueuedFor } from '../hooks/useOfflineQueue';
import { SYNC_EVENT, syncTouches, type SyncDetail } from '../hooks/useDeltaSync';
import { getSocket } from '../lib/socket';
import { mergeTail } from '../lib/chat-sync';
import { useChatResync } from '../hooks/useChatResync';
import { navigate } from '../lib/router';
import { useClipRecorder } from '../hooks/useClipRecorder';
import { clearDraft, readDraft, writeDraft } from '../lib/chat-drafts';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { useHoldToTalk } from '../hooks/useHoldToTalk';
import { paintSearch } from '../lib/search-highlight';
import { notificationPermission, notifyChatsChanged, notifySeen, requestNotificationPermission } from '../lib/notifications';
import { useAuth } from '../state/auth';
import { EmptyState } from '../components/EmptyState';
import { CareEmpty } from '../components/care';
import { SkeletonList } from '../components/Skeleton';
import { GroupChatModal } from '../components/GroupChatModal';
import { CallStarter } from '../components/CallStarter';
import { GuestLinkButton } from '../components/GuestLinkButton';
import { lazyComponent } from '../lib/lazy';
import { DateInput } from '../components/DateInputLazy';
// сведения о чате и QEVO Bot — по первому открытию (бюджет первого экрана, 02.11)
const ChatInfoPanel = lazyComponent(() => import('../components/chat/ChatInfoPanel').then((m) => m.ChatInfoPanel));
const AnthillPanel = lazyComponent(() => import('../components/anthill/AnthillPanel').then((m) => m.AnthillPanel));
const ReadTicks = lazyComponent(() => import('./chat/ReadTicks').then((m) => m.ReadTicks));
import { ChatAttachment } from '../components/ChatAttachment';
import { Lightbox, type LightboxItem } from '../components/LightboxLazy';
import { humanSize, isAnonymousClipboardName, isImageName, screenshotName } from '../lib/attachments';
import { remindLabel, remindOptions } from '../lib/remind-times';
import { MentionField } from '../components/MentionField';
import { MessageText } from '../components/MessageText';
import { LANG_FROM, needsTranslation } from '../lib/lang';
import { linkMenuItems, linkUnder, longPressProps, MenuAt, MessageMenu } from '../components/MessageMenu';
import { useDismiss } from '../hooks/useDismiss';
import { selectionIn } from '../lib/selection';
import { shrinkAll } from '../lib/image-shrink';
import type { MessageTaskDraft } from '../components/MessageToTask';
import { CatcherPlaque, catcherApi, type CatcherCard } from '../components/chat/CatcherPlaque';
// окно «Задача из сообщения» (ТЗ-26) — по нажатию палочки, не в стартовой сборке
const MessageToTask = lazy(() => import('../components/MessageToTask').then((m) => ({ default: m.MessageToTask })));
// созданная из сообщения задача — сразу окном поверх чата (#1554)
const ChatSelectBar = lazy(() => import('../components/ChatSelectBar').then((m) => ({ default: m.ChatSelectBar })));
// #4892, п. 5: встреча из чата — карточка голосования грузится, только когда она есть в ленте
const ProposalCard = lazy(() => import('../components/chat/ProposalCard'));
const DriveHint = lazy(() => import('../components/chat/DriveHint')); // #1293: «подключите Google Диск» под ссылкой
const LinkCards = lazy(() => import('../components/chat/LinkCards')); // #4902 п. 3: живые карточки ссылок
// #4902, п. 10–11: итоги созвона в чате и личный список задач — своим куском, только когда карточка в ленте
const MeetingChatCard = lazy(() => import('../components/meetings/MeetingChatCard'));
const LearnDigestCard = lazy(() => import('../components/hub/LearnDigestCard'));
/** #5110: сообщение «Что я выучил» узнаём по ссылке на сводку — под ним правила с кнопками. */
const learnedIn = (body: unknown): string | null => /[?&]hub-learned=(\d+)/.exec(String(body ?? ''))?.[1] ?? null;
const ChatInboxPlus = lazy(() => import('../components/chat/ChatInboxPlus'));
const MessageActions = lazy(() => import('../components/chat/MessageActions')); // #4902 п. 7–8: поручения → задачи, ответ из контекста
const ClientStatusHint = lazy(() => import('../components/chat/ClientStatusHint')); // #4902 п. 15: ответ клиенту статусом задач
// #4902 п. 14: кратко, метки времени, «Текст целиком», «Ответить голосом», задача-баг с видео — своим куском
const ClipInsight = lazy(() => import('../components/chat/ClipInsight'));
/** #4902 п. 14: клип узнаём по имени файла, которое даёт запись (lib/clip-upload). */
const clipKindOf = (name: string | null | undefined): 'voice' | 'screen' | null =>
  !name ? null : name.startsWith('Голосовое') ? 'voice' : name.startsWith('Запись экрана') ? 'screen' : null;
// #4902 п. 9: вкладки чата и панель «Треды / Решения / Задачи / Встречи» — ленивым куском
const ChatTabsBar = lazy(() => import('../components/chat/ChatTabs').then((m) => ({ default: m.ChatTabsBar })));
const ChatTabPane = lazy(() => import('../components/chat/ChatTabs').then((m) => ({ default: m.ChatTabPane })));
const TaskCardWindow = lazy(() => import('../components/TaskCardWindow').then((m) => ({ default: m.TaskCardWindow })));
import { EmojiPicker } from '../components/EmojiPicker';
import { ForwardDialog } from '../components/ForwardDialog';
import { useEscape } from '../hooks/useEscape';
import { orderedSel, rangeSel, toggleSel } from '../lib/chat-select';
import { QUICK_REACTIONS } from '../lib/emoji';
import { ChannelModal } from '../components/ChannelModal';
import { callsBot, stillMentioned, withoutBotCall } from '../lib/mentions';
import { plural, sameGroup, stampLabel } from '../lib/chat-text';
import { applyOrder, moveItem } from '../lib/menu-order';
import { firstUnreadId } from '../lib/unread-line';
import { showToast, toastSaved } from '../lib/notifications';
import { overlayProps } from '../lib/overlay';
import { warmPalette } from '../lib/emoji-palette';
import { pasteBelongsHere, pasteInForeignField } from '../lib/paste-scope';
import type { User } from '../types';
import { useStickyCheck } from '../lib/sticky-checks';
import { confirmAction, promptText } from '../components/ui/dialog';
import { DropdownMenu, MenuGroup, MenuItem, MenuSeparator } from '../components/ui/dropdown-menu';
import { initialsOf } from '../lib/initials';
import { DeepFocusGuard } from '../components/DeepFocusGuard';
import { useTitleHint } from '../lib/page-title';
import { splitMessage } from '../lib/split-message';
import { openQuickSticker } from '../lib/stickers-api';
import { CHAT_JUMP_EVENT, openChatMessage, peekChatJump, takeChatJump, type ChatJump } from '../lib/chat-jump';

/** Сколько после перехода к сообщению поздний хвост переписки не заменяет ленту (#5177). */
const JUMP_GUARD_MS = 8000;

/** Сенсорный экран: подсказки «Tab — вставить» там не работают. */

interface Chat {
  id: string; kind: 'dm' | 'group' | 'project' | 'channel' | 'self' | 'external'; title: string | null;
  peerId: string | null; peerOnline: boolean; projectId: string | null; avatarUrl?: string | null;
  unread: number; lastBody: string | null; lastAuthor: string | null; lastAt: string | null;
  /** Закреплён сверху лично этим человеком. */
  favorite?: boolean;
  /** Помечен непрочитанным вручную — как в Telegram; снимается открытием чата. */
  markedUnread?: boolean;
  isPrivate?: boolean;
  description?: string | null;
  /** В разговоре есть человек со стороны: всё сказанное здесь он увидит. */
  isExternal?: boolean;
  /** Кто завёл чат — удалить его может он или владелец компании. */
  createdBy?: string | null;
}
interface Message {
  id: string; author_id: string | null; author_name: string | null; body: string;
  file_id: string | null; file_name: string | null; created_at: string;
  /** Ответ в ветке: в общей ленте таких нет, если автор не попросил обратного. */
  thread_root_id?: string | null;
  /** Ответ в ленте: на что отвечали, чьими словами и что процитировано. */
  reply_to_id?: string | null;
  reply_body?: string | null;
  reply_author?: string | null;
  /** Сколько ответов в ветке этого сообщения. */
  reply_count?: number;
  last_reply_at?: string | null;
  /** Сводка реакций, а не список нажавших: в ленте нужен знак и число. */
  reactions?: { emoji: string; count: number; mine: boolean }[];
  pinned_at?: string | null;
  /** Итог созвона: сообщение разворачивается в карточку со сводкой и разбором. */
  meeting_id?: string | null;
  proposal_id?: string | null;
  /** Ответ помощника: помечен, чтобы его не спутали со словами коллеги. */
  is_ai?: boolean;
  /** Имя внешнего собеседника: учётной записи у него нет. */
  guest_name?: string | null;
  /** Пересланное сообщение: чьи это слова и откуда. */
  forwarded_author?: string | null;
  forwarded_from_id?: string | null;
  forwarded_chat_id?: string | null;
  /** Задача, заведённая по этому сообщению: чтобы вторую по той же фразе не завели. */
  task_id?: string | null;
  task_title?: string | null;
  /** Проект задачи: адрес задачи без него не собрать — ссылка уводила в список проектов. */
  task_project_id?: string | null;
  /** Расшифровка голосового (ТЗ-26): «Текст» под плеером */
  transcript?: string | null;
  transcript_status?: string | null;
  /** #5207: почему не расшифровалось — приходит событием вместе со статусом failed. */
  transcript_error?: string | null;
  /** #4933: автор убрал карточку ссылки под сообщением. */
  cards_hidden?: boolean;
  /** Все вложения сообщения: несколько картинок — это одно сообщение. */
  files?: { fileId: string; name: string; mime?: string; size?: number }[];
  /** Сколько собеседников прочитали сообщение и сколько их всего — для галочек. */
  read_by?: number;
  others?: number;
  edited_at?: string | null;
}

/** Строка раздела «Треды». */
interface ThreadItem {
  root_id: string; chat_id: string; chat_kind: string; chat_title: string | null;
  project_name: string | null; root_body: string; root_author: string | null;
  reply_count: number; last_reply_at: string | null; unread: number;
}

/**
 * Разделы над списком чатов.
 *
 * Без них человек обходит тридцать переписок, чтобы понять, где его ждут: ветка не
 * поднимает чат наверх, упоминание ничем не отличается от обычного сообщения, а
 * сохранённое вообще негде смотреть.
 */
const SECTIONS: { key: 'inbox' | 'threads' | 'saved'; title: string; hint: string; icon: 'inbox' | 'chat' | 'star' }[] = [
  { key: 'inbox', title: 'Входящие', hint: 'всё, что ждёт лично вас', icon: 'inbox' },
  { key: 'threads', title: 'Ветки', hint: 'обсуждения, где вы участвуете', icon: 'chat' },
  { key: 'saved', title: 'Сохранённое', hint: 'важное под рукой', icon: 'star' },
];

/** Человек уже что-то нажал на этой странице. Нет — чат открыла сама загрузка вкладки (#5503). */
const personActed = (): boolean => navigator.userActivation?.hasBeenActive ?? true;

/** Реакции: ответить «понял», не засоряя переписку и не будя всех уведомлением. */
const REACTIONS = QUICK_REACTIONS;

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: 'long' });

/**
 * Когда уйдёт отложенное.
 *
 * У ежедневного это не дата, а правило: «каждый день в 09:00». Показывать ему
 * конкретное число неправильно — человек подумает, что оно уйдёт один раз.
 */
const laterLabel = (x: { sendAt: string; repeat: 'none' | 'daily' }) => {
  const at = new Date(x.sendAt);
  const time = at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return x.repeat === 'daily' ? `каждый день в ${time}` : remindLabel(at);
};

/**
 * Мессенджер: слева люди и группы, справа переписка. Звонок — из шапки чата,
 * то есть звонишь конкретному человеку, а не в общую комнату.
 */
/**
 * Последние ленты открытых чатов (#4794): вернулся в чат — сразу видишь переписку,
 * свежий хвост подтянется следом. Только в памяти вкладки и не больше 20 чатов.
 */
const feedCache = new Map<string, Message[]>();
/** Чья это память: выход и вход другим человеком страницу не перезагружают. */
let feedOwner: string | undefined;
function ownFeeds(userId: string | undefined): void {
  if (feedOwner !== userId) { feedOwner = userId; feedCache.clear(); }
}
function rememberFeed(chatId: string, list: Message[]): void {
  feedCache.delete(chatId);
  feedCache.set(chatId, list.slice(-100));
  if (feedCache.size > 20) feedCache.delete(feedCache.keys().next().value as string);
}


/**
 * Можно ли приклеить сообщение `b` к предыдущему `a` (#4825): тот же автор (или тот же
 * внешний участник), тот же день, не дальше 10 минут. Итоги созвонов и системные строки
 * («кого добавили») блок не продолжают.
 */
function joinsChat(
  a: { author_id?: unknown; guest_name?: string | null; is_ai?: boolean; meeting_id?: unknown; created_at: string } | undefined,
  b: { author_id?: unknown; guest_name?: string | null; is_ai?: boolean; meeting_id?: unknown; created_at: string },
): boolean {
  if (!a || a.meeting_id || b.meeting_id) return false;
  if (!a.author_id && !a.guest_name) return false;
  if ((a.guest_name ?? '') !== (b.guest_name ?? '')) return false;
  return sameGroup(a, b);
}
export function ChatsPage({ onCall, onActiveChat, initialChatId, initialThreadId, inCall, shown = true, mode = 'page', onClose, context }: {
  onCall: (chat: { id: string; title: string; memberIds: string[]; projectId?: string | null; withAi?: boolean }) => void;
  /** Уже идёт созвон — второй начинать нельзя, кнопка гасится. */
  inCall?: boolean;
  /** Раздел сейчас на экране: он остаётся смонтированным и когда человек ушёл в другой. */
  shown?: boolean;
  /** Наверх — какой чат открыт: по нему уведомления не показываются. */
  onActiveChat?: (chatId: string | null) => void;
  /** Чат, который просили открыть снаружи — например кликом по уведомлению. */
  initialChatId?: string | null;
  /** Ветка в нём — из push «ответили в ветке» и ссылок `/chat/:id/thread/:rootId` (ТЗ-9). */
  initialThreadId?: string | null;
  /**
   * `overlay` — окно чата поверх CRM (ТЗ-5): одна переписка без списка и разделов,
   * ветка раскрывается поверх ленты. Вся механика — та же, что в разделе: это тот
   * же компонент, а не копия, и правки в одном месте доезжают в оба.
   */
  mode?: 'page' | 'overlay';
  /** Крестик в окне поверх CRM. */
  onClose?: () => void;
  /** Что под окном: задача или проект — «+ Отправить в чат» одной кнопкой (ТЗ-5, раздел 30). */
  context?: { taskId?: string; projectId?: string };
}) {
  const overlay = mode === 'overlay';
  // «Позвать ИИ» — решение на конкретный звонок, поэтому галочка живёт рядом с кнопкой,
  // а не в настройках: перед разговором видно, будет он записан или нет
  const { user } = useAuth();
  // #5426 п. 6: телефон — компактная строка ввода
  const phoneInput = useIsPhone();
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [msgLoading, setMsgLoading] = useState(false);
  /**
   * Подгрузка ленты вверх (ТЗ-5, раздел 46): открывается хвост в 50 сообщений,
   * остальное подтягивается, когда человек докрутил до верха. Тысяча сообщений
   * разом — это и секунды ожидания, и тысяча узлов в DOM ради одного взгляда.
   */
  const [hasOlder, setHasOlder] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  /*
    Ниже загруженного тоже есть сообщения.

    Так бывает после перехода к старому сообщению: сервер отдаёт ОКНО вокруг него, а не
    ленту до сегодняшнего дня. Раньше такого состояния не было вовсе — и человек, прыгнув
    к сентябрьской реплике, оставался в этом окне навсегда: стрелка «вниз» упиралась в
    край окна («самый низ — 21 сентября, а сегодня 23-е»), и вернуться к живой переписке
    было нечем.
  */
  const [hasNewer, setHasNewer] = useState(false);
  const [newerBusy, setNewerBusy] = useState(false);
  /** То же значение для обработчиков сокета: они живут со своим набором зависимостей. */
  const hasNewerRef = useRef(false);
  /** Пока подшиваем старое сверху, прокрутку вниз не трогаем — иначе прыжок к концу. */
  const keepScroll = useRef(false);
  /*
    #5177: идёт переход к сообщению в этом чате — хвост переписки, пришедший позже
    (открытие чата по адресу), ленту не заменяет: иначе окно вокруг сообщения пропадало.
  */
  const jumpingTo = useRef<{ chatId: string; until: number } | null>(null);
  const jumpActive = (id: string) => !!jumpingTo.current && jumpingTo.current.chatId === String(id) && Date.now() < jumpingTo.current.until;
  /*
    Идёт переход к сообщению.

    На это время глушим всё, что само двигает ленту: подгрузку краёв и прыжок к черте
    непрочитанного. Без этого получалось ровно то, на что жаловались: нажимаешь на
    цитату — и тебя уносит вверх, мимо нужного сообщения. Виновата была плавная
    прокрутка: по дороге она проходит верхний край, оттуда срабатывала подгрузка старой
    страницы, лента подрастала сверху — и анимация приезжала не туда.
  */
  const jumping = useRef(false);
  /**
   * Секции списка чатов: порядок и свёрнутые — личные, на сервере (ТЗ-5, раздел 38).
   * Ключи фиксированы: по ним же строится порядок, чужие ключи игнорируются.
   */
  const [sectionPrefs, setSectionPrefs] = useState<{ order: string[]; collapsed: string[] }>(() => ({
    order: user?.uiPrefs?.chatSections?.order ?? [],
    collapsed: user?.uiPrefs?.chatSections?.collapsed ?? [],
  }));
  const saveSections = (next: { order: string[]; collapsed: string[] }) => {
    setSectionPrefs(next);
    void api.saveUiPrefs({ chatSections: next }).catch(() => undefined);
  };
  const [dragSection, setDragSection] = useState<string | null>(null);
  /**
   * Черта «Непрочитанные сообщения»: id первого нового.
   *
   * Считается из цифры в списке чатов ДО открытия — сервер к этому моменту уже
   * всё пометил прочитанным. Список берём через ссылку: openChat — useCallback,
   * и в его замыкании лежал бы список на момент создания функции.
   */
  const [unreadFrom, setUnreadFrom] = useState<string | null>(null);
  /**
   * Виден ли раздел прямо сейчас.
   *
   * Разделы не размонтируются при уходе (App держит их живыми ради состояния и
   * прокрутки), поэтому «чат открыт» и «человек его видит» — разные вещи. Из-за
   * этого новые сообщения в последнем открытом чате помечались прочитанными, пока
   * человек работал в задачах: кружочек непрочитанного не появлялся вовсе.
   *
   * У скрытого через `display: none` узла нет offsetParent — это и есть проверка.
   */
  const onScreen = () => !!feedRef.current?.offsetParent;
  const chatsRef = useRef<Chat[]>([]);
  useEffect(() => { chatsRef.current = chats; }, [chats]);

  /*
    Палитру эмодзи готовим заранее, в свободную минуту: набор весит почти мегабайт, а
    разделы библиотека рисует по мере захода. Если начинать всё это по нажатию, окно
    появляется с задержкой, и дальше каждый раздел подгружается отдельно.
  */
  useEffect(() => { warmPalette(); }, []);
  const [users, setUsers] = useState<User[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // #4832: открыли чат на виду — его всплывашки и «Пропущенные» больше не нужны
  useEffect(() => { if (activeId && !document.hidden) notifySeen({ chatId: activeId }); }, [activeId]);
  const [messages, setMessages] = useState<Message[]>([]);
  // #4903: свежая лента для асинхронных обработчиков (опрос расшифровки)
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  // #4794: лента открытого чата — в память, чтобы при возврате показать её сразу
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  ownFeeds(user?.id);
  // #4900: в память — только хвост переписки. Окно вокруг цитаты/закрепа (hasNewer) туда не
  // кладём: вернувшись в чат, человек видел это окно как ленту с вырезанным куском до сегодня.
  useEffect(() => { if (activeId && messages.length && !hasNewer) rememberFeed(activeId, messages); }, [activeId, messages, hasNewer]);
  /** Где в ленте стоит черта: всё чужое от неё и ниже подсвечивается как новое. */
  const unreadIndex = useMemo(
    () => (unreadFrom ? messages.findIndex((m) => String(m.id) === unreadFrom) : -1),
    [messages, unreadFrom],
  );
  const [draft, setDraft] = useState('');
  /** Написанное без сети: лежит в очереди и показывается в ленте на месте (волна 9). */
  const queued = useQueuedFor(activeId ? `/chats/${activeId}/messages` : null);
  /*
    Черновик — свой у каждого чата и переживает перезагрузку (ТЗ-9): при смене чата
    текст подставляется из хранилища, при наборе — сохраняется, при отправке — стирается.
  */
  useEffect(() => { setDraft(activeId ? readDraft(`chat:${activeId}`) : ''); }, [activeId]);
  useEffect(() => { if (activeId) writeDraft(`chat:${activeId}`, draft); }, [activeId, draft]);
  const [query, setQuery] = useState('');
  /** Фильтр над списком (#1587, как в Битриксе): все чаты или только непрочитанные. */
  const [unreadOnly, setUnreadOnly] = useState(false);
  /** «Создать → Видеоконференция» открывает окно внешней ссылки в шапке. */
  const [guestKey, setGuestKey] = useState(0);
  /**
   * Поиск по ПЕРЕПИСКЕ, а не только по названиям чатов.
   *
   * Заказчик: «нужен поиск во всех чатах, как в телеграме». То же поле: человек
   * набирает слово и получает и чаты с таким названием, и сами сообщения.
   */
  const [found, setFound] = useState<{
    messageId: string; chatId: string; chatTitle: string; chatKind: string;
    authorName: string | null; body: string; createdAt: string; threadRootId: string | null;
  }[]>([]);
  const [searching, setSearching] = useState(false);
  /**
   * Отложенные сообщения: написать сейчас, отправить потом.
   *
   * `laterOpen` — открыт выбор времени, `scheduled` — что уже отложено в этом чате.
   */
  const [laterOpen, setLaterOpen] = useState(false);
  /** Открыто окно «Отложенные сообщения» — со списком и действиями над каждым. */
  const [queueOpen, setQueueOpen] = useState(false);
  /** Как откладываем: один раз в дату и время или каждый день в это время. */
  const [laterRepeat, setLaterRepeat] = useState<'none' | 'daily'>('none');
  const [laterAt, setLaterAt] = useState('');
  const [laterTime, setLaterTime] = useState('09:00');
  /**
   * Вложения, приготовленные для ответа в ветке.
   *
   * Своя очередь, как у основного поля: вставленные подряд снимки должны уйти
   * ОДНИМ сообщением. Раньше каждая вставка отправлялась сразу, и три картинки
   * превращались в три сообщения — ровно то, на что жаловался заказчик.
   */
  const [threadPending, setThreadPending] = useState<{ file: File; url: string }[]>([]);

  /** Поиск внутри открытого чата: лупа в шапке, как в мессенджерах. */
  const [inChatSearch, setInChatSearch] = useState(false);
  const [inChatQuery, setInChatQuery] = useState('');
  // #4747: запрос относится к тому чату, где его набрали, — в другом чате поиск начинается заново
  useEffect(() => { setInChatSearch(false); setInChatQuery(''); }, [activeId]);
  /**
   * Что нашлось в этом разговоре.
   *
   * По ВСЕЙ переписке, на сервере. Раньше искали только по загруженной ленте — а это
   * последние полсотни сообщений, и из тридцати «врторг» в личке находилось одно
   * (задача #1466). Пока ответ сервера не пришёл (или сети нет), показываем найденное
   * в загруженной ленте — чтобы поле не молчало. Ответы из веток сюда не берём: в
   * ленте их не видно, для них есть общий поиск слева.
   */
  const [serverHits, setServerHits] = useState<{ q: string; chatId: string; ids: string[] } | null>(null);
  useEffect(() => {
    const q = inChatQuery.trim();
    if (!inChatSearch || !activeId || q.length < 2) { setServerHits(null); return; }
    const chatId = String(activeId);
    const t = window.setTimeout(() => {
      api.searchChatMessages(q, chatId)
        .then((r) => setServerHits({
          q, chatId,
          ids: r.items.filter((x) => !x.threadRootId).map((x) => String(x.messageId))
            .sort((a, b) => Number(a) - Number(b)),
        }))
        .catch(() => setServerHits(null));
    }, 250);
    return () => window.clearTimeout(t);
  }, [inChatQuery, inChatSearch, activeId]);
  const inChatHits = useMemo(() => {
    const q = inChatQuery.trim().toLowerCase();
    if (q.length < 2) return [] as { id: string }[];
    if (serverHits && serverHits.q.toLowerCase() === q && serverHits.chatId === String(activeId)) {
      return serverHits.ids.map((id) => ({ id }));
    }
    return messages.filter((m) => String(m.body ?? '').toLowerCase().includes(q)).map((m) => ({ id: String(m.id) }));
  }, [inChatQuery, messages, serverHits, activeId]);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [groupOpen, setGroupOpen] = useState(false);
  const [perm, setPerm] = useState(notificationPermission());
  const [err, setErr] = useState('');
  /** Файл, выбранный или вставленный, но ещё не отправленный: его видно и можно подписать. */
  /**
   * Что приложено к следующему сообщению — СПИСОК, а не один файл.
   *
   * В мессенджерах несколько снимков уходят одним сообщением; у нас каждая вставка
   * вытесняла предыдущую, и человек мог приложить ровно одну картинку.
   */
  const [pending, setPending] = useState<{ file: File; url: string }[]>([]);
  /**
   * Открытая ветка: корневое сообщение и ответы.
   *
   * Панель справа от ленты, как в привычных рабочих чатах: разговор в ветке идёт,
   * не закрывая основной чат, — иначе теряется то, ради чего ветку и открыли.
   */
  const [thread, setThread] = useState<{ rootId: string; messages: Message[] } | null>(null);
  /**
   * Ответ на сообщение В ЛЕНТЕ — как в Telegram.
   *
   * Живёт рядом с ветками и не заменяет их: ответ остаётся в общем разговоре и
   * цитирует одну реплику, ветка уводит обсуждение в сторону. Заказчик просил оба
   * и особо оговорил, что они должны уживаться.
   */
  const [replyTo, setReplyTo] = useState<{ id: string; author: string; excerpt: string } | null>(null);
  /*
    Курсор в поле ввода после действия из меню.

    «Ответить» и «Ответить с цитатой» вызываются из контекстного меню — то есть курсор
    в этот момент не в поле. Человек сразу начинает печатать, а текст уходит в никуда:
    ровно на это и пожаловался заказчик. Меняем ключ — поле забирает фокус себе.
  */
  const [composerFocus, setComposerFocus] = useState(0);
  /*
    Палитра эмодзи: для реакции на сообщение (`id`) и для вставки в текст (`id: null`).
    Одна палитра на оба случая — две разошлись бы на первой правке.
  */
  const [emojiFor, setEmojiFor] = useState<{ id: string | null; at: { x: number; y: number } } | null>(null);
  /** Какое сообщение пересылаем и что показать в подтверждении. */
  const [forwardOf, setForwardOf] = useState<{ ids: string[]; preview: string } | null>(null);
  /**
   * Режим выделения (#4640, как в Telegram): null — выключен. `selAt` — опора для
   * Shift+щелчка. Сменили чат — выбор сбрасывается: он про ту переписку.
   */
  const [sel, setSel] = useState<string[] | null>(null);
  const selAt = useRef<string | null>(null);
  useEffect(() => { setSel(null); }, [activeId]);
  useEscape(() => setSel(null), !!sel && !forwardOf);
  const focusComposer = () => setComposerFocus((n) => n + 1);
  /**
   * Сайдбар чата ⓘ (ТЗ-5, этап 2). Занимает тот же правый слот, что и ветка:
   * два столбца справа не поместятся, и открытие одного закрывает другой.
   */
  const [infoOpen, setInfoOpen] = useState(false);
  const [chatTab, setChatTab] = useState('chat'); // #4902 п. 9: вкладка чата
  useEffect(() => { setChatTab('chat'); }, [activeId]); // #4902 п. 9
  /** В окне поверх CRM второстепенные кнопки композера спрятаны за «+». */
  const [extraOpen, setExtraOpen] = useState(false);
  /** Открытая ветка для обработчиков сокета: они живут дольше одного отрисованного кадра. */
  const threadRef = useRef<{ rootId: string; messages: Message[] } | null>(null);
  useEffect(() => { threadRef.current = thread; }, [thread]);
  const [threadBody, setThreadBody] = useState('');
  /*
    Поле ответа в ветке. «Ответить в ветке» открывает панель справа — и фокус обязан
    уйти в её поле: раньше он оставался где был, человек начинал печатать, и текст
    уходил в никуда (жалоба заказчика «при ответе фокус из поля ввода пропадает»).
  */
  /*
    #4835: поле ветки — то же, что в ленте (MentionField): «@» зовёт человека,
    Shift+Enter переносит строку. Раньше здесь стоял однострочный input без подсказки.
  */
  const [threadFocusKey, setThreadFocusKey] = useState(0);
  const [threadMentioned, setThreadMentioned] = useState<string[]>([]);
  const [threadFocus, setThreadFocus] = useState(0);
  /*
    Что уже отправлено, но сервер ещё не ответил. Поле очищается сразу, а сообщение
    (особенно с фото) появлялось только после загрузки — секунды пустоты, в которые
    непонятно, ушло ли оно. Теперь в ленте сразу пузырь «отправляется».
  */
  const [outbox, setOutbox] = useState<{ key: number; text: string; files: number }[]>([]);
  /** Открываем ветку или переходим к сообщению — тонкая полоска сверху, что идёт загрузка. */
  const [navBusy, setNavBusy] = useState(0);
  // последний выбор человека — его значение по умолчанию (sticky-checks)
  const [alsoInChannel, setAlsoInChannel] = useStickyCheck('chat.thread.alsoInChannel', false);
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  /** Закреплённое чата: то, что нужно всем и всегда под рукой. */
  const [pinned, setPinned] = useState<Message[]>([]);
  const [pinsOpen, setPinsOpen] = useState(false);
  /** Куда прокрутили из закреплённого — подсвечиваем, иначе непонятно, что нашли. */
  const [highlight, setHighlight] = useState<string | null>(null);
  /**
   * Какой кусок подсветить внутри найденного сообщения (задача #1338).
   *
   * По нажатию на цитату сообщение вспыхивает целиком — и внутри него отдельно
   * тот абзац, который процитировали, как в Telegram. Гаснет вместе с подсветкой.
   */
  const [quoteMark, setQuoteMark] = useState<{ id: string; text: string } | null>(null);
  /**
   * Меню сообщения по правой кнопке — как в Telegram.
   *
   * Просьба заказчика: «убрать эти троеточия везде и сделать один в один как в
   * телеграме». Одно меню на страницу: у какого сообщения открыто и в какой точке.
   */
  const [ctxFor, setCtxFor] = useState<{ id: string; at: MenuAt; picked: string; link?: string } | null>(null);
  // #4902 п. 7–8: у какого сообщения открыты «Поручения → задачи» или «Спросить про контекст»
  const [actFor, setActFor] = useState<{ id: string; mode: 'tasks' | 'ask'; ids?: string[] } | null>(null);
  /** #5506: «Задачи» для выделенных — карточка поручений под каждым из них; закрытая уходит из списка. */
  const actMode = (id: string) => (actFor && (actFor.id === id || actFor.ids?.includes(id)) ? actFor.mode : null);
  const actClose = (id: string) => setActFor((a) => {
    const ids = a?.ids?.filter((x) => x !== id) ?? [];
    return a && ids.length ? { ...a, id: ids[0], ids } : null;
  });
  /** Какой раздел открыт вместо переписки: входящие, треды, сохранённое. */
  const [view, setView] = useState<'chat' | 'inbox' | 'threads' | 'saved' | 'channels' | 'anthill'>('chat');
  /**
   * «Входящие» — только личное: упоминания, личные сообщения, ответы на мои реплики
   * и ветки, где я участвую. Обычные сообщения общих чатов сюда не попадают.
   */
  const [inbox, setInbox] = useState<{
    mentions: any[]; threads: any[]; dms: any[]; replies: any[];
    counts: { mentions: number; threads: number; dms: number; replies: number };
  } | null>(null);
  const [saved, setSaved] = useState<any[]>([]);
  /** Какие из показанных сообщений уже сохранены — чтобы кнопка знала своё состояние. */
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  /** У какого сообщения открыт выбор времени напоминания. */
  const [remindFor, setRemindFor] = useState<string | null>(null);
  /** Кого позвали по «@»: id, а не имена — имена переименовываются. */
  const [mentioned, setMentioned] = useState<string[]>([]);
  /*
    #4723: ответ и упомянутые — про ту переписку, где их начали. Без сброса цитата
    сообщения из группы ехала в личный чат и уходила туда вместе с новым сообщением.
  */
  useEffect(() => { setReplyTo(null); setMentioned([]); }, [activeId]);
  // #5118 п. 7: «Ответить» на панели выделенного текста — цитата именно выделенного куска
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ messageId: string; text: string }>).detail;
      const m = messagesRef.current.find((x) => String(x.id) === String(d?.messageId));
      if (!m) return;
      setReplyTo({ id: String(m.id), author: m.is_ai ? 'QEVO-бот' : (m.author_name ?? m.guest_name ?? 'Собеседник'), excerpt: d.text.slice(0, 600) });
      focusComposer();
    };
    window.addEventListener('qevo:reply-selection', on);
    return () => window.removeEventListener('qevo:reply-selection', on);
  });
  /** Клип ушёл на сервер: там его ещё расшифровывают, и это занимает секунды. */
  /** Витрина «Все каналы»: публичные каналы компании. */
  const [channelList, setChannelList] = useState<{
    id: string; title: string | null; description: string | null;
    members: number; joined: boolean; last_message_at: string | null;
  }[]>([]);
  const [channelOpen, setChannelOpen] = useState(false);
  /** Сводка непрочитанного и ответ поиска — показываются панелью, в чат не пишутся. */
  const [digest, setDigest] = useState<string | null>(null);
  // #4902, п. 5: «Что я пропустил» — структурная сводка в ChatInboxPlus
  const [missedTick, setMissedTick] = useState(0);
  // #4902 п. 2: компактная лента; стили своим файлом — грузятся, только когда включено
  const [compact, setCompact] = useState(() => { try { return localStorage.getItem('chat.compact') === '1'; } catch { return false; } });
  useEffect(() => {
    if (compact) void import('./chat-compact.css');
    try { localStorage.setItem('chat.compact', compact ? '1' : '0'); } catch { /* приватное окно */ }
  }, [compact]);
  const [aiBusy, setAiBusy] = useState(false);
  /**
   * Вопрос помощнику голосом (ТЗ-5, раздел 29): записал — расшифровали — спросили —
   * ответ в ленту. Расшифровка та же, что у голосовой постановки задач; ответ идёт
   * тем же путём, что и «@AI» текстом, — второй дороги для помощника нет.
   */
  /** Кто сейчас печатает в открытом чате: имя и до какого момента верить. */
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({});
  useEffect(() => {
    if (!Object.keys(typing).length) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setTyping((prev) => {
        const next = Object.fromEntries(Object.entries(prev).filter(([, v]) => v.until > now));
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [typing]);
  useEffect(() => { setTyping({}); }, [activeId]);
  /** Своё «печатаю» — не чаще раза в две секунды, пока набирают. */
  const typingSentAt = useRef(0);
  const noteTyping = () => {
    if (!activeId) return;
    const now = Date.now();
    if (now - typingSentAt.current < 2000) return;
    typingSentAt.current = now;
    getSocket().emit('chat.typing', { chatId: activeId });
  };
  const typingNames = Object.values(typing).map((t) => t.name);

  const aiVoice = useVoiceInput(async (text) => {
    const q = text.trim();
    if (!activeId || !q) return;
    setAiBusy(true);
    try { await api.askChatAi(activeId, q); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Помощник не ответил'); }
    finally { setAiBusy(false); }
  });
  const [aiQuery, setAiQuery] = useState('');
  const [aiAnswer, setAiAnswer] = useState<{
    answer: string;
    refs: { messageId: string; chatId: string; chat: string; author: string | null; at: string; text: string }[];
  } | null>(null);
  /** Из какого сообщения делаем задачу: окно с черновиком от ИИ. */
  const [cardTask, setCardTask] = useState<{ projectId: string; taskId: string } | null>(null);
  const [toTask, setToTask] = useState<Message | null>(null);
  /** #5228: «Изменить» на плашке Ловца — окно задачи из сообщения с полями договорённости */
  const [catcherEdit, setCatcherEdit] = useState<string | null>(null);
  /** #5228: плашки Ловца договорённостей в открытом чате (только мои: автор или исполнитель) */
  const [catcher, setCatcher] = useState<CatcherCard[]>([]);
  /*
    Черновики задач по сообщениям этого чата (ТЗ «задача из сообщения»).

    Строка под сообщением должна быть видна ВСЕМ участникам, а не только тому, кто
    нажал: пока бот ждёт ответа о проекте, остальные должны понимать, что по этой
    фразе уже идёт работа, — иначе по ней заведут вторую задачу.
  */
  const [taskDrafts, setTaskDrafts] = useState<Record<string, MessageTaskDraft>>({});
  /** Какое сообщение сейчас правим и что в поле правки. */
  const [editing, setEditing] = useState<string | null>(null);
  /** #4931: у голосового правят расшифровку, а не подпись «Голосовое сообщение». */
  const [editTranscriptOf, setEditTranscriptOf] = useState<string | null>(null);
  /*
    #4888: «Изменить» — сразу печатать. Меню, закрываясь, возвращает фокус своей кнопке
    «⋯» — поэтому ставим курсор чуть позже него, в конец текста.
  */
  const wasEditing = useRef(false);
  useEffect(() => {
    // #4894: правку закончили (сохранили или отменили) — курсор обратно в строку сообщения
    if (!editing) {
      if (!wasEditing.current) return;
      wasEditing.current = false;
      const t = window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('.chat-input textarea')?.focus(), 60);
      return () => window.clearTimeout(t);
    }
    wasEditing.current = true;
    const t = window.setTimeout(() => {
      const el = document.querySelector<HTMLTextAreaElement>('.chat-edit textarea');
      if (!el) return;
      /*
        #5126: фокус с курсором в конце заставлял браузер докручивать ленту так, что конец
        поля упирался в нижний край — длинное сообщение «уезжало», правимая строка оказывалась
        последней видимой. Фокус без прокрутки, а поле (у него теперь своя предельная высота,
        см. chat-notes.css) показываем ближним краем: что было на экране, остаётся на месте.
      */
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
      el.closest('.chat-edit')?.scrollIntoView({ block: 'nearest' });
    }, 60);
    return () => window.clearTimeout(t);
  }, [editing]);
  const [editText, setEditText] = useState('');
  /*
    #5166: сообщения коллег на моём языке. Язык и переключатель — в профиле (uiPrefs.lang,
    uiPrefs.translateChats). Просим перевод только для чужого по письму языка и только раз
    на сообщение; сервер запоминает перевод. Оригинал — по нажатию под сообщением.
  */
  const myLang = String(user?.uiPrefs?.lang ?? 'ru');
  const translateOn = !!user?.uiPrefs?.translateChats;
  const [translations, setTranslations] = useState<Record<string, { text: string; from: string }>>({});
  const [showOriginal, setShowOriginal] = useState<Set<string>>(() => new Set());
  const askedTranslate = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!translateOn || !activeId) return;
    const all = [...messages, ...(thread?.messages ?? [])];
    const ids = all
      .filter((m) => m.body && !m.is_ai && String(m.author_id ?? '') !== String(user?.id ?? '') && !translations[String(m.id)]
        && !askedTranslate.current.has(String(m.id)) && needsTranslation(m.body, myLang))
      .map((m) => String(m.id)).slice(0, 40);
    if (!ids.length) return;
    ids.forEach((id) => askedTranslate.current.add(id));
    const chatId = activeId;
    api.translateMessages(chatId, ids, myLang)
      .then((r) => { if (activeIdRef.current === chatId) setTranslations((prev) => ({ ...prev, ...r.translations })); })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, thread, translateOn, activeId, myLang]);
  const translated = (m: Message) => (translateOn && translations[String(m.id)] && !showOriginal.has(String(m.id)) ? translations[String(m.id)] : null);
  const translateNote = (m: Message) => {
    const t = translations[String(m.id)];
    if (!translateOn || !t) return null;
    const orig = showOriginal.has(String(m.id));
    return (
      <button
        type="button"
        className="chat-translate-toggle"
        onClick={() => setShowOriginal((cur) => { const n = new Set(cur); if (orig) n.delete(String(m.id)); else n.add(String(m.id)); return n; })}
      >
        {orig ? 'показать перевод' : `перевод с ${LANG_FROM[t.from] ?? t.from} · оригинал`}
      </button>
    );
  };
  /**
   * Прокрутили ленту — меню осталось бы висеть над чужой репликой: закрываем.
   *
   * Само место меню считает MessageMenu: оно ложится координатами курсора и
   * раскрывается вверх, когда снизу не помещается. Раньше место считала страница,
   * привязываясь к кнопке «ещё», — кнопки больше нет.
   */
  const closePops = () => setCtxFor(null);
  /*
    Всплывашки закрываются щелчком мимо и Esc — общим правилом (useDismiss).

    Жалоба заказчика: «невозможно закрыть эти выпадашки без перезагрузки». Кнопку,
    которая окно открыла, из правила исключаем: она переключает своё состояние сама,
    иначе повторное нажатие закрывало бы и тут же открывало окно заново.
  */
  const closePins = useCallback(() => setPinsOpen(false), []);
  useDismiss(pinsOpen, closePins, '.chat-pins-btn');
  const closeLater = useCallback(() => setLaterOpen(false), []);
  useDismiss(laterOpen, closeLater, '.chat-later-btn');

  /** Что за сущность стоит за чатом — показывается в шапке. */
  const [ctx, setCtx] = useState<{
    project_id: string | null; project_name: string | null; status: string | null;
    open_tasks: number; overdue: number; client_name: string | null;
    nearest_deadline?: string | null; owner_name?: string | null; owner_id?: string | null;
  } | null>(null);
  /**
   * Просмотр вложений — галереей по всей переписке, как в мессенджерах.
   *
   * Раньше открывалась ровно одна картинка: чтобы увидеть второй снимок, надо было
   * закрыть окно и нажать на следующий. Теперь открытая картинка листается стрелками
   * и смахиванием — и не только внутри своего сообщения, а по всему разговору.
   */
  const [preview, setPreview] = useState<{ items: LightboxItem[]; index: number } | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  /** Вся область переписки: по ней отличаем свою вставку от вставки в чужое поле. */
  const chatPaneRef = useRef<HTMLElement | null>(null);
  /*
    #4833: колонка чата узкая (открыта ветка или сведения справа, окно ноутбука) —
    поле ввода встаёт своей строкой во всю ширину. Раньше перенос включался только
    по ширине экрана, и рядом с веткой поле сжимали семь кнопок: не видно, что пишешь.
    Меряем саму колонку, а не экран; container query не годится — он ломает
    всплывающие меню с position: fixed внутри.
  */
  const [paneNarrow, setPaneNarrow] = useState(false);
  useEffect(() => {
    const el = chatPaneRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setPaneNarrow(e.contentRect.width < 640));
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeId]);
  /** Панель ветки — рядом с перепиской, а не внутри неё: вставка в её поле тоже «наша». */
  const threadPaneRef = useRef<HTMLElement | null>(null);
  /*
    Лента у нижнего края (задачи #1373, #1362).

    Раньше любое новое сообщение мотало ленту вниз — человек, читавший вчерашнее,
    терял место по нескольку раз подряд. Теперь вниз мотаем, только если человек и
    так стоит внизу (или написал сам), а если он выше — показываем кнопку со
    счётчиком: «вниз, там N новых».
  */
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  /*
    #5482: «внизу» (120 точек) и «прижат к низу» — разное. Отмотал на полсообщения —
    ещё «внизу» (стрелку не показываем), но лента уже не должна сама уезжать вниз,
    когда в ней что-то обновилось на месте: прочиталось, пришла реакция, догрузилась
    картинка. Раньше каждое такое обновление возвращало человека в самый низ.
  */
  const pinnedRef = useRef(true);
  /** Где лента стояла при прошлом событии прокрутки. */
  const lastTop = useRef(0);
  /*
    #5352: своё сообщение отправляется — лента идёт за ним. Временная копия длинного текста
    удлиняла ленту больше чем на 120 точек, и если в чат в тот же миг приходило ещё что-то,
    лента решала «человек не внизу» — своё сообщение оставалось за нижним краем: «пропало,
    а после перезагрузки появилось».
    Листнул сам — отпускаем. Число — сколько отправок ещё идёт.
  */
  const following = useRef(0);
  const [missed, setMissed] = useState(0);
  /** #4681: лента только что открыта или подменена свежей — низ без счёта «пропущенного». */
  const freshFeed = useRef(false);
  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    // Стоим в окне вокруг старого сообщения — «вниз» значит «к сегодняшним», а не
    // «к нижнему краю окна»: за ним в ленте ничего нет, и упираться в него бессмысленно.
    if (hasNewer) { void goToLatest(); return; }
    const el = feedRef.current;
    if (!el) return;
    // Далеко — сразу, без анимации: плавная прокрутка через десятки экранов не успевала
    // доехать (по дороге догружались картинки) и останавливалась выше сегодняшних.
    const far = el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight * 3;
    el.scrollTo({ top: el.scrollHeight, behavior: far ? 'auto' : behavior });
    // картинки под конец могли дорасти — дожимаем до самого низа ещё раз
    window.setTimeout(() => { if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight; }, far ? 60 : 450);
    setMissed(0);
  };

  useEffect(() => { goToLatestRef.current = goToLatest; });
  /** Вернуться к живой ленте: перечитываем хвост и встаём в самый низ. */
  const goToLatest = async () => {
    if (!activeId) return;
    jumpingTo.current = null; // человек сам попросил сегодняшние — переход больше не держит ленту
    try {
      const list = await api.chatMessages(activeId);
      keepScroll.current = true;           // ставим прокрутку сами, ниже
      setMessages(list);
      setHasOlder(list.length >= 50);
      markWindow(false);
      setMissed(0);
      requestAnimationFrame(() => {
        const el = feedRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } catch { /* нет сети — остаёмся там, где стояли */ }
  };
  /**
   * Поставить ленту на сообщение и подсветить его.
   *
   * Прокрутка МГНОВЕННАЯ, а не плавная, и это осознанно: плавная идёт полсекунды, по
   * дороге задевает край ленты, оттуда срабатывает подгрузка соседней страницы — лента
   * подрастает, и анимация приезжает мимо. Ровно на это и жаловались: «нажимаешь на
   * ссылку — выбрасывает вверх». Подсветка заменяет анимацию: видно, куда попал.
   *
   * Узел может быть ещё не отрисован (окно только что пришло с сервера) — ждём его
   * несколько кадров, а не гадаем с таймером.
   */
  /*
    #1427 (14.12): длинное сообщение по центру уходило началом за верх ленты — «открывается
    обрезанным». Не помещается в ленту — ставим его началом к верху с отступом, иначе — в центр.
  */
  const placeInView = (el: Element) => {
    const feed = feedRef.current;
    if (!feed) { el.scrollIntoView({ block: 'center' }); return; }
    const f = feed.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.height > f.height * 0.8) feed.scrollTop += r.top - f.top - 12;
    else feed.scrollTop += (r.top + r.height / 2) - (f.top + f.height / 2);
  };
  const scrollToMessage = (id: string, tries = 90): void => {
    // #4747: край ленты глушим СРАЗУ, а не когда узел нашёлся. Пока свежее окно
    // отрисовывается, лента стоит в самом верху — подгрузка старых успевала сработать,
    // и поиск заканчивался «в самом верху чата».
    jumping.current = true;
    const el = feedRef.current?.querySelector(`[data-msg="${id}"]`);
    if (!el) {
      if (tries > 0) requestAnimationFrame(() => scrollToMessage(id, tries - 1));
      else jumping.current = false;
      return;
    }
    placeInView(el);
    holdInView(el);
    setHighlight(id);
    window.setTimeout(() => { jumping.current = false; }, 300);
    window.setTimeout(() => setHighlight((cur) => (cur === id ? null : cur)), 2600);
  };

  /*
    #5177: картинки выше сообщения догружаются уже после прокрутки и толкают ленту —
    человек оказывался «совсем не в том месте». Пару секунд после перехода каждая
    догруженная картинка возвращает сообщение в центр, пока человек сам не тронул ленту.
  */
  const holdInView = (el: Element) => {
    const feed = feedRef.current;
    if (!feed) return;
    const recenter = () => { if (el.isConnected) placeInView(el); };
    const stop = () => {
      feed.removeEventListener('load', recenter, true);
      for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) feed.removeEventListener(ev, stop);
    };
    feed.addEventListener('load', recenter, true); // load у картинок не всплывает — ловим на погружении
    for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) feed.addEventListener(ev, stop, { passive: true });
    window.setTimeout(stop, 4000);
  };

  /*
    #4681: стоим внизу — догрузившаяся картинка не должна поднимать ленту: раньше низ
    «уезжал» на высоту снимков, и казалось, что чат прокрутило вверх.
  */
  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return undefined;
    const stick = () => { if (pinnedRef.current && !jumping.current) feed.scrollTop = feed.scrollHeight; };
    feed.addEventListener('load', stick, true); // load у картинок не всплывает — ловим на погружении
    // #5352: поле ввода выросло или схлопнулось — лента сменила высоту, низ остаётся низом
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(stick);
    ro?.observe(feed);
    /*
      #5496 п. 1: карточки встреч, ссылок и черновиков дорисовываются после открытия и растят ленту —
      два последних сообщения уходили под край. Следим и за высотой самих сообщений.
    */
    const watch = () => { for (const el of Array.from(feed.children)) ro?.observe(el); };
    watch();
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(watch);
    mo?.observe(feed, { childList: true });
    return () => { feed.removeEventListener('load', stick, true); ro?.disconnect(); mo?.disconnect(); };
  }, [activeId, msgLoading]);

  /** Есть ли это сообщение в загруженной ленте прямо сейчас. */
  const inFeed = (id: string) => !!feedRef.current?.querySelector(`[data-msg="${id}"]`);

  // Обработчики сокета читают признак из ref: пересобирать их на каждое изменение незачем.
  useEffect(() => { hasNewerRef.current = hasNewer; }, [hasNewer]);
  /** «Окно» или хвост — сразу в ref: ответ на отправку может прийти раньше отрисовки (#4900). */
  const markWindow = (v: boolean) => { hasNewerRef.current = v; setHasNewer(v); };

  const onFeedScroll = (el: HTMLDivElement) => {
    // 120 точек — примерно строка-полторы: человек «внизу», даже если чуть отмотал.
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    const bottom = gap < 120 || following.current > 0;
    atBottomRef.current = bottom;
    /*
      #5496 п. 1: событие прокрутки приходит и тогда, когда сообщения подросли сразу после открытия:
      низ отъехал, а человек ленту не трогал. Отпускаем низ, только если её повели вверх.
    */
    const up = el.scrollTop < lastTop.current - 1;
    lastTop.current = el.scrollTop;
    pinnedRef.current = gap < 8 || following.current > 0 || (pinnedRef.current && !up);
    setAtBottom(bottom);
    if (bottom) setMissed(0);
  };
  /*
    Какое из совпадений показано.

    Число «4 совпадения» само по себе — упрёк: нашли, а где — не скажем (задача
    #1340). Поэтому рядом стрелки, как в мессенджерах: начинаем с ПОСЛЕДНЕГО
    совпадения (в открытом чате ищут недавнее), стрелка вверх ведёт к более
    старому, вниз — к более новому, Enter в поле — то же, что стрелка вверх.
    Индекс — в ленте совпадений, она в порядке ленты сообщений.
  */
  const [inChatPos, setInChatPos] = useState(-1);
  const goToHit = useCallback((pos: number) => {
    const hit = inChatHits[pos];
    if (!hit) return;
    setInChatPos(pos);
    // Совпадение может быть далеко за загруженной лентой — подгружаем окно вокруг него.
    void goToMessage(String(hit.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inChatHits]);
  // Новый набор совпадений (запрос или ответ сервера): становимся на последнее и показываем его.
  const hitsKey = inChatHits.map((h) => h.id).join(',');
  useEffect(() => {
    if (!inChatHits.length) { setInChatPos(-1); return; }
    goToHit(inChatHits.length - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inChatQuery, hitsKey]);
  // Лента дополнилась (пришло сообщение, подгрузили старое) — держимся за то же сообщение, а не за номер.
  useEffect(() => {
    if (inChatPos < 0 || inChatHits[inChatPos]) return;
    setInChatPos(inChatHits.length ? inChatHits.length - 1 : -1);
  }, [inChatHits, inChatPos]);
  // #1466 (14.12): в найденных сообщениях красим само искомое, текущее — ярче
  useEffect(() => {
    const q = inChatSearch ? inChatQuery.trim() : '';
    const raf = window.requestAnimationFrame(() => paintSearch(q.length >= 2 ? document.body : null, q));
    return () => window.cancelAnimationFrame(raf);
  }, [inChatSearch, inChatQuery, hitsKey, inChatPos, messages]);
  useEffect(() => () => paintSearch(null, ''), []);

  /*
    Список чатов — общий на приложение (lib/chats-feed, нагрузка 05.11): одновременные
    перечитывания склеиваются в один запрос, а новое сообщение правит список на месте.
  */
  useEffect(() => subscribeChats((l) => { setChats(l as unknown as Chat[]); setChatsLoaded(true); }), []);
  const reload = useCallback(
    () => loadChats().then(() => undefined).catch(() => undefined).finally(() => setChatsLoaded(true)),
    [],
  );

  /**
   * Добавление в ленту с защитой от дубля. Своё сообщение прилетает дважды:
   * событием по сокету (сервер рассылает всем участникам, включая автора) и ответом REST,
   * причём событие обычно приходит РАНЬШЕ ответа. Сверяем по id.
   */
  /**
   * Голосовое сообщение и запись экрана.
   *
   * Отправляются сразу по окончании записи: показывать превью аудио бессмысленно —
   * прослушать себя перед отправкой всё равно никто не станет, а лишний шаг убивает
   * весь смысл «быстрее, чем печатать».
   */
  /**
   * Запись не пропадает из-за упавшей отправки (ТЗ-9): в лифте сеть уходит ровно
   * когда нажали «отправить». Неотправленная запись остаётся в панели с «Повторить»
   * и «Отменить»; таймаут, отмена и повтор живут в хуке (#4635). Чат — тот, где начали запись.
   */
  // #4902 п. 14: «Ответить голосом» — голосовое при открытой полоске «ответ на…» уходит ответом
  const replyRef = useRef(replyTo);
  replyRef.current = replyTo;
  const clip = useClipRecorder((blob, kind, chatId, signal, progress) => {
    const r = kind === 'voice' ? replyRef.current : null;
    if (!r) return api.sendChatClip(chatId, blob, kind, signal, progress);
    return import('../lib/clip-upload')
      .then((x) => x.uploadClip(chatId, blob, kind, signal, progress, { toId: r.id, excerpt: r.excerpt }))
      .then((res) => { setReplyTo(null); return res; });
  });
  // #5030: микрофон как в Telegram — удерживать и говорить, отпустить — голосовое ушло, вверх — отмена
  const voiceHold = useHoldToTalk({
    start: () => (activeId ? clip.start('voice', activeId) : undefined),
    stop: clip.stop, cancel: clip.cancel, recording: clip.recording === 'voice',
  });
  const aiHold = useHoldToTalk({ start: aiVoice.start, stop: aiVoice.stop, cancel: aiVoice.cancel, recording: aiVoice.recording });
  const clipBusy = clip.sending || !!clip.failed;

  /** Закрепить чат сверху или снять: порядок личный, у каждого свои четыре. */
  const star = async (c: Chat) => {
    setChats((prev) => prev.map((x) => (String(x.id) === String(c.id) ? { ...x, favorite: !x.favorite } : x)));
    try { await api.toggleChatFavorite(String(c.id)); reload(); }
    catch { reload(); }
  };

  /**
   * «Пометить как непрочитанное» — с этого сообщения, как просил заказчик.
   *
   * Оно и всё после него снова новые. Открытый чат закрываем: он «читается» самим
   * фактом открытия — следующее сообщение или возврат во вкладку сняли бы пометку,
   * не успев её показать.
   */
  const markUnreadFrom = async (m: Message) => {
    if (!activeId) return;
    const chatId = activeId;
    // #5464: счётчик в списке — сразу, не после ответа сервера и перезагрузки списка
    const idx = messages.findIndex((x) => String(x.id) === String(m.id));
    const count = idx < 0 ? 1 : messages.slice(idx).filter((x) => String(x.author_id ?? '') !== String(user?.id ?? '')).length || 1;
    setChats((prev) => prev.map((c) => (String(c.id) === String(chatId) ? { ...c, unread: count, markedUnread: true } : c)));
    setActiveId(null); setMessages([]); setThread(null);
    try { await api.markUnreadFromMessage(chatId, String(m.id)); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось пометить'); }
    finally { reload(); notifyChatsChanged(); }
  };

  /**
   * #4843: весь чат — непрочитанным прямо из списка, как в Telegram; повторно — прочитанным.
   * Открытый чат закрываем по той же причине, что и выше: открытие само снимает пометку.
   */
  const toggleUnreadFromList = async (c: Chat) => {
    const id = String(c.id);
    const unread = Number(c.unread) > 0 || !!c.markedUnread;
    if (!unread && id === String(activeId)) { setActiveId(null); setMessages([]); setThread(null); }
    setChats((prev) => prev.map((x) => (String(x.id) === id ? { ...x, markedUnread: !unread, unread: unread ? 0 : x.unread } : x)));
    try { await (unread ? api.markChatRead(id) : api.markChatUnread(id)); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось пометить'); }
    finally { reload(); notifyChatsChanged(); }
  };

  /** Чат с собой: открывается один и тот же, сколько ни нажимай. */
  const openNotes = async () => {
    try {
      const chat = await api.openSelfChat();
      await reload();
      openChat(String(chat.id));
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось открыть заметки'); }
  };

  const loadChannels = useCallback(() => {
    api.listChannels().then(setChannelList).catch(() => undefined);
  }, []);
  // каналы, куда ещё не вступил, — в перечне меню «Создать» (#4602)
  useEffect(() => { loadChannels(); }, [loadChannels]);

  const join = async (chatId: string) => {
    try {
      await api.joinChannel(chatId);
      await reload();
      setView('chat');
      openChat(String(chatId));
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось вступить'); }
  };

  /*
    Всплывающие набор реакций и меню закрываются кликом мимо.

    Без этого они висят открытыми, пока не нажмёшь ту же кнопку, — и человек, кликнув
    по другому сообщению, получает два открытых меню сразу.
  */

  const loadInbox = useCallback(() => { api.chatInbox().then(setInbox).catch(() => undefined); }, []);
  const loadSaved = useCallback(() => {
    api.listSavedMessages().then((rows) => {
      setSaved(rows);
      setSavedIds(new Set(rows.map((r: any) => String(r.id))));
    }).catch(() => undefined);
  }, []);

  const loadPinned = useCallback((chatId: string) => {
    api.chatPinned(chatId).then(setPinned).catch(() => undefined);
  }, []);

  const loadThreads = useCallback(
    () => api.myThreads().then(setThreads).catch(() => undefined),
    [],
  );

  const goToLatestRef = useRef<() => Promise<void>>(async () => undefined);
  /*
    #4900: стоим в окне вокруг старого сообщения (перешли по цитате или закрепу) — подшить
    новое в конец окна значит показать разговор с дырой: «вчера 11:30» → «сегодня 09:37», а
    всё между ними вырезано. Своё сообщение — повод вернуться к живой ленте целиком;
    чужое — только счётчик на «вниз».
  */
  const appendMessage = useCallback((m: Message, own = false) => {
    if (hasNewerRef.current) {
      if (own) void goToLatestRef.current(); else setMissed((n) => n + 1);
      return;
    }
    setMessages((prev) => (prev.some((x) => String(x.id) === String(m.id)) ? prev : [...prev, m]));
  }, []);

  useEffect(() => {
    reload();
    api.listUsers().then(setUsers).catch(() => undefined);
    void loadThreads(); // счётчик веток нужен сразу, а не после захода в раздел
    loadInbox();
    loadSaved();
  }, [reload, loadThreads, loadInbox, loadSaved]);

  const resyncRef = useChatResync();
  // Новые сообщения приходят по тому же сокету, что и события досок.
  useEffect(() => {
    const socket = getSocket();
    const onMessage = (p: { chatId: string; message: Message }) => {
      if (String(p.chatId) === String(activeId)) {
        const rootId = p.message.thread_root_id ? String(p.message.thread_root_id) : null;
        // Ответ из ветки в общую ленту не попадает — ради этого треды и заводились.
        // Но счётчик «N ответов» на корневом сообщении обязан вырасти сразу.
        if (rootId) {
          // Своё сообщение уже посчитано при отправке — по длине ветки, а не
          // прибавлением. Прибавить ещё раз значит показать «2 ответа» там, где один.
          const mine = String(p.message.author_id) === String(user?.id);
          if (!mine) {
            setMessages((prev) => prev.map((m) => (String(m.id) === rootId
              ? { ...m, reply_count: (m.reply_count ?? 0) + 1, last_reply_at: p.message.created_at }
              : m)));
          }
          setThread((prev) => (prev && prev.rootId === rootId
            ? { ...prev, messages: prev.messages.some((x) => String(x.id) === String(p.message.id))
              ? prev.messages : [...prev.messages, p.message] }
            : prev));
        } else if (hasNewerRef.current) {
          /*
            Мы стоим в окне вокруг старого сообщения: между ним и новой репликой есть
            неподгруженные. Подшить её прямо сюда — значит показать разговор с дырой,
            поэтому только считаем пропущенное; «вниз» вернёт к живой ленте целиком.
          */
          setMissed((n) => n + 1);
        } else {
          appendMessage(p.message);
        }
        /*
          Открытый чат = прочитано, но ТОЛЬКО когда вкладка на виду.

          Отметку ждём и лишь потом перечитываем список: раньше `reload()` уходил
          одновременно с отметкой и возвращал старый счётчик — единица висела на
          чате, пока по нему не щёлкнешь ещё раз. Ровно на это и жаловались.
        */
        if (!document.hidden && onScreen()) {
          api.markChatReadAuto(p.chatId)
            .then((r) => { if (r.read) markChatReadLocal(String(p.chatId)); else void reload(); loadInbox(); notifyChatsChanged(); })
            .catch(() => reload());
          if (p.message?.thread_root_id || view === 'threads') void loadThreads();
          return;
        }
      }
      // строку списка (превью, счётчик, порядок) уже поправил общий список — без запроса
      /*
        Ветки пересчитываем ВСЕГДА, а не только на открытом разделе «Треды».

        Заказчик: «треды не появляются сразу после отправки сообщения и требуют
        перезагрузки». Ветка рождается первым ответом, и её счётчик висит в меню —
        значит, знать о ней надо независимо от того, какой раздел сейчас открыт.
      */
      if (p.message?.thread_root_id || view === 'threads') void loadThreads();
    };
    const onDeleted = (p: { chatId: string; messageId: string }) => {
      if (String(p.chatId) !== String(activeId)) return;
      const gone = (list: Message[]) => list.filter((m) => String(m.id) !== String(p.messageId));
      setMessages(gone);
      setThread((prev) => (prev ? { ...prev, messages: gone(prev.messages) } : prev));
    };
    // нас убрали из группы — чат должен исчезнуть, а не висеть открытым с ошибками
    const onRemoved = (p: { chatId: string }) => {
      if (String(p.chatId) === String(activeId)) { setActiveId(null); setMessages([]); }
      reload();
    };
    // закрепление видят все: шапка чата должна измениться сразу у обоих
    const onPinned = (p: { chatId: string }) => {
      if (String(p.chatId) === String(activeId)) loadPinned(String(p.chatId));
    };
    /*
      Напоминание вернулось. Показываем всплывашкой и ведём к самому сообщению:
      напоминание без перехода к тому, о чём оно, — половина дела.
    */
    const onReminder = (p: { chatId: string; messageId: string; author: string | null; body: string }) => {
      showToast({
        title: `Напоминание${p.author ? ` · ${p.author}` : ''}`,
        body: p.body,
        chatId: String(p.chatId),
        section: 'chat',
      });
    };
    // позвали по имени — это адресовано лично, и узнавать об этом надо сразу
    const onMention = (p: { body: string }) => {
      showToast({ title: 'Вас упомянули', body: p.body, section: 'chat' });
      loadInbox();
    };
    // задачу по сообщению завёл кто-то другой — отметка должна появиться и у нас,
    // иначе по той же фразе заведут вторую
    // расшифровка голосового готова (палочка или фоном после отправки, #4643): текст встаёт вместо подписи
    const onTranscript = (p: { chatId: string; messageId: string; transcript: string | null; status?: string; body?: string; error?: string }) => {
      if (String(p.chatId) !== String(activeId)) return;
      setMessages((prev) => prev.map((m) => (String(m.id) === String(p.messageId)
        ? { ...m, transcript: p.transcript ?? m.transcript, transcript_status: p.status ?? 'ready', transcript_error: p.error ?? null, body: p.body ?? m.body } : m)));
    };
    const onTaskLinked = (p: { chatId: string; messageId: string; taskId: string; title: string; projectId?: string }) => {
      if (String(p.chatId) !== String(activeId)) return;
      setMessages((prev) => prev.map((m) => (String(m.id) === String(p.messageId)
        ? { ...m, task_id: String(p.taskId), task_title: p.title, task_project_id: p.projectId ?? null } : m)));
    };
    /*
      Собеседник открыл чат — наши сообщения прочитаны.

      Отмечаем вторую галочку сразу: без этого она появлялась только после
      перезагрузки переписки, и «прочитано» узнавалось с опозданием на час.
    */
    /*
      Черновик задачи изменился: разбор закончился, автор ответил о проекте, черновик
      отменили. Готовые и отменённые из списка убираем — строка под сообщением нужна,
      только пока что-то происходит.
    */
    const onTaskDraft = (d: MessageTaskDraft) => {
      if (String(d.chatId) !== String(activeId)) return;
      setTaskDrafts((prev) => {
        const next = { ...prev };
        if (['created', 'cancelled', 'failed'].includes(d.status)) delete next[String(d.messageId)];
        else next[String(d.messageId)] = d;
        return next;
      });
    };
    /*
      #5063 (30.11): в группе после первого же «прочитал» галочки показывали «5/5», хотя список
      «Прочитали» честно говорил «2». Правило ниже писалось для лички (один собеседник) и ставило
      счётчик равным числу всех участников. В группе перечитываем счётчики с сервера — тем же
      запросом, что и при открытии чата; в личке мгновенно, как раньше.
    */
    let readTimer: number | null = null;
    const onRead = (p: { chatId: string; at: string }) => {
      if (String(p.chatId) !== String(activeId)) return;
      const at = new Date(p.at).getTime();
      setMessages((prev) => prev.map((m) => (
        String(m.author_id) === String(user?.id) && new Date(m.created_at).getTime() <= at && (m.others ?? 1) <= 1
          ? { ...m, read_by: Math.max(m.read_by ?? 0, m.others ?? 1) }
          : m
      )));
      if (readTimer) window.clearTimeout(readTimer);
      const chatId = String(activeId);
      readTimer = window.setTimeout(() => {
        readTimer = null;
        api.chatMessagesPeek(chatId).then((list) => {
          const fresh = new Map(list.map((x) => [String(x.id), x]));
          setMessages((prev) => prev.map((m) => {
            const f = fresh.get(String(m.id));
            return f && (f.read_by !== m.read_by || f.others !== m.others) ? { ...m, read_by: f.read_by, others: f.others } : m;
          }));
        }).catch(() => undefined);
      }, 400);
    };
    socket.on('chat.read', onRead);
    const stopReadTimer = () => { if (readTimer) { window.clearTimeout(readTimer); readTimer = null; } };
    window.addEventListener('beforeunload', stopReadTimer);
    // сообщение поправили в другой вкладке или у собеседника
    const onEdited = (p: { chatId: string; messageId: string; body: string }) => {
      if (String(p.chatId) !== String(activeId)) return;
      const edited = (list: Message[]) => list.map((m) => (String(m.id) === String(p.messageId)
        ? { ...m, body: p.body, edited_at: new Date().toISOString() } : m));
      setMessages(edited);
      setThread((prev) => (prev ? { ...prev, messages: edited(prev.messages) } : prev));
    };
    socket.on('chat.message_edited', onEdited);
    // #4933: автор убрал / вернул карточку ссылки — у всех сразу
    const onCards = (p: { chatId: string; messageId: string; hidden: boolean }) => {
      if (String(p.chatId) !== String(activeId)) return;
      const upd = (list: Message[]) => list.map((m) => (String(m.id) === String(p.messageId) ? { ...m, cards_hidden: p.hidden } : m));
      setMessages(upd);
      setThread((prev) => (prev ? { ...prev, messages: upd(prev.messages) } : prev));
    };
    socket.on('chat.message.cards', onCards);
    socket.on('chat.task_linked', onTaskLinked);
    socket.on('chat.message.transcript', onTranscript);
    socket.on('chat.reminder', onReminder);
    socket.on('chat.mention', onMention);
    socket.on('chat.pinned', onPinned);
    socket.on('chat.task_draft', onTaskDraft);
    // «печатает…»: состояние на три секунды, продлевается каждым событием
    const onTyping = (p: { chatId: string; userId: string; name: string }) => {
      if (String(p.chatId) !== String(activeId) || String(p.userId) === String(user?.id)) return;
      setTyping((prev) => ({ ...prev, [String(p.userId)]: { name: p.name, until: Date.now() + 3000 } }));
    };
    socket.on('chat.typing', onTyping);
    socket.on('chat.message', onMessage);
    socket.on('chat.message_deleted', onDeleted);
    socket.on('chat.created', reload);
    socket.on('chat.removed', onRemoved);
    /*
      Соединение восстановилось — догоняем пропущенное.

      Пока сокет лежал (сеть моргнула, вкладка спала, прокси разорвал соединение),
      события шли мимо: их никто не повторит. Человек видел переписку такой, какой
      она была в момент обрыва, — и ветки «появлялись только после перезагрузки».
      Перезагрузка помогала не потому, что данные не сохранились, а потому, что
      это был единственный способ перечитать их.

      Перечитываем то, что сейчас на экране: список чатов, открытую переписку,
      открытую ветку и счётчики. Дёшево и ровно в тот момент, когда нужно.
    */
    // догнали пропущенное, а чат на глазах — он прочитан; помеченный вручную сервер не тронет (#5503)
    const readOpen = (id: string) => {
      if (document.hidden || !onScreen() || activeIdRef.current !== id) return;
      api.markChatReadAuto(id).then((r) => { if (r.read) { markChatReadLocal(id); notifyChatsChanged(); } }).catch(() => undefined);
    };
    const onReconnect = () => {
      reload();
      void loadThreads();
      loadInbox();
      if (activeId) {
        // хвост поверх экрана без дублей; ответ про уже закрытый чат — мимо (#4634)
        api.chatMessagesPeek(activeId).then((list) => {
          readOpen(String(activeId));
          if (resyncRef.current === onReconnect && !hasNewerRef.current) setMessages((prev) => mergeTail(prev, list));
        }).catch(() => undefined);
        // через ссылку, а не через замыкание: ветку могли открыть уже после того,
        // как этот обработчик повесили, и тогда в замыкании лежит пустота
        const open = threadRef.current;
        if (open) void refreshThread(open.rootId).catch(() => undefined);
      }
    };
    socket.on('connect', onReconnect);
    resyncRef.current = onReconnect;
    // Догнали пропущенное после разрыва (delta-sync) или ушла офлайн-очередь —
    // перечитываем открытую переписку, только если изменения касаются её.
    const onSync = (e: Event) => {
      const d = (e as CustomEvent<SyncDetail>).detail;
      if (d.reset) { onReconnect(); return; }
      if (activeId && syncTouches(d, { type: 'chat_message', parentId: activeId })) {
        api.chatMessagesPeek(activeId).then((list) => { setMessages(list); readOpen(String(activeId)); }).catch(() => undefined);
        reload();
      }
    };
    const onFlushed = () => {
      if (activeId) api.chatMessagesPeek(activeId).then(setMessages).catch(() => undefined);
      reload();
    };
    window.addEventListener(SYNC_EVENT, onSync);
    window.addEventListener(OFFLINE_FLUSHED_EVENT, onFlushed);
    return () => {
      window.removeEventListener(SYNC_EVENT, onSync);
      window.removeEventListener(OFFLINE_FLUSHED_EVENT, onFlushed);
      socket.off('chat.typing', onTyping);
      socket.off('connect', onReconnect);
      socket.off('chat.read', onRead);
      socket.off('chat.message_edited', onEdited);
      socket.off('chat.task_linked', onTaskLinked);
      socket.off('chat.message.transcript', onTranscript);
      socket.off('chat.message.cards', onCards);
      socket.off('chat.reminder', onReminder);
      socket.off('chat.mention', onMention);
      socket.off('chat.pinned', onPinned);
      socket.off('chat.task_draft', onTaskDraft);
      socket.off('chat.message', onMessage);
      socket.off('chat.message_deleted', onDeleted);
      socket.off('chat.created', reload);
      socket.off('chat.removed', onRemoved);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, reload, appendMessage, view, loadPinned, loadInbox]);

  // Ищем с задержкой: запрос на каждую букву кладёт базу и мигает списком.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setFound([]); setSearching(false); return; }
    setSearching(true);
    const t = setTimeout(() => {
      api.searchChatMessages(q)
        .then((r) => setFound(r.items))
        .catch(() => setFound([]))
        .finally(() => setSearching(false));
    }, 350);
    return () => clearTimeout(t);
  }, [query]);

  /** Что отложено в этом чате: список нужен и чтобы отменить, и чтобы не забыть. */
  const loadScheduled = useCallback((chatId: string) => {
    api.listScheduled(chatId).then((r) => setScheduled(r.items)).catch(() => setScheduled([]));
  }, []);

  const openChat = useCallback(async (id: string, opts: { keepFeed?: boolean; auto?: boolean } = {}) => {
    /*
      #4794: «затуп на доли секунды» при переключении чатов — лента каждый раз
      очищалась и ждала сервера. Теперь последняя виденная лента этого чата встаёт
      сразу, а свежая подменяет её, когда придёт; без памяти — как раньше, со скелетом.
    */
    const seen = feedCache.get(id);
    /*
      #5177: открываем чат ради перехода к сообщению — ленту ставит переход (окно вокруг
      сообщения). Хвост переписки приходил позже и затирал окно: лента уезжала вниз.
    */
    const keepFeed = !!opts.keepFeed;
    if (jumpingTo.current && jumpingTo.current.chatId !== id) jumpingTo.current = null; // ушли в другой чат
    setActiveId(id); setErr(''); setView('chat');
    /*
      #4681 (10.12, 11.12): вернулся в чат — лента стояла высоко, а на стрелке «вниз» горело
      28 или 45 «новых». Память ленты подменялась свежей, разница считалась пропущенным, а
      признак «внизу» оставался от прежнего чата. Открытие чата — всегда низ и ноль на стрелке.
    */
    if (!keepFeed) {
      atBottomRef.current = true; pinnedRef.current = true; setAtBottom(true); setMissed(0); freshFeed.current = true;
      setMessages(seen ?? []); setMsgLoading(!seen); markWindow(false);
    }
    const unreadBefore = chatsRef.current.find((c) => String(c.id) === String(id))?.unread ?? 0;
    /*
      #5464: открыл чат — он прочитан сразу. Раньше счётчик и точка «помечен непрочитанным»
      в списке висели пару секунд, пока сервер отвечал лентой и список перезагружался.
    */
    /*
      #5503: чат открылся сам (вкладку перезагрузили или разбудили) — это не «человек открыл»:
      помеченный вручную непрочитанным таким и остаётся, остальные читаются как обычно.
    */
    const keepMark = !!opts.auto && !!chatsRef.current.find((c) => String(c.id) === String(id))?.markedUnread;
    if (!keepMark) {
      setChats((prev) => prev.map((c) => (String(c.id) === String(id) && (Number(c.unread) > 0 || c.markedUnread) ? { ...c, unread: 0, markedUnread: false } : c)));
      markChatReadLocal(String(id));
    }
    try {
      // чтение помечается на сервере этим же запросом; открылся сам — отметку решает read?auto=1
      const list = await (opts.auto ? api.chatMessagesPeek(id) : api.openChatMessages(id));
      if (opts.auto) await api.markChatReadAuto(id).catch(() => undefined);
      // пока шёл ответ, человек ушёл в другой чат — чужая лента ему не нужна
      if (activeIdRef.current !== id) return;
      const j = jumpingTo.current;
      if (!keepFeed && !(j && j.chatId === id && Date.now() < j.until)) {
        // свежая лента вместо памяти — не «новые сообщения»: стоим внизу, если человек ещё не отмотал
        if (atBottomRef.current) freshFeed.current = true;
        setMessages(list);
        setHasOlder(list.length >= 50); // страница полная — значит, выше ещё есть
        markWindow(false);              // это хвост переписки: ниже ничего нет
        setUnreadFrom(firstUnreadId(list, unreadBefore, user?.id));
      }
      loadPinned(id);
      // Незавершённые черновики задач: по ним рисуются строки под сообщениями.
      api.openTaskDrafts(id)
        .then((r) => setTaskDrafts(Object.fromEntries(r.items.map((d: any) => [String(d.messageId), d]))))
        .catch(() => setTaskDrafts({}));
      loadScheduled(id); // что я отложил в этот чат — видно сразу, а не после отправки
      // Шапка чата проекта должна отвечать «что это за чат» без похода в карточку проекта.
      api.chatContext(id).then(setCtx).catch(() => setCtx(null));
      reload();
      loadInbox(); // прочитанное в чате гаснет и во «Входящих» (#1538)
      notifyChatsChanged(); // счётчик в шапке должен упасть сразу
    } catch (e) { if (activeIdRef.current === id) setErr(e instanceof ApiError ? e.message : 'Не удалось открыть чат'); }
    finally { if (activeIdRef.current === id) setMsgLoading(false); }
  }, [reload, loadPinned, loadScheduled, loadInbox, user?.id]);

  /*
    Вернулись во вкладку с открытым чатом — значит прочитали.

    Пока вкладка была в фоне, сообщения приходили и оставались непрочитанными
    намеренно: смотреть в другую вкладку не значит читать. А вот возвращение —
    значит, и висящая единица на открытом чате раздражает больше всего.
  */
  useEffect(() => {
    if (!activeId) return;
    const onBack = () => {
      if (document.hidden || !onScreen()) return;
      // #5503: вкладка с этим чатом просто получила фокус — ручную пометку «непрочитанное» не снимаем
      api.markChatReadAuto(activeId)
        .then(() => { reload(); loadInbox(); notifyChatsChanged(); })
        .catch(() => undefined);
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [activeId, reload, loadInbox]);

  /** Приложению уже сказали, какой чат открыт. */
  const toldActive = useRef(false);
  // пришли из уведомления — открываем названный чат, а не последний.
  // `anthill` — не чат в базе, а ИИ-помощник: у него свой экран (ТЗ-6).
  useEffect(() => {
    if (!initialChatId) return;
    if (String(initialChatId) === 'anthill') { setActiveId(null); setMessages([]); setView('anthill'); return; }
    const cid = String(initialChatId);
    void openChat(cid, { keepFeed: peekChatJump(cid) || jumpActive(cid), auto: !personActed() }).then(() => {
      // Ветку открываем после чата: её лента живёт внутри него.
      if (initialThreadId) void openThread(String(initialThreadId), String(initialChatId));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialChatId, initialThreadId, openChat]);

  useEffect(() => {
    // Открыт QEVO Bot — адрес /chat/anthill: по нему вкладка «Секретарь» знает, что она
    // активна, и ссылку на бота можно переслать (ТЗ-18).
    const now = view === 'anthill' ? 'anthill' : activeId;
    /*
      #5661: названный в адресе чат ещё открывается — «ничего не открыто» пока не говорим: адрес
      сбрасывался на /chat, и номер напоминания, ветки или сообщения терялся.
    */
    if (!now && !toldActive.current && initialChatId) return;
    toldActive.current = true;
    onActiveChat?.(now);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, view, onActiveChat]);
  useEffect(() => () => onActiveChat?.(null), [onActiveChat]); // ушли из раздела — уведомления снова нужны

  /*
    #5763: на телефоне список и содержимое не помещаются рядом. Раздел («Входящие», «Ветки»,
    «Сохранённое», «Каналы») кладёт в историю свою запись — «Назад» телефона возвращает к списку,
    а не уводит из чатов. Кнопка «‹» в шапке раздела делает то же самое.
  */
  const sectionLayer = useRef(false);
  const showList = useCallback(() => {
    sectionLayer.current = false;
    setView('chat'); setActiveId(null); setMessages([]); setThread(null);
  }, []);
  const inSection = view !== 'chat' && view !== 'anthill';
  useEffect(() => {
    if (!inSection || sectionLayer.current || !window.matchMedia('(max-width: 900px)').matches) return;
    window.history.pushState({ chatSection: true }, '');
    sectionLayer.current = true;
  }, [inSection]);
  useEffect(() => {
    const onPop = () => {
      const here = (window.history.state as { chatSection?: boolean } | null)?.chatSection;
      if (sectionLayer.current && !here && window.location.pathname === '/chat') showList();
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('qevo:chat-list', showList);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('qevo:chat-list', showList); };
  }, [showList]);
  const sectionBack = (
    <button type="button" className="ui-btn ui-btn-outline ui-btn-sm chat-back" title="К списку чатов" aria-label="К списку чатов"
      onClick={() => ((window.history.state as { chatSection?: boolean } | null)?.chatSection ? window.history.back() : showList())}>
      <Icon name="chevron-left" size={18} />
    </button>
  );

  /**
   * Скриншот из буфера — как в мессенджерах: Ctrl+V, и картинка в переписке.
   *
   * Слушаем всё окно, а не поле ввода: снимок делают, возвращаются в чат и жмут
   * Ctrl+V, не целясь курсором в строку сообщения. Вставку текста это не задевает —
   * реагируем, только если в буфере действительно файл-картинка.
   */
  useEffect(() => {
    if (!activeId) return;
    const onPaste = (e: ClipboardEvent) => {
      // Все картинки из буфера, а не первая: вставляют и по нескольку снимков сразу.
      const images = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (!images.length) return;
      // Поверх переписки открыли задачу или окно — снимок нужен ИМ, а не нам (задача #1367).
      if (!pasteBelongsHere(feedRef.current)) return;
      // Вставили в чужое поле ввода (описание, поиск) — там своя обработка, не мешаем.
      // Поле ветки — не чужое (#1556: снимок, вставленный в ответ ветки, молча пропадал).
      const inThread = !!threadPaneRef.current && e.target instanceof Node && threadPaneRef.current.contains(e.target);
      if (!inThread && pasteInForeignField(e.target, chatPaneRef.current)) return;
      e.preventDefault();
      // Открыта ветка — вставляем в НЕЁ: человек смотрит туда, туда и кладём.
      if (thread) { attachToThread(images); return; }
      void attach(images);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, thread]);

  // #5228: плашки Ловца — при открытии чата и по событиям (новая плашка, принята, скрыта, источник удалён)
  // #5316: Ловец включён в пространстве — старая строка-подсказка о поручении не нужна
  const [catcherOn, setCatcherOn] = useState(false);
  const loadCatcher = useCallback((chatId: string | null) => {
    if (!chatId) { setCatcher([]); return; }
    catcherApi.list(chatId).then((r) => { if (activeIdRef.current === chatId) { setCatcher(r.items); setCatcherOn(!!r.enabled); } }).catch(() => setCatcher([]));
  }, []);
  useEffect(() => {
    loadCatcher(activeId);
    if (!activeId) return undefined;
    const socket = getSocket();
    const on = (p: { chatId?: string }) => { if (String(p?.chatId) === String(activeIdRef.current)) loadCatcher(String(activeIdRef.current)); };
    for (const ev of ['catcher.card', 'catcher.done', 'catcher.gone']) socket.on(ev, on);
    return () => { for (const ev of ['catcher.card', 'catcher.done', 'catcher.gone']) socket.off(ev, on); };
  }, [activeId, loadCatcher]);
  const catcherBy = useMemo(() => {
    const m = new Map<string, CatcherCard[]>();
    for (const c of catcher) m.set(c.messageId, [...(m.get(c.messageId) ?? []), c]);
    return m;
  }, [catcher]);

  // сменили чат — недоотправленное вложение к новому собеседнику отношения не имеет
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => clearPending, [activeId]);

  /*
    Куда смотреть после новой реплики.

    Внизу — доматываем до низа (читают последнее). Выше — НЕ трогаем прокрутку:
    человек читает старое, и уезжающая из-под пальца лента — худшее, что можно
    сделать. Пропущенное считаем, чтобы показать его числом на кнопке.
  */
  const lastCount = useRef(0);
  useEffect(() => {
    if (keepScroll.current) { keepScroll.current = false; lastCount.current = messages.length; return; }
    if (freshFeed.current) {
      freshFeed.current = false;
      lastCount.current = messages.length;
      const f = feedRef.current;
      if (f) f.scrollTop = f.scrollHeight;
      atBottomRef.current = true; pinnedRef.current = true;
      return;
    }
    const el = feedRef.current;
    const grew = messages.length - lastCount.current;
    lastCount.current = messages.length;
    if (!el) return;
    // новое сообщение внизу — показываем, если человек у низа; обновление на месте — только прижатому
    if (atBottomRef.current && (grew > 0 || pinnedRef.current)) { el.scrollTop = el.scrollHeight; pinnedRef.current = true; return; }
    if (grew > 0) setMissed((n) => n + grew);
  }, [messages]);

  // #5352: временная копия отправляемого тоже видна сразу; ушла — встаём на настоящее сообщение
  useEffect(() => {
    const el = feedRef.current;
    if (el && following.current > 0 && !hasNewerRef.current) el.scrollTop = el.scrollHeight;
  }, [outbox]);

  /** Докрутили до верха — подшиваем страницу старше, не сдвигая то, что перед глазами. */
  const loadOlder = async () => {
    // Во время перехода к сообщению край ленты трогать нельзя: см. `jumping`.
    if (!activeId || olderBusy || !hasOlder || !messages.length || jumping.current) return;
    const el = feedRef.current;
    const before = el?.scrollHeight ?? 0;
    setOlderBusy(true);
    try {
      const older = await api.chatMessages(activeId, String(messages[0].id));
      if (older.length < 50) setHasOlder(false);
      if (older.length) {
        keepScroll.current = true;
        setMessages((prev) => [...older, ...prev]);
        requestAnimationFrame(() => { if (el) el.scrollTop += el.scrollHeight - before; });
      }
    } catch { /* следующая прокрутка попробует снова */ }
    finally { setOlderBusy(false); }
  };
  /**
   * «В текст» у голосового (#4903). Раньше ответ сервера не использовался, а текст ждали
   * только событием — пока оно шло, на экране висело «Расшифровываю…», и помогало лишь
   * второе нажатие. Теперь готовый текст встаёт сразу из ответа, а пока идёт — спрашиваем
   * статус раз в 3 секунды (до 2 минут), не надеясь на одно событие.
   *
   * #5207: расшифровка упала — останавливаемся и говорим почему. Раньше следующий опрос
   * запускал её заново, и «Расшифровываю…» мигало, пока не кончались две минуты.
   */
  const transcribeVoice = async (chatId: string, messageId: string) => {
    const put = (r: { status: string | null; transcript: string | null; body?: string }) => setMessages((list) => list.map((x) => (String(x.id) === messageId
      ? { ...x, transcript_status: r.status, transcript: r.transcript ?? x.transcript, body: r.body ?? x.body } : x)));
    put({ status: 'running', transcript: null });
    try {
      for (let i = 0; i < 40; i++) {
        if (i > 0) {
          await new Promise((res) => window.setTimeout(res, 3000));
          if (activeIdRef.current !== chatId) return;
          // событие могло прийти раньше ответа — тогда итог уже на экране
          const shown = messagesRef.current.find((x) => String(x.id) === messageId);
          if (shown?.transcript_status === 'ready' && shown.transcript) return;
          if (shown?.transcript_status === 'failed') {
            showToast({ kind: 'info', title: 'Не расшифровалось', body: shown.transcript_error || 'Попробуйте ещё раз' });
            return;
          }
        }
        const r = await api.transcribeChatVoice(chatId, messageId);
        if (r.status !== 'running') {
          put(r);
          if (r.status === 'failed') showToast({ kind: 'info', title: 'Не расшифровалось', body: 'Попробуйте ещё раз чуть позже' });
          return;
        }
      }
    } catch (e) {
      put({ status: null, transcript: null });
      showToast({ kind: 'info', title: 'Не расшифровалось', body: e instanceof ApiError ? e.message : 'Попробуйте ещё раз' });
    }
  };
  /** Докрутили до низа окна — подшиваем страницу ниже; кончились — лента снова живая. */
  const loadNewer = async () => {
    if (!activeId || newerBusy || !hasNewer || !messages.length) return;
    setNewerBusy(true);
    try {
      const newer = await api.chatMessages(activeId, undefined, String(messages[messages.length - 1].id));
      if (newer.length < 50) markWindow(false);
      if (newer.length) {
        keepScroll.current = true;         // низ не приклеиваем: человек читает здесь
        setMessages((prev) => [...prev, ...newer]);
      }
    } catch { /* следующая прокрутка попробует снова */ }
    finally { setNewerBusy(false); }
  };

  // …кроме случая, когда есть непрочитанное: тогда — к черте, чтобы читать с неё,
  // а не мотать вверх в поисках, откуда начинается новое
  /*
    К черте — ОДИН раз на её появление.

    Раньше прыжок к черте повторялся при каждом изменении ленты: человек жал «вниз» —
    подгружался хвост, или листал вверх — подшивались старые, или приходило новое — и
    лента снова уезжала к черте посреди разговора. Отсюда жалоба «стрелка вниз не
    доводит до сегодняшних сообщений».
  */
  const unreadShown = useRef<string | null>(null);
  /*
    #4681: к черте прыгаем ТОЛЬКО сразу после открытия чата. Раньше, если черта не успевала
    отрисоваться за 30 мс, прыжок «ждал следующего обновления ленты» — им оказывалось
    новое сообщение минут через пять, когда человек уже читал историю выше, и ленту
    выбрасывало вниз к черте. Теперь черту ищем несколько кадров подряд в первые секунды,
    а не нашли или человек уже листает сам — прыжок отменяется насовсем.
  */
  const openedAt = useRef(0);
  const userScrolled = useRef(false);
  useEffect(() => { openedAt.current = Date.now(); userScrolled.current = false; }, [activeId]);
  useEffect(() => {
    if (!unreadFrom) { unreadShown.current = null; return; }
    if (unreadShown.current === String(unreadFrom)) return;
    let raf = 0;
    const tryJump = (tries: number) => {
      if (Date.now() - openedAt.current > 3000 || userScrolled.current) { unreadShown.current = String(unreadFrom); return; }
      // Идёт переход к сообщению — черта подождёт: иначе два разных места спорят за ленту.
      const line = jumping.current ? null : feedRef.current?.querySelector('.chat-unread-line');
      if (!line) { if (tries > 0) raf = requestAnimationFrame(() => tryJump(tries - 1)); return; }
      line.scrollIntoView({ block: 'center' });
      unreadShown.current = String(unreadFrom);
    };
    const t = window.setTimeout(() => tryJump(60), 30);
    return () => { window.clearTimeout(t); cancelAnimationFrame(raf); };
  }, [unreadFrom, messages.length]);

  /**
   * Отправка.
   *
   * Одно действие на оба случая: есть вложение — уходит файл с подписью, нет —
   * обычное сообщение. Иначе человеку приходится помнить, какой кнопкой отправлять
   * картинку, а какой текст.
   */
  const send = async () => {
    const text = draft.trim();
    if (!activeId || (!text && !pending.length)) return;
    setUnreadFrom(null); // ответил — значит, дочитал: черта больше не нужна
    const files = pending.map((p) => p.file);
    setDraft('');
    clearDraft(`chat:${activeId}`);
    clearPending();
    const outKey = Date.now() + Math.random();
    setOutbox((o) => [...o, { key: outKey, text, files: files.length }]);
    atBottomRef.current = true; pinnedRef.current = true;
    following.current += 1;
    try {
      // «@AI» — обращение к помощнику, а не к человеку: ответ придёт в этот же чат
      // и его увидят все, кто в разговоре.
      if (!files.length && callsBot(text)) {
        setAiBusy(true);
        // вопрос боту — до 2000 знаков: длиннее — обрезаем, а не отказываем
        try { await api.askChatAi(activeId, withoutBotCall(text).slice(0, 2000)); }
        finally { setAiBusy(false); }
        return;
      }
      // Имя могли стереть после вставки — звать человека после этого не за что.
      const calls = stillMentioned(mentioned, text, mentionUsers);
      const reply = replyTo ? { toId: replyTo.id, excerpt: replyTo.excerpt } : undefined;
      // #4786: длинная подпись к файлу — первая часть с файлом, остальное следом;
      // #4676 (14.12): длинный текст без файла тоже делится на несколько сообщений, как раньше
      const [caption, ...rest] = splitMessage(text);
      let message = files.length
        ? await api.sendChatFile(activeId, files, caption, undefined, reply)
        : await api.sendChatMessage(activeId, caption, undefined, calls, reply);
      for (const piece of rest) message = await api.sendChatMessage(activeId, piece);
      setMentioned([]);
      setReplyTo(null);
      // Своё сообщение всегда доматываем: человек нажал «отправить» и ждёт его увидеть.
      atBottomRef.current = true; pinnedRef.current = true;
      appendMessage(message, true);
      reload();
    } catch (e) {
      // Сети нет — сообщение легло в очередь и висит в ленте с пометкой «ожидает сети»:
      // это не ошибка, набранное возвращать в поле не нужно.
      if (e instanceof ApiError && e.code === QUEUED) { setMentioned([]); setReplyTo(null); return; }
      setErr(e instanceof ApiError ? e.message : files.length ? 'Файл не отправлен' : 'Сообщение не отправлено');
      setDraft(text); // не теряем набранное
      if (files.length) void attach(files); // и вложения возвращаем в очередь — переснимать экран обидно
    } finally {
      setOutbox((o) => o.filter((x) => x.key !== outKey));
      // держим ещё мгновение: последняя отрисовка и её событие прокрутки приходят после ответа
      window.setTimeout(() => { following.current = Math.max(0, following.current - 1); }, 300);
    }
  };

  /**
   * Взять файл к отправке.
   *
   * Показываем его человеку и ждём — как в мессенджерах: скриншот вставляют, потом
   * подписывают, и только потом отправляют. Раньше файл улетал сразу по выбору, и
   * подписать его было нечем.
   *
   * Скриншот из буфера приходит без имени («image.png») — даём ему дату и время,
   * иначе в списке файлов копится десяток одинаковых.
   */
  /*
    Снимки ужимаются при выборе — см. lib/image-shrink.

    Десять фотографий с телефона — это полсотни мегабайт и минуты ожидания; после
    сжатия те же десять уходят за пару секунд и выглядят на экране так же.
  */
  const attach = async (file: File | File[]) => {
    const list = await shrinkAll(Array.isArray(file) ? file : [file]);
    const named = list.map((f) => (isAnonymousClipboardName(f.name) && f.type.startsWith('image/')
      ? new File([f], screenshotName(new Date(), f.type), { type: f.type })
      : f));
    // Десять — предел одного сообщения: дальше это уже архив, а не разговор.
    setPending((prev) => [
      ...prev,
      ...named.map((f) => ({ file: f, url: isImageName(f.name) ? URL.createObjectURL(f) : '' })),
    ].slice(0, 10));
  };


  /*
    Все картинки разговора по порядку — материал для галереи.

    Собираем из того, что уже загружено в ленту: листать можно ровно то, что человек
    мог увидеть. Не-картинки (документы, архивы) в галерею не берём — их открывают
    скачиванием.
  */
  const galleryOf = (list: typeof messages): LightboxItem[] => list.flatMap((m: any) => {
    const files = m.files?.length ? m.files : (m.file_id ? [{ fileId: String(m.file_id), name: m.file_name, mime: m.file_mime }] : []);
    return files
      .filter((f: any) => String(f.mime ?? '').startsWith('image/') || String(f.mime ?? '').startsWith('video/') || isImageName(String(f.name ?? '')))
      .map((f: any) => ({ fileId: String(f.fileId), name: String(f.name ?? 'файл'), mime: f.mime }));
  });

  /** Открыть просмотр с нужной картинки: индекс ищем по номеру файла. */
  const openPreview = (list: typeof messages, fileId: string) => {
    const items = galleryOf(list);
    const index = Math.max(0, items.findIndex((x) => x.fileId === String(fileId)));
    if (items.length) setPreview({ items, index });
  };

  const clearPending = () => setPending((prev) => {
    for (const p of prev) if (p.url) URL.revokeObjectURL(p.url);
    return [];
  });

  /** Убрать одно вложение из очереди: приложил лишнее — не отправлять же всё заново. */
  const dropPending = (idx: number) => setPending((prev) => {
    const gone = prev[idx];
    if (gone?.url) URL.revokeObjectURL(gone.url);
    return prev.filter((_, i) => i !== idx);
  });

  const react = async (messageId: string, emoji: string) => {
    if (!activeId) return;
    // Оптимистично: реакция должна ставиться мгновенно — в этом вся её ценность.
    const patch = (list: Message[]) => list.map((m) => {
      if (String(m.id) !== String(messageId)) return m;
      const next = [...(m.reactions ?? [])];
      const found = next.find((r) => r.emoji === emoji);
      if (found) {
        found.mine ? (found.count -= 1) : (found.count += 1);
        found.mine = !found.mine;
      } else next.push({ emoji, count: 1, mine: true });
      // #5167: не больше трёх эмодзи — новые вытесняют старые (сервер делает то же, порядок — по появлению)
      const alive = next.filter((r) => r.count > 0);
      return { ...m, reactions: alive.length > 3 ? alive.slice(alive.length - 3) : alive };
    });
    setMessages(patch);
    setThread((prev) => (prev ? { ...prev, messages: patch(prev.messages) } : prev));
    try { await api.reactToChatMessage(activeId, messageId, emoji); }
    catch { setMessages(await api.chatMessages(activeId)); }
  };

  const toggleSaved = async (m: Message) => {
    if (!activeId) return;
    const id = String(m.id);
    // Оптимистично: «сохранить» — жест на полсекунды, ждать ответа сети незачем.
    setSavedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
    try { await api.saveChatMessage(activeId, id); loadSaved(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); loadSaved(); }
  };

  const remind = async (messageId: string, at: Date) => {
    if (!activeId) return;
    setRemindFor(null);
    try {
      await api.remindAboutMessage(activeId, messageId, at.toISOString());
      showToast({ title: 'Напомню', body: `Вернусь к этому сообщению ${remindLabel(at)}`, section: 'chat' });
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось поставить напоминание'); }
  };

  const togglePin = async (m: Message) => {
    if (!activeId) return;
    const next = !m.pinned_at;
    try {
      await api.pinChatMessage(activeId, String(m.id), next);
      setMessages((prev) => prev.map((x) => (String(x.id) === String(m.id)
        ? { ...x, pinned_at: next ? new Date().toISOString() : null } : x)));
      loadPinned(activeId);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось закрепить'); }
  };

  /**
   * Переход по цитате — к исходному сообщению.
   *
   * Если оно уже в ленте, прыгаем сразу, без похода на сервер: мигание
   * перезагруженной ленты в ответ на нажатие выглядит как сбой. Если его в ленте
   * нет (разговор длинный, а цитата — из глубины), поднимаем окно вокруг него.
   */
  const goToQuoted = async (id: string, excerpt?: string | null) => {
    // Кусок цитаты подсвечиваем и там, где сообщение уже в ленте, и там, где его подгружаем.
    setQuoteMark(excerpt ? { id, text: excerpt } : null);
    window.setTimeout(() => setQuoteMark((cur) => (cur?.id === id ? null : cur)), 4000);
    if (inFeed(id)) { scrollToMessage(id); return; }
    if (activeId) await openFound({ chatId: String(activeId), messageId: id, threadRootId: null });
  };

  /**
   * Переход к закреплённому сообщению.
   *
   * Раньше здесь была только прокрутка по загруженной ленте — и работал лишь тот
   * закреп, который в неё попал: свежий. Остальные (а закрепляют как раз важное из
   * глубины разговора) не делали ничего, и это выглядело как «закрепы сломаны».
   * Теперь тот же путь, что у цитаты: нет в ленте — поднимаем окно вокруг него.
   */
  const goToMessage = async (id: string) => {
    setPinsOpen(false);
    if (inFeed(id)) { scrollToMessage(id); return; }
    if (activeId) await openFound({ chatId: String(activeId), messageId: String(id), threadRootId: null });
  };

  /** Открыть ветку сообщения: подгружаем целиком, сервер тем же запросом её и отмечает. */
  /**
   * Открыть задачу, заведённую по сообщению.
   *
   * Адрес задачи — `/projects/<проект>/task/<номер>`: без проекта роутер понимает
   * только «раздел проектов» и высаживал человека в списке досок вместо задачи.
   */
  const openTask = (m: Message) => {
    if (!m.task_id) return;
    navigate(m.task_project_id
      ? { section: 'projects', projectId: String(m.task_project_id), taskId: String(m.task_id) }
      : { section: 'projects' });
  };

  /**
   * Отложить набранное сообщение.
   *
   * Текст уходит с глаз сразу — как в мессенджерах: он больше не в поле ввода, а
   * в списке отложенных. Иначе человек, нажав «отправить позже», смотрит на свой
   * текст и не понимает, отправится он сейчас или нет.
   */
  /**
   * Подтвердили выбор времени.
   *
   * Ежедневное считаем от СЕГОДНЯШНЕГО дня: если названное время уже прошло,
   * первая отправка будет завтра — иначе напоминание ушло бы прямо сейчас.
   */
  const confirmLater = () => {
    if (laterRepeat === 'daily') {
      const [h, m] = laterTime.split(':').map(Number);
      if (Number.isNaN(h) || Number.isNaN(m)) { setErr('Укажите время'); return; }
      const at = wall();
      at.setHours(h, m, 0, 0);
      if (fromWall(at).getTime() < Date.now() + 60_000) at.setDate(at.getDate() + 1);
      void scheduleDraft(fromWall(at), 'daily');
      return;
    }
    const at = fromZonedInput(laterAt);
    if (Number.isNaN(at.getTime())) { setErr('Укажите дату и время'); return; }
    void scheduleDraft(at, 'none');
  };

  const scheduleDraft = async (at: Date, repeat: 'none' | 'daily' = 'none') => {
    const text = draft.trim();
    if (!text || !activeId) return;
    setLaterOpen(false);
    try {
      await api.scheduleChatMessage(activeId, {
        body: text,
        sendAt: at.toISOString(),
        repeat,
        mentionIds: stillMentioned(mentioned, text, mentionUsers),
      });
      setDraft('');
      clearDraft(`chat:${activeId}`);
      setMentioned([]);
      loadScheduled(activeId);
      toastSaved(
        repeat === 'daily' ? 'Буду отправлять каждый день' : 'Отправлю позже',
        repeat === 'daily'
          ? `в ${at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}, начиная с ${remindLabel(at)}`
          : remindLabel(at),
      );
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось отложить сообщение');
    }
  };

  /** Отправить отложенное прямо сейчас: передумал ждать. */
  const sendScheduledNow = async (id: string) => {
    try {
      await api.sendScheduledNow(id);
      setScheduled((prev) => prev.filter((x) => x.id !== id));
      if (activeId) setMessages(await api.chatMessages(activeId));
      reload();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось отправить'); }
  };

  /** Перенести время: встречу передвинули — напоминание должно ехать за ней. */
  const rescheduleAt = async (id: string, at: Date) => {
    try {
      await api.rescheduleMessage(id, at.toISOString());
      setScheduled((prev) => prev
        .map((x) => (x.id === id ? { ...x, sendAt: at.toISOString() } : x))
        .sort((a2, b2) => new Date(a2.sendAt).getTime() - new Date(b2.sendAt).getTime()));
      toastSaved('Время изменено', remindLabel(at));
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось перенести'); }
  };

  const cancelScheduled = async (id: string) => {
    try {
      await api.cancelScheduled(id);
      setScheduled((prev) => prev.filter((x) => x.id !== id));
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось отменить'); }
  };

  /**
   * Открыть найденное сообщение.
   *
   * Три случая, и все три встречаются: ответ в ветке открываем веткой (в ленте его
   * нет вовсе), старое сообщение — окном вокруг него (иначе человек видит реплику
   * без разговора), свежее просто подсвечиваем в уже загруженной ленте.
   */
  /**
   * «Перейти к сообщению» из карточки задачи: раздел уже открыт, остаётся показать
   * строку. Событием, потому что адрес сообщения в маршруте не живёт.
   */
  useEffect(() => {
    const onJump = (e: Event) => {
      const d = (e as CustomEvent<ChatJump>).detail;
      takeChatJump(); // выполняем здесь — второй раз при открытии страницы не нужен
      if (d?.chatId && d?.messageId) {
        void openFound({ chatId: String(d.chatId), messageId: String(d.messageId), threadRootId: d.threadRootId ? String(d.threadRootId) : null });
      }
    };
    window.addEventListener(CHAT_JUMP_EVENT, onJump);
    // #5177: страница открылась уже после просьбы (первое нажатие) — событие прошло мимо, забираем сами
    const waiting = takeChatJump();
    if (waiting) void openFound({ chatId: waiting.chatId, messageId: waiting.messageId, threadRootId: waiting.threadRootId ?? null });
    return () => window.removeEventListener(CHAT_JUMP_EVENT, onJump);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** #5661: адрес с номером сообщения (`/chat/5?m=77`) — из уведомления, Telegram, ссылки: встаём на него. */
  useEffect(() => {
    const byAddress = () => {
      const m = new URLSearchParams(window.location.search).get('m');
      const at = /^\/chat\/(\d+)(?:\/thread\/(\d+))?/.exec(window.location.pathname);
      if (!m || !at || !/^\d+$/.test(m)) return;
      window.history.replaceState(window.history.state, '', window.location.pathname);
      openChatMessage(at[1], m, at[2] ?? null);
    };
    byAddress();
    window.addEventListener('teamcrm:navigate', byAddress);
    window.addEventListener('popstate', byAddress);
    return () => { window.removeEventListener('teamcrm:navigate', byAddress); window.removeEventListener('popstate', byAddress); };
  }, []);

  /** Карточка задачи или проекта под окном — в ленту одним нажатием. */
  const shareContext = async (kind: 'task' | 'project', id: string) => {
    if (!activeId) return;
    try {
      const message = await api.chatShare(activeId, kind, id);
      appendMessage(message, true);
      reload();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось отправить карточку'); }
  };

  const openFound = async (hit: { chatId: string; messageId: string; threadRootId: string | null }) => {
    jumpingTo.current = { chatId: String(hit.chatId), until: Date.now() + JUMP_GUARD_MS };
    setView('chat');
    setActiveId(hit.chatId);
    setErr('');
    setNavBusy((n) => n + 1);
    try {
      const list = hit.threadRootId
        ? await api.chatMessages(hit.chatId)
        : await api.chatMessagesAround(hit.chatId, hit.messageId);
      /*
        Лента заменяется целиком, и прокрутку мы ставим сами — на найденное сообщение.
        Без этой отметки общий обработчик «пришло новое» уносил ленту в конец окна, и
        переход заканчивался не там, куда человек нажимал.
      */
      keepScroll.current = true;
      setMessages(list);
      setHasOlder(true);
      /*
        Это ОКНО вокруг сообщения, а не хвост переписки: сервер добавил к нему лишь
        два десятка более новых реплик. Значит, ниже есть ещё — и стрелка «вниз»
        обязана вернуть к сегодняшним, а не упереться в край окна.
      */
      markWindow(!hit.threadRootId);
      loadPinned(hit.chatId);
      api.chatContext(hit.chatId).then(setCtx).catch(() => setCtx(null));
      /*
        Чат передаём явно. openThread из этого замыкания помнит ПРЕЖНИЙ открытый чат:
        переход в ветку из списка веток, входящих или поиска открывал сам чат (часто —
        личный), а ветку искал в старом и молча не находил.
      */
      if (hit.threadRootId) await openThread(hit.threadRootId, hit.chatId);
      // Прокрутка и подсветка — общим путём: он дожидается отрисовки и глушит подгрузку краёв.
      scrollToMessage(hit.messageId);
    } catch (e) {
      setErr(e instanceof ApiError && e.code === 'NOT_FOUND' ? 'Это сообщение удалено' : e instanceof ApiError ? e.message : 'Не удалось открыть сообщение');
    } finally {
      setNavBusy((n) => n - 1);
    }
  };

  /** Сохранить правку сообщения. Пустой текст — это удаление, и оно отдельной кнопкой. */
  // #4902 п. 2 (#4894): после правки или отмены курсор снова в поле ввода — в ветке или в ленте
  const stopEditing = (messageId: string | null) => {
    setEditing(null);
    if (editFocusTarget(threadRef.current?.messages.map((m) => String(m.id)), messageId) === 'thread') setThreadFocusKey((n) => n + 1);
    else focusComposer();
  };

  /** #4933: автор убирает / возвращает карточку ссылки под своим сообщением — у всех. */
  const setCardsHidden = async (messageId: string, hidden: boolean) => {
    if (!activeId) return;
    try {
      await api.setCardsHidden(activeId, messageId, hidden);
      const upd = (list: Message[]) => list.map((m) => (String(m.id) === messageId ? { ...m, cards_hidden: hidden } : m));
      setMessages(upd);
      setThread((prev) => (prev ? { ...prev, messages: upd(prev.messages) } : prev));
    } catch (e) { toastSaved('Не получилось', e instanceof ApiError ? e.message : ''); }
  };

  const saveEdit = async (messageId: string) => {
    if (!activeId) return;
    const text = editText.trim();
    if (!text) return;
    try {
      const voice = editTranscriptOf === messageId;
      const r = voice ? await api.editTranscript(activeId, messageId, text) : null;
      if (!voice) await api.editMessage(activeId, messageId, text);
      const edited = (list: Message[]) => list.map((m) => (String(m.id) === messageId
        ? (voice ? { ...m, transcript: text, transcript_status: 'ready', body: r?.body ?? m.body, edited_at: new Date().toISOString() }
          : { ...m, body: text, edited_at: new Date().toISOString() }) : m));
      setEditTranscriptOf(null);
      setMessages(edited);
      setThread((prev) => (prev ? { ...prev, messages: edited(prev.messages) } : prev));
      stopEditing(messageId);
    } catch (e) {
      showToast({ title: 'Не удалось изменить', body: e instanceof ApiError ? e.message : 'Ошибка', section: 'chat' });
    }
  };

  const removeMessage = async (messageId: string) => {
    if (!activeId) return;
    if (!(await confirmAction({ title: 'Удалить сообщение?', description: chats.find((c) => String(c.id) === String(activeId))?.kind === 'self' ? 'Запись пропадёт из заметок.' : 'У собеседников оно тоже исчезнет.', danger: true }))) return;
    try {
      await api.deleteMessage(activeId, messageId);
      // Ветка — отдельный список сообщений: без этой строки удалённое исчезало
      // только из ленты, а в открытой ветке висело до перезагрузки страницы.
      const gone = (list: Message[]) => list.filter((m) => String(m.id) !== messageId);
      setMessages(gone);
      setThread((prev) => (prev ? { ...prev, messages: gone(prev.messages) } : prev));
    } catch (e) {
      showToast({ title: 'Не удалось удалить', body: e instanceof ApiError ? e.message : 'Ошибка', section: 'chat' });
    }
  };

  /**
   * Значки действий под сообщением.
   *
   * Обычная функция, а не компонент: она закрывает собой все обработчики страницы
   * (реакции, меню, напоминания), и отдельному компоненту пришлось бы передавать
   * полтора десятка пропсов. Живёт в одном месте, потому что используется дважды —
   * в ленте чата и в ветке: заказчик справедливо заметил, что в ветке «нельзя ни
   * смайлы поставить, ни удалить, ни задачу создать».
   */
  /**
   * Что можно сделать с сообщением — пунктами меню.
   *
   * Меню открывается правой кнопкой (на касании — долгим нажатием) и собирается под
   * конкретную реплику: чужую не правят и не удаляют, у своей нет пункта «пометить
   * непрочитанным». Раньше те же действия стояли значками под каждым сообщением —
   * заказчик попросил убрать их совсем и повторить поведение Telegram.
   */
  const messageMenuItems = (m: Message, mine: boolean, picked = '', link = '') => [
    {
      label: picked ? 'Ответить с цитатой' : 'Ответить',
      icon: 'reply' as const,
      group: 'main' as const, key: 'r',
      onClick: () => {
        setReplyTo({
          id: String(m.id),
          author: m.is_ai ? 'QEVO-бот' : (m.author_name ?? m.guest_name ?? 'Собеседник'),
          // Цитируем ИМЕННО выделенный кусок: спорят обычно об одном абзаце.
          excerpt: (picked || String(m.body ?? 'вложение')).slice(0, 600),
        });
        focusComposer();
      },
    },
    { label: 'Ответить в ветке', icon: 'chat' as const, group: 'main' as const, key: 't', onClick: () => { void openThread(String(m.id), activeId, true); } },
    /*
      Копирование выделенного.

      Своё меню по правой кнопке забрало у браузера его собственное — вместе с
      пунктом «Копировать». Возвращаем: есть выделение — копируем именно его,
      нет — всё сообщение.
    */
    ...(picked ? [{
      label: 'Копировать выделенное',
      icon: 'copy' as const,
      group: 'main' as const,
      onClick: () => { void navigator.clipboard?.writeText(picked).catch(() => undefined); },
    }] : []),
    ...(m.body ? [{
      label: 'Копировать текст',
      icon: 'copy' as const,
      group: 'main' as const, key: 'c',
      onClick: () => { void navigator.clipboard?.writeText(String(m.body)).catch(() => undefined); },
    }] : []),
    ...linkMenuItems(m.body, link),
    { label: m.pinned_at ? 'Открепить' : 'Закрепить', icon: 'flag' as const, group: 'more' as const, onClick: () => togglePin(m) },
    {
      label: savedIds.has(String(m.id)) ? 'Убрать из сохранённого' : 'Сохранить',
      icon: 'star' as const,
      group: 'act' as const,
      onClick: () => toggleSaved(m),
    },
    // #4902 п. 9: любой участник отмечает сообщение решением — во вкладку «Решения»
    ...(m.body && active && ['project', 'group', 'channel'].includes(active.kind) ? [{
      label: 'Отметить как решение',
      icon: 'flag' as const,
      group: 'more' as const,
      onClick: () => { void import('../components/chat/chat-decisions-api').then((x) => x.markDecision(String(m.id))); },
    }] : []),
    {
      // Пересылка: чужие слова в свой чат — без «скопировать и вставить», которое
      // теряет и вложения, и автора.
      label: 'Переслать',
      icon: 'reply' as const,
      group: 'main' as const, key: 'f',
      onClick: () => setForwardOf({ ids: [String(m.id)], preview: String(m.body ?? m.file_name ?? 'вложение') }),
    },
    { label: 'Выделить несколько', icon: 'check-circle' as const, group: 'more' as const, onClick: () => { selAt.current = String(m.id); setSel([String(m.id)]); } },
    { label: 'Напомнить', icon: 'clock' as const, group: 'act' as const, onClick: () => setRemindFor(String(m.id)) },
    // #4997, шаг 10.1: мысль из переписки — на стикер, со ссылкой «открыть сообщение»
    ...(String(m.body ?? '').trim() ? [{
      label: 'На стикер',
      icon: 'pin' as const,
      group: 'more' as const,
      onClick: () => openQuickSticker({ text: String(m.body).trim().slice(0, 600), source: 'chat', sourceRef: { chatId: String(activeId ?? ''), messageId: String(m.id) } }),
    }] : []),
    ...(!mine && !m.is_ai && !m.thread_root_id ? [{
      label: 'Пометить как непрочитанное',
      icon: 'mail' as const,
      group: 'more' as const,
      onClick: () => { void markUnreadFrom(m); },
    }] : []),
    ...(m.task_id
      ? [{ label: `Задача #${m.task_id}`, icon: 'check' as const, group: 'act' as const, onClick: () => openTask(m) }]
      : [{
        // По начатому черновику открывается он же, а не новый разбор: иначе по одной
        // фразе получаются два черновика и две одинаковые задачи.
        label: taskDrafts[String(m.id)] ? 'Продолжить черновик задачи' : 'Создать задачу',
        icon: 'sparkles' as const,
        group: 'act' as const,
        onClick: () => setToTask(m),
      }]),
    // #4902 п. 7: все поручения сообщения одной карточкой
    ...(!m.is_ai && m.body ? [{ label: 'Поручения → задачи', icon: 'list' as const, group: 'more' as const, onClick: () => setActFor({ id: String(m.id), mode: 'tasks' }) }] : []),
    // #4902 п. 8: ответ по задачам, ТЗ и встречам — видит только спросивший
    ...(m.body ? [{ label: 'Спросить ИИ про контекст', icon: 'help' as const, group: 'more' as const, onClick: () => setActFor({ id: String(m.id), mode: 'ask' }) }] : []),
    ...(mine ? [
      {
        // #4931: у голосового с расшифровкой — «Изменить текст»: правится расшифровка, запись остаётся
        ...(m.file_id && m.transcript
          ? { label: 'Изменить текст', icon: 'edit' as const, group: 'edit' as const, key: 'e', onClick: () => { setEditTranscriptOf(String(m.id)); setEditing(String(m.id)); setEditText(String(m.transcript ?? '')); } }
          : { label: 'Изменить', icon: 'edit' as const, group: 'edit' as const, key: 'e', onClick: () => { setEditTranscriptOf(null); setEditing(String(m.id)); setEditText(String(m.body ?? '')); } }),
      },
      { label: 'Удалить', icon: 'trash' as const, danger: true, group: 'edit' as const, key: 'Delete', onClick: () => { void removeMessage(String(m.id)); } },
    ] : []),
    // #5002: в «Заметках» хозяин удаляет и не свои записи (итоги встреч, карточки бота)
    ...(!mine && active?.kind === 'self'
      ? [{ label: 'Удалить', icon: 'trash' as const, danger: true, group: 'edit' as const, key: 'Delete', onClick: () => { void removeMessage(String(m.id)); } }]
      : []),
  ];

  /**
   * Щелчок в режиме выделения переключает сообщение — целиком, вместе с кнопками
   * внутри (ловим на подъёме). Ctrl/⌘ вне режима — начать его, Shift — диапазон.
   */
  const selClick = (m: Message) => (e: React.MouseEvent) => {
    const id = String(m.id);
    // Вне режима Ctrl/⌘ — только по самому сообщению: по ссылке это «открыть в новой
    // вкладке», а при выделенном тексте — копирование.
    if (!sel && (!(e.ctrlKey || e.metaKey) || (e.target as Element).closest('a') || window.getSelection()?.toString())) return;
    e.preventDefault(); e.stopPropagation();
    setSel(e.shiftKey && sel ? rangeSel(sel, messages.map((x) => String(x.id)), selAt.current, id) : toggleSel(sel, id));
    selAt.current = id;
  };
  const selected = sel ? orderedSel(messages, sel) : [];

  /**
   * Правая кнопка и долгое нажатие — на самом сообщении, где их и ищут.
   *
   * Выделенный кусок снимаем ЗДЕСЬ, пока он ещё есть: пока человек ведёт мышь к
   * пункту меню, любой щелчок выделение сбрасывает.
   */
  const messageMenuProps = (m: Message) => ({
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      setCtxFor({
        id: String(m.id),
        at: { x: e.clientX, y: e.clientY },
        picked: selectionIn(e.currentTarget as Element),
        link: linkUnder(e.target),
      });
    },
    ...withSwipeLeft(longPressProps((at, target) => setCtxFor({ id: String(m.id), at, picked: '', link: linkUnder(target) })), () => setToTask(m)),
  });

  /**
   * Перечитать ветку с сервера и выправить счётчик ответов на корне.
   *
   * Счётчик берём от длины ветки, а не прибавляем единицу: прибавление врёт, если
   * событие пришло дважды или не пришло вовсе, а «сколько сейчас в ветке» —
   * единственная величина, которую не надо угадывать.
   */
  const refreshThread = async (rootId: string) => {
    if (!activeId) return;
    const messages = await api.chatThread(activeId, rootId);
    setThread({ rootId: String(rootId), messages });
    setMessages((prev) => prev.map((m) => (String(m.id) === String(rootId)
      ? { ...m, reply_count: Math.max(0, messages.length - 1), last_reply_at: messages[messages.length - 1]?.created_at ?? m.last_reply_at }
      : m)));
  };

  const openThread = async (rootId: string, chatId: string | null = activeId, focus = false) => {
    if (!chatId) return;
    setInfoOpen(false); // правый слот один: ветка вытесняет сведения
    setThreadBody('');
    setNavBusy((n) => n + 1);
    try {
      const messages = await api.chatThread(chatId, rootId);
      setThread({ rootId: String(rootId), messages });
      if (focus) setThreadFocus((n) => n + 1);
      /*
        Открытая ветка = прочитанная (#1538): гасим её и во «Входящих», и в «Тредах»
        сразу. Раньше «Входящие» перечитывались только заходом в них, и прочитанный
        ответ висел уведомлением, пока туда не заглянешь.
      */
      loadInbox();
      void loadThreads();
      notifyChatsChanged();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось открыть ветку'); }
    finally { setNavBusy((n) => n - 1); }
  };
  useEffect(() => {
    if (threadFocus) setThreadFocusKey((k) => k + 1);
  }, [threadFocus]);

  /**
   * Картинки в ветку.
   *
   * Ветка — такая же переписка: показать «вот так съезжает» снимком в ней нужно
   * ничуть не реже, чем в ленте, а раньше приложить файл там было нечем вовсе.
   */
  const attachToThread = (files: File[]) => {
    const named = files.map((f) => (isAnonymousClipboardName(f.name) && f.type.startsWith('image/')
      ? new File([f], screenshotName(new Date(), f.type), { type: f.type })
      : f));
    setThreadPending((prev) => [
      ...prev,
      ...named.map((f) => ({ file: f, url: isImageName(f.name) ? URL.createObjectURL(f) : '' })),
    ].slice(0, 10));
  };

  const clearThreadPending = () => setThreadPending((prev) => {
    for (const p of prev) if (p.url) URL.revokeObjectURL(p.url);
    return [];
  });

  const dropThreadPending = (idx: number) => setThreadPending((prev) => {
    const gone = prev[idx];
    if (gone?.url) URL.revokeObjectURL(gone.url);
    return prev.filter((_, i) => i !== idx);
  });

  const sendToThread = async () => {
    const text = threadBody.trim();
    if ((!text && !threadPending.length) || !thread || !activeId) return;
    const files = threadPending.map((p) => p.file);
    // имя могли стереть после вставки — звать человека после этого не за что
    const calls = stillMentioned(threadMentioned, text, mentionUsers);
    setThreadBody('');
    setThreadMentioned([]);
    clearThreadPending();
    try {
      // Вложения и подпись уходят ОДНИМ сообщением — как в ленте чата.
      if (files.length) {
        await api.sendChatFile(activeId, files, text, { rootId: thread.rootId, alsoInChannel });
        await refreshThread(thread.rootId);
        void loadThreads();
        return;
      }
      await api.sendChatMessage(activeId, text, { rootId: thread.rootId, alsoInChannel }, calls);
      /*
        Своё не ждём от сокета.

        Раньше ответ в ветке появлялся только эхом события `chat.message`, и пока
        сокет жив, так и происходит — это подтверждено живой проверкой на проде.
        Но сокет иногда мёртв: сеть моргнула, вкладка проснулась, прокси разорвал
        соединение — socket.io переподключится, а событие, ушедшее в эту секунду,
        уже никто не повторит. Тогда ответ уходил на сервер, но не показывался,
        и ветка «появлялась только после перезагрузки».

        Поэтому свою же отправку показываем сами, по ответу сервера: он у нас
        уже есть, и ждать от него второго подтверждения незачем.
      */
      await refreshThread(thread.rootId);
      void loadThreads();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Ответ не отправлен');
      setThreadBody(text);
      if (files.length) attachToThread(files); // переснимать экран обидно
    }
  };

  const writeTo = async (userId: string) => {
    try {
      const chat = await api.openDm(userId);
      await reload();
      openChat(chat.id);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось открыть диалог'); }
  };

  const active = chats.find((c) => String(c.id) === String(activeId)) ?? null;
  // #5426 п. 2: на телефоне в открытом чате нижнее меню прячем — место переписке (CSS по body.m-chat-open)
  useEffect(() => {
    // #5507 п. 1: чат остаётся смонтированным и за другими экранами — меню прячем, только пока он на экране
    const on = shown && !!active && view !== 'anthill';
    document.body.classList.toggle('m-chat-open', on);
    return () => document.body.classList.remove('m-chat-open');
  }, [active, view, shown]);
  useTitleHint(active ? `chat:${active.id}` : null, active?.title);
  /*
    Группировка списка: избранное, каналы, потом всё остальное.

    Канал — тема, которая переживёт состав участников (#разработка, #баги), группа —
    разговор нескольких человек, диалог — переписка двоих. Валить это в один список
    из сорока строк значит каждый раз искать нужное глазами.
  */
  // «Непрочитанные»: открытый сейчас чат не прячем — он прочитан, но человек в нём
  const isUnread = (c: Chat) => Number(c.unread) > 0 || !!c.markedUnread;
  const listed = unreadOnly ? chats.filter((c) => isUnread(c) || String(c.id) === String(activeId)) : chats;
  const unreadTotal = chats.reduce((n, c) => n + (Number(c.unread) || 0), 0);
  const favorites = listed.filter((c) => c.favorite);
  const rest = listed.filter((c) => !c.favorite);
  const selfChat = rest.find((c) => c.kind === 'self') ?? null;
  const channels = rest.filter((c) => c.kind === 'channel');
  const external = rest.filter((c) => c.kind === 'external');
  const dms = rest.filter((c) => c.kind === 'dm');
  const groups = rest.filter((c) => c.kind === 'group' || c.kind === 'project');
  // с кем ещё не переписывались — показываем ниже, чтобы можно было начать диалог
  /** #1293: подсказка про Google Диск — только под последней ссылкой в чате. */
  const driveMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) if (/https:\/\/(?:drive|docs)\.google\.com\//i.test(String(messages[i].body ?? ''))) return String(messages[i].id);
    return null;
  }, [messages]);
  const others = useMemo(() => {
    if (unreadOnly) return [];
    const known = new Set(chats.filter((c) => c.kind === 'dm').map((c) => String(c.peerId)));
    return users.filter((u) => String(u.id) !== String(user?.id) && !known.has(String(u.id)) && (u as { isActive?: boolean }).isActive !== false);
  }, [users, chats, user, unreadOnly]);

  const match = (s: string | null) => !query || (s ?? '').toLowerCase().includes(query.toLowerCase());
  // #4779, п. 10: вся команда — для блока «Команда» в «Личных»
  const dmByPeer = new Map(chats.filter((c) => c.kind === 'dm').map((c) => [String(c.peerId), c] as const));
  // только те, с кем переписки ещё нет: начатые диалоги уже стоят выше — второй строкой не дублируем
  const team = unreadOnly ? [] : users.filter((u) => String(u.id) !== String(user?.id) && (u as { isActive?: boolean }).isActive !== false
    && !dmByPeer.has(String(u.id)) && match(u.fullName));
  const threadsUnread = threads.reduce((sum, t) => sum + (Number(t.unread) || 0), 0);
  /*
    Помощник стоит в том же списке, что и люди: его зовут через «@», как коллегу.
    Отдельная кнопка «спросить ИИ» делала бы из него инструмент в стороне от разговора,
    хотя он участник этого разговора. Так же сделано в чате задачи.
  */
  // #5116: отключённого сотрудника в подсказке «@» не предлагаем — его уже нет в команде и в чатах
  const mentionUsers = [
    { id: 'ai', fullName: 'QEVO-бот', hint: 'знает эту переписку' },
    ...users.filter((u) => (u as { isActive?: boolean }).isActive !== false).map((u) => ({ id: String(u.id), fullName: u.fullName })),
  ];
  /*
    «Входящие» светятся только личным.

    Заказчик: «должно светиться то, что касается меня — тегнули, написали в личку,
    ответили мне или в ветку, а не просто сообщение в общий чат». Обычная переписка
    считается на самих чатах, и дублировать её сюда значит превращать раздел во
    второй список чатов.
  */
  const inboxTotal = inbox
    ? inbox.counts.mentions + inbox.counts.threads + inbox.counts.dms + inbox.counts.replies
    : 0;
  // подразделения по id сотрудника — подписываем ими собеседников в списке и шапке
  const groupOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of users) {
      const names = (u.groups ?? []).map((g) => g.name);
      if (names.length) m.set(String(u.id), names.join(', '));
    }
    return m;
  }, [users]);
  const groupFor = (userId?: string | null) => (userId ? groupOf.get(String(userId)) : undefined);
  /* Секции списка чатов: строки готовятся здесь, порядок задаёт человек. */
  /** Удалить чат может тот, кто его завёл, или владелец компании; личные и проектные — нет. */
  const canDeleteChat = (c: Chat) => ['group', 'channel', 'external'].includes(c.kind)
    && (String(c.createdBy ?? '') === String(user?.id ?? '') || user?.role === 'owner');
  const deleteFromList = async (c: Chat) => {
    if (!(await confirmAction({
      title: `Удалить чат «${c.title ?? 'Чат'}» для всех?`,
      description: 'Переписка, файлы и закреплённое исчезнут у всех участников, а гостевые ссылки перестанут действовать. Вернуть чат будет нельзя.',
      confirmLabel: 'Удалить чат', danger: true,
    }))) return;
    try {
      await api.deleteChat(String(c.id));
      if (String(c.id) === String(activeId)) { setActiveId(null); setMessages([]); setInfoOpen(false); }
      reload();
    } catch { /* ошибка видна всплывашкой запроса */ }
  };
  /*
    Переименовать — прямо из списка и из шапки чата. Раньше это было только в «Сведениях»
    мелким карандашом, и заказчик не нашёл (20.10). Администратора чата список не знает —
    ему остаётся карандаш в «Сведениях»; сервер в любом случае проверяет право сам.
  */
  const canRenameChat = (c: Chat) => (c.kind === 'group' || c.kind === 'channel')
    && (String(c.createdBy ?? '') === String(user?.id ?? '') || user?.role === 'owner' || user?.role === 'manager');
  const renameChat = async (c: Chat) => {
    const title = await promptText({ title: 'Переименовать чат', placeholder: 'Название', defaultValue: c.title ?? '', confirmLabel: 'Сохранить', minLength: 1, singleLine: true });
    if (!title?.trim() || title.trim() === (c.title ?? '')) return;
    try { await api.renameChat(String(c.id), title.trim()); toastSaved('Чат переименован'); reload(); }
    catch { /* ошибка видна всплывашкой запроса */ }
  };
  const leaveFromList = async (c: Chat) => {
    if (!(await confirmAction({ title: `Выйти из чата «${c.title ?? 'Чат'}»?`, description: 'Переписка останется у остальных участников. Вернуть вас сможет администратор чата.', confirmLabel: 'Выйти', danger: true }))) return;
    try {
      await api.leaveChat(String(c.id));
      if (String(c.id) === String(activeId)) { setActiveId(null); setMessages([]); setInfoOpen(false); }
      reload();
    } catch { /* ошибка видна всплывашкой запроса */ }
  };

  const rowOf = (c: Chat, withGroup = false) => (
    <ChatRow
      key={c.id} chat={c} active={String(c.id) === String(activeId)}
      group={withGroup && c.kind === 'dm' ? groupFor(c.peerId) : undefined}
      onClick={() => openChat(c.id)} onStar={() => star(c)}
      onUnread={() => void toggleUnreadFromList(c)}
      onInfo={c.kind === 'self' ? undefined : () => { openChat(c.id); setThread(null); setInfoOpen(true); }}
      onLeave={c.kind === 'group' || c.kind === 'channel' ? () => void leaveFromList(c) : undefined}
      onRename={canRenameChat(c) ? () => void renameChat(c) : undefined}
      onDelete={canDeleteChat(c) ? () => void deleteFromList(c) : undefined}
      onMeet={c.kind === 'group' || c.kind === 'dm' || c.kind === 'project' ? () => { openChat(c.id); void request('POST', '/calendar/plus/proposals', { chatId: String(c.id) }).catch((e) => toastSaved('Не получилось', e instanceof ApiError ? e.message : '')); } : undefined}
    />
  );
  const unreadOf = (list: Chat[]) => list.reduce((n, c) => n + (Number(c.unread) || 0), 0);
  const sectionsByKey: Record<string, { label: string; count: number; unread: number; rows: React.ReactNode }> = {
    favorites: { label: 'Избранное', count: favorites.filter((c) => match(c.title)).length, unread: unreadOf(favorites), rows: favorites.filter((c) => match(c.title)).map((c) => rowOf(c, true)) },
    channels: { label: 'Каналы', count: channels.filter((c) => match(c.title)).length, unread: unreadOf(channels), rows: channels.filter((c) => match(c.title)).map((c) => rowOf(c)) },
    external: { label: 'С клиентами', /* #4902 п. 15 */ count: external.filter((c) => match(c.title)).length, unread: unreadOf(external), rows: external.filter((c) => match(c.title)).map((c) => rowOf(c)) },
    /*
      #4779, п. 10: в «Личных» — блок «Команда» со всеми сотрудниками, даже если переписки
      ещё нет. Раньше создатель пространства видел здесь одного человека, а третий
      сотрудник — двоих: список строился только из уже начатых диалогов.
    */
    dms: {
      label: 'Личные', count: dms.filter((c) => match(c.title)).length + team.length, unread: unreadOf(dms),
      rows: (
        <>
          {dms.filter((c) => match(c.title)).map((c) => rowOf(c, true))}
          {team.length > 0 && <div className="chat-group-head">Ещё не переписывались</div>}
          {team.map((u) => {
            const dm = dmByPeer.get(String(u.id));
            return (
              <button key={`team${u.id}`} className={`chat-row${dm && String(dm.id) === String(activeId) ? ' active' : ''}`}
                onClick={() => (dm ? openChat(dm.id) : void writeTo(String(u.id)))} title={dm ? 'Открыть переписку' : 'Написать впервые'}>
                <Avatar path={u.avatarUrl ?? null} fallback={initialsOf(u.fullName)} className="avatar-sm" />
                <span className="chat-row-main">
                  <span className="chat-row-title">
                    {u.fullName}
                    {groupFor(u.id) && <span className="chat-row-group">{groupFor(u.id)}</span>}
                  </span>
                </span>
              </button>
            );
          })}
        </>
      ),
    },
    groups: { label: 'Группы и проекты', count: groups.filter((c) => match(c.title)).length, unread: unreadOf(groups), rows: groups.filter((c) => match(c.title)).map((c) => rowOf(c)) },
    others: {
      label: 'Написать впервые', count: others.filter((u) => match(u.fullName)).length, unread: 0,
      rows: others.filter((u) => match(u.fullName)).map((u) => (
        <button key={u.id} className="chat-row" onClick={() => writeTo(u.id)}>
          <Avatar path={u.avatarUrl ?? null} fallback={initialsOf(u.fullName)} className="avatar-sm" />
          <span className="chat-row-main">
            <span className="chat-row-title">
              {u.fullName}
              {groupFor(u.id) && <span className="chat-row-group">{groupFor(u.id)}</span>}
            </span>
          </span>
        </button>
      )),
    },
  };
  // «Написать впервые» вошло в «Команду» внутри «Личных» (#4779, п. 10)
  const orderedSections = applyOrder(
    ['favorites', 'channels', 'external', 'dms', 'groups'].map((section) => ({ section })),
    { order: sectionPrefs.order },
  ).map((x) => x.section);
  // Заметки — чат с собой: ссылки и мысли на потом складывают именно туда,
  // а без него пишут их коллеге «чтобы не потерять».
  // #4996: «Заметки» в избранном — они уже есть строкой там; запасную кнопку не рисуем,
  // иначе в списке два «Заметки»
  const notesRow = favorites.some((c) => c.kind === 'self') ? null : selfChat
    ? (
      <ChatRow
        key={selfChat.id} chat={selfChat} active={String(selfChat.id) === String(activeId)}
        onClick={() => openChat(selfChat.id)} onStar={() => star(selfChat)}
      />
    )
    : (
      <button key="notes" className="chat-row" onClick={openNotes} title="Ссылки, файлы и мысли на потом — себе">
        <span className="chat-section-icon" aria-hidden="true"><Icon name="edit" size={15} /></span>
        <span className="chat-row-main">
          <span className="chat-row-title">Заметки</span>
          <span className="chat-row-last dim">чат с собой</span>
        </span>
      </button>
    );
  const listEmpty =
    dms.filter((c) => match(c.title)).length === 0 &&
    groups.filter((c) => match(c.title)).length === 0 &&
    others.filter((u) => match(u.fullName)).length === 0;

  return (
    /*
      На узком экране список чатов и переписка не помещаются рядом: поле ввода
      сжимается до щели. Поэтому там показывается что-то одно — список, пока чат
      не выбран, и переписка, когда выбран. Какое именно, решает этот класс, а не
      отдельное состояние: правда о «что открыто» уже есть в activeId и view.
    */
    <div className={`chats${overlay ? ' chats-overlay' : ''}${activeId || view !== 'chat' ? ' chats-picked' : ''}`}>
      {!overlay && (
      <aside className="chat-list">
        {/*
          Шапка списка — как в Битриксе (#1587): слева воронка-фильтр (все / непрочитанные /
          прочитать всё), справа одна кнопка «Создать» с выпадающим списком вместо ряда
          значков, смысл которых приходилось угадывать по подсказке.
        */}
        <div className="chat-list-head">
          <DropdownMenu
            align="start"
            trigger={(
              <button
                className={`ui-btn ui-btn-ghost ui-btn-sm chat-filter-btn${unreadOnly ? ' is-on' : ''}`}
                title={unreadOnly ? 'Показаны только непрочитанные' : 'Фильтр чатов'}
                aria-label="Фильтр чатов"
              >
                <Icon name="funnel" />
              </button>
            )}
          >
            <MenuItem onSelect={() => setUnreadOnly(false)} icon={<span className="chat-filter-tick">{!unreadOnly && <Icon name="check" size={15} />}</span>}>Все</MenuItem>
            <MenuItem onSelect={() => setUnreadOnly(true)} icon={<span className="chat-filter-tick">{unreadOnly && <Icon name="check" size={15} />}</span>}>
              <span className="chat-filter-item">
                Непрочитанные
                {unreadTotal > 0 && <span className="chat-unread">{unreadTotal > 99 ? '99+' : unreadTotal}</span>}
              </span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              icon={<Icon name="check-check" size={15} />}
              disabled={!chats.some(isUnread)}
              onSelect={async () => {
                try {
                  await api.markAllChatsRead();
                  void reload();
                } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось отметить прочитанным'); }
              }}
            >
              Прочитать всё
            </MenuItem>
          </DropdownMenu>
          <input className="input chat-search" placeholder="Найти сотрудника или чат" value={query} onChange={(e) => setQuery(e.target.value)} />
          <DropdownMenu
            trigger={(
              <button className="ui-btn ui-btn-sm chat-new-btn" title="Группы, проекты и каналы; создать группу, канал, внешний разговор, видеоконференцию" aria-label="Группы, каналы и создание чата">
                <Icon name="compose" />
              </button>
            )}
          >
            {/*
              #4602: первым — уже созданные группы, чаты проектов и каналы, чтобы в нужный
              перейти в одно нажатие; ниже — создание. Публичные каналы, где человека ещё
              нет, здесь же, с пометкой «вступить» — поэтому отдельный пункт «Все каналы
              компании» убран.
            */}
            <MenuGroup label="Группы, проекты и каналы" scroll>
              {chats.filter((c) => c.kind === 'group' || c.kind === 'project' || c.kind === 'channel').map((c) => (
                <MenuItem
                  key={c.id}
                  icon={<Icon name={c.kind === 'channel' ? 'hash' : c.kind === 'project' ? 'board' : 'users'} size={15} />}
                  onSelect={() => { setView('chat'); setThread(null); openChat(String(c.id)); }}
                >
                  {c.title || 'Без названия'}
                </MenuItem>
              ))}
              {channelList.filter((ch) => !ch.joined).map((ch) => (
                <MenuItem key={`join-${ch.id}`} icon={<Icon name="hash" size={15} />} onSelect={() => void join(String(ch.id))}>
                  <span className="chat-new-join">{ch.title || 'Без названия'}<small>вступить</small></span>
                </MenuItem>
              ))}
              {!chats.some((c) => c.kind === 'group' || c.kind === 'project' || c.kind === 'channel') && !channelList.some((ch) => !ch.joined) && (
                <MenuItem disabled onSelect={() => undefined}>Пока нет — создайте ниже</MenuItem>
              )}
            </MenuGroup>
            <MenuSeparator />
            <MenuItem icon={<Icon name="users" size={15} />} onSelect={() => setGroupOpen(true)}>
              <span className="chat-new-item"><b>Групповой чат</b><small>Для обсуждения вопросов</small></span>
            </MenuItem>
            {/* Канал — тема, которая переживёт состав участников. */}
            <MenuItem icon={<Icon name="hash" size={15} />} onSelect={() => setChannelOpen(true)}>
              <span className="chat-new-item"><b>Канал</b><small>Для публикации новостей и общих тем</small></span>
            </MenuItem>
            {/*
              #1586: у внешнего разговора свой значок (рукопожатие). Значок ссылки — только
              у внешней ссылки на созвон, и подсказка у неё везде одна и та же.
            */}
            <MenuItem
              icon={<Icon name="handshake" size={15} />}
              onSelect={async () => {
                const title = await promptText({ title: 'Внешний разговор', description: en('С кем разговор? Например, «ООО Вектор».', 'Who is the conversation with? For example, Acme Inc.'), placeholder: 'Название компании или имя', confirmLabel: 'Создать' });
                if (!title?.trim()) return;
                try {
                  const chat = await api.createExternalChat({ title: title.trim() });
                  await reload();
                  setView('chat');
                  openChat(String(chat.id));
                } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось создать разговор'); }
              }}
            >
              <span className="chat-new-item"><b>Внешний разговор</b><small>Отдельный чат с клиентом или подрядчиком — без доступа к остальному</small></span>
            </MenuItem>
            <MenuItem icon={<Icon name="video" size={15} />} onSelect={() => setGuestKey((k) => k + 1)}>
              <span className="chat-new-item"><b>Видеоконференция</b><small>Внешняя ссылка для человека со стороны — войдёт из браузера, без регистрации</small></span>
            </MenuItem>
          </DropdownMenu>
        </div>
        {unreadOnly && (
          <button className="ui-btn ui-btn-ghost ui-btn-sm chat-filter-note" onClick={() => setUnreadOnly(false)}>
            {chats.some(isUnread) ? 'Только непрочитанные' : 'Непрочитанных нет'} · показать все
          </button>
        )}

        {/*
          QEVO Bot — отдельным собеседником в самом верху списка (ТЗ-6).

          Не кнопка «спросить ИИ» где-то в углу: помощник отвечает в переписке, и
          искать его человек будет там же, где ищет коллегу — в списке чатов.
        */}
        <button
          className={`chat-row chat-row-section chat-row-anthill${view === 'anthill' ? ' active' : ''}`}
          onClick={() => { setView('anthill'); setThread(null); }}
        >
          <span className="chat-section-icon qevo-bot-wrap" aria-hidden="true"><QevoBotMark size={30} /></span>
          <span className="chat-row-main">
            <span className="chat-row-title">QEVO-бот</span>
            <span className="chat-row-last dim">ИИ-помощник</span>
          </span>
        </button>

        {/*
          «Треды» — первым пунктом списка, как в привычных рабочих чатах.
          Отвечают обычно в ветке, а ветку легко не заметить: она не поднимает чат
          наверх и не мигает счётчиком. Этот раздел и отвечает на вопрос «где меня ждут».
        */}
        {SECTIONS.map((sec) => {
          const count = sec.key === 'inbox' ? inboxTotal : sec.key === 'threads' ? threadsUnread : 0;
          return (
            <button
              key={sec.key}
              className={`chat-row chat-row-section${view === sec.key ? ' active' : ''}`}
              onClick={() => {
                setView(view === sec.key ? 'chat' : sec.key);
                setThread(null);
                if (sec.key === 'threads') void loadThreads();
                if (sec.key === 'inbox') loadInbox();
                if (sec.key === 'saved') loadSaved();
              }}
            >
              <span className="chat-section-icon" aria-hidden="true"><Icon name={sec.icon} size={15} /></span>
              <span className="chat-row-main">
                <span className="chat-row-title">{sec.title}</span>
                <span className="chat-row-last dim">{sec.hint}</span>
              </span>
              {count > 0 && <span className="chat-unread">{count}</span>}
            </button>
          );
        })}

        {/* Разрешение спрашиваем по кнопке: непрошеный запрос браузеры глушат,
            и человек больше не сможет его выдать. */}
        {/* #4902, п. 1: «Вы можете пропустить звонок» — с кнопкой и подсказкой, куда нажать в браузере */}
        {/* #5738 п. 4: звонить некому, пока в пространстве один человек */}
        {perm !== 'granted' && perm !== 'unsupported' && users.length > 1 && (
          <div className="dim chat-notify-hint">
            <b>Вы можете пропустить звонок.</b>{' '}
            {perm === 'default' ? (
              <button className="ui-btn ui-btn-ghost ui-btn-sm chat-notify-ask" onClick={async () => setPerm(await requestNotificationPermission())}>
                <Icon name="bell" size={15} /> Включить
              </button>
            ) : (
              // #5426 п. 5: инструкция под платформу, а не только для Chrome на компьютере
              <span style={{ fontSize: 13 }}>{/iPhone|iPad/.test(navigator.userAgent)
                ? 'Уведомления запрещены: «Настройки» iPhone → «Уведомления» → QEVO → «Допуск уведомлений».'
                : /Android/.test(navigator.userAgent)
                  ? 'Уведомления запрещены: меню Chrome ⋮ → «Настройки» → «Настройки сайтов» → «Уведомления» → app.qevo.one → «Разрешить».'
                  : 'Уведомления запрещены в браузере: нажмите на значок замка слева от адреса → «Уведомления» → «Разрешить» и обновите страницу.'}</span>
            )}
          </div>
        )}

        {query.trim().length >= 2 && (
          <>
            <div className="chat-group-head">
              Сообщения{searching ? ' · ищу…' : found.length ? ` · ${found.length}` : ''}
            </div>
            {!searching && found.length === 0 && (
              <div className="nav-projects-empty dim">Ничего не нашлось в переписке</div>
            )}
            {found.map((hit) => (
              <button key={hit.messageId} className="chat-hit" onClick={() => openFound(hit)}>
                <span className="chat-hit-head">
                  <b>{hit.chatTitle}</b>
                  <span className="dim chat-time">{dayOf(hit.createdAt)} {timeOf(hit.createdAt)}</span>
                </span>
                <span className="chat-hit-body dim">
                  {hit.authorName ? `${hit.authorName}: ` : ''}{String(hit.body ?? '').slice(0, 140)}
                </span>
                {hit.threadRootId && <span className="dim chat-under-mark"><Icon name="chat" size={11} /> в ветке</span>}
              </button>
            ))}
            {found.length > 0 && <div className="chat-group-head">Чаты</div>}
          </>
        )}


        {/*
          Секции списка — в личном порядке и со сворачиванием (ТЗ-5, раздел 38).

          Заголовок тянется мышью (тот же приём, что у левой панели), нажатие
          сворачивает. Заметки — не секция: одна строка, всегда на месте.
        */}
        {orderedSections.map((key, idx) => {
          const sec = sectionsByKey[key];
          if (!sec || sec.count === 0) return null;
          const collapsed = sectionPrefs.collapsed.includes(key);
          return (
            <div
              key={key}
              className={`chat-section${dragSection === key ? ' dragging' : ''}`}
              onDragOver={(e) => { if (dragSection) e.preventDefault(); }}
              onDrop={(e) => {
                e.preventDefault();
                if (!dragSection || dragSection === key) return;
                saveSections({ ...sectionPrefs, order: moveItem(orderedSections, dragSection, idx) });
                setDragSection(null);
              }}
            >
              <button
                className="chat-group-head chat-group-toggle"
                draggable
                onDragStart={(e) => { setDragSection(key); e.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => setDragSection(null)}
                onClick={() => saveSections({
                  ...sectionPrefs,
                  collapsed: collapsed ? sectionPrefs.collapsed.filter((k) => k !== key) : [...sectionPrefs.collapsed, key],
                })}
                aria-expanded={!collapsed}
                title={collapsed ? 'Развернуть' : 'Свернуть · перетащите, чтобы переставить'}
              >
                <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={12} />
                {sec.label}
                {collapsed && sec.unread > 0 && <span className="chat-unread chat-section-unread">{sec.unread}</span>}
              </button>
              {!collapsed && sec.rows}
              {key === 'favorites' && notesRow}
            </div>
          );
        })}
        {!sectionsByKey.favorites?.count && notesRow}

        {!chatsLoaded && <div style={{ padding: '4px 8px' }}><SkeletonList rows={5} /></div>}
        {/* в «Непрочитанных» пустота — не «писать некому»: об этом уже говорит строка фильтра */}
        {chatsLoaded && listEmpty && !unreadOnly && (
          query.trim() ? (
            <EmptyState compact icon="search" title="Ничего не нашлось" hint={`По запросу «${query.trim()}» нет ни чатов, ни коллег.`} />
          ) : (<>
            <EmptyState
              compact
              icon="users"
              title="Писать пока некому"
              hint="Здесь переписка и созвоны с командой. Пригласите коллегу — и он появится в этом списке."
              action={user?.role === 'owner' || user?.role === 'manager' ? { label: 'Пригласить коллегу', onClick: () => navigate('/settings/team?add=1') } : undefined}
            />
            <CareEmpty k="chats" />
          </>)
        )}
      </aside>
      )}

      <section className={`chat-view${paneNarrow ? ' chat-view-narrow' : ''}`} ref={chatPaneRef}>
        {/*
          Созвон и внешняя ссылка — постоянно, а не только при открытом чате.
          Человек заходит в раздел, чтобы поговорить; заставлять его сначала выбрать
          собеседника в списке, чтобы появилась кнопка «Созвон», — лишний шаг ровно
          там, где нужна скорость.
        */}
        {/* у QEVO Bot ссылка гостю и созвон не нужны — на телефоне эта строка ломала его шапку */}
        <div className={`chat-view-head${view === 'anthill' ? ' is-hidden' : ''}${active ? ' has-active' : ''}`}>
          {/* #4902 (Борис): «Встречи» — рядом со «Ссылка» и «Созвон», чтобы в меню хватало одного пункта */}
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => navigate({ section: 'chat', view: 'meetings' })} title="Встречи: записи, протоколы, задачи после созвонов">
            <Icon name="record" size={15} /> Встречи
          </button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" aria-pressed={compact} onClick={() => setCompact((v) => !v)}
            title={compact ? 'Обычная лента' : 'Компактная лента: больше сообщений на экране'}>
            <Icon name={compact ? 'maximize' : 'minimize'} size={15} />
          </button>
          <GuestLinkButton
            chats={[...dms, ...groups].map((c) => ({ id: String(c.id), title: c.title ?? 'Чат' }))}
            chatId={activeId ? String(activeId) : null}
            compact
            openKey={guestKey}
          />
          <CallStarter
            chatId={active ? String(active.id) : null}
            kind={active?.kind}
            peerId={active?.peerId}
            disabled={!!inCall}
            onStart={({ memberIds, withAi: ai }) => onCall({
              id: active?.id ?? '',
              title: active?.title ?? 'Созвон',
              memberIds,
              projectId: active?.projectId,
              withAi: ai,
            })}
          />
          {onClose && (
            <button className="ui-btn ui-btn-ghost ui-btn-sm chat-overlay-close" onClick={onClose} title="Закрыть окно чата (Esc)" aria-label="Закрыть окно чата">
              <Icon name="close" size={16} />
            </button>
          )}
        </div>

        {view === 'inbox' && (
          <div className="threads-view">
            <div className="chat-head">
              {sectionBack}
              <span><Icon name="inbox" size={15} /> <b>Входящие</b></span>
              <button
                className="chat-pins-btn"
                disabled={aiBusy}
                onClick={() => { setDigest(null); setAiAnswer(null); setMissedTick((t) => t + 1); }}
                title="Сводка по всем чатам с последнего захода: темы, решения, что ждут от вас"
              >
                <Icon name="sparkles" size={13} /> Что я пропустил
              </button>
            </div>

            <Suspense fallback={null}>
              <ChatInboxPlus missedTick={missedTick} onOpen={(hit) => void openFound(hit)}
                onTaskCreated={(taskId, projectId) => setCardTask({ projectId, taskId })} />
            </Suspense>

            {digest && (
              <div className="ai-digest">
                <div className="ai-digest-head">
                  <Icon name="sparkles" size={13} /> <b>Что вы пропустили</b>
                  <button className="msg-act" onClick={() => setDigest(null)}>Скрыть</button>
                </div>
                <div className="ai-digest-body">{digest}</div>
              </div>
            )}

            {/* Поиск словами: «где Глеб писал пароль от стенда». Обычный поиск ищет
                по буквам, а спрашивают обычно смыслом — и не помнят точных слов. */}
            <div className="ai-ask">
              <input
                className="input"
                value={aiQuery}
                onChange={(e) => setAiQuery(e.target.value)}
                placeholder="Спросить по переписке: где мы решили про авторизацию?"
                onKeyDown={async (e) => {
                  if (e.key !== 'Enter' || !aiQuery.trim()) return;
                  setAiBusy(true); setAiAnswer(null); setDigest(null);
                  try { setAiAnswer(await api.aiSearchChats(aiQuery.trim())); feedback('ai.completed'); }
                  catch (err2) { feedback('error'); setErr(err2 instanceof ApiError ? err2.message : 'ИИ не ответил'); }
                  finally { setAiBusy(false); }
                }}
              />
            </div>

            {aiAnswer && (
              <div className="ai-digest">
                <div className="ai-digest-head">
                  <Icon name="sparkles" size={13} /> <b>Ответ по переписке</b>
                  <button className="msg-act" onClick={() => setAiAnswer(null)}>Скрыть</button>
                </div>
                <div className="ai-digest-body">{aiAnswer.answer}</div>
                {/* Ссылки настоящие: ответ модели без перехода к первоисточнику
                    проверить нельзя, а в рабочей переписке это обязательно. */}
                {aiAnswer.refs.map((r) => (
                  <button
                    key={r.messageId}
                    className="ai-ref"
                    onClick={() => { setView('chat'); void openChat(String(r.chatId)); }}
                  >
                    <b>{r.chat}</b> · {r.author ?? 'система'} · {new Date(r.at).toLocaleDateString('ru-RU')}
                    <span className="dim"> — {r.text.slice(0, 90)}</span>
                  </button>
                ))}
              </div>
            )}
            {inboxTotal === 0 && (
              <EmptyState
                compact
                icon="check"
                title="Всё разобрано"
                hint="Сюда попадает только личное: где позвали по имени, написали в личку, ответили на ваше сообщение или в вашей ветке. Общие чаты считаются отдельно — в списке слева."
              />
            )}
            {inbox && inbox.mentions.length > 0 && (
              <>
                <div className="chat-group-head">Вас упомянули</div>
                {inbox.mentions.map((m: any) => (
                  <button
                    key={m.id}
                    className={`thread-item${m.seen_at ? '' : ' thread-item-new'}`}
                    onClick={() => {
                      // упомянули внутри ветки — открываем саму ветку, а не только чат
                      void openChat(String(m.chat_id)).then(() => (m.thread_root_id
                        ? openThread(String(m.thread_root_id), String(m.chat_id)) : undefined));
                    }}
                  >
                    <span className="thread-item-head">
                      <b>{m.project_name ?? m.chat_title ?? 'Личный диалог'}</b>
                      {!m.seen_at && <span className="chat-unread">новое</span>}
                    </span>
                    <span className="thread-item-body dim">{m.author_name}: {String(m.body ?? '').slice(0, 120)}</span>
                  </button>
                ))}
              </>
            )}
            {inbox && inbox.threads.length > 0 && (
              <>
                <div className="chat-group-head">Ответили в ветке</div>
                {inbox.threads.map((t: any) => (
                  <button
                    key={t.root_id}
                    className="thread-item"
                    onClick={() => { void openChat(String(t.chat_id)).then(() => openThread(String(t.root_id), String(t.chat_id))); }}
                  >
                    <span className="thread-item-head">
                      <b>{t.project_name ?? t.chat_title ?? 'Личный диалог'}</b>
                      <span className="chat-unread">{t.unread}</span>
                    </span>
                    <span className="thread-item-body dim">{t.root_author}: {String(t.root_body ?? '').slice(0, 120)}</span>
                  </button>
                ))}
              </>
            )}
            {inbox && inbox.replies.length > 0 && (
              <>
                <div className="chat-group-head">Ответили вам</div>
                {inbox.replies.map((r: any) => (
                  <button key={r.id} className="thread-item" onClick={() => { void openChat(String(r.chat_id)); }}>
                    <span className="thread-item-head">
                      <b>{r.chat_title ?? r.peer_name ?? r.project_name ?? 'Личный диалог'}</b>
                      <span className="chat-unread">новое</span>
                    </span>
                    <span className="thread-item-body dim">{r.author_name}: {String(r.body ?? '').slice(0, 120)}</span>
                    {/* На что ответили — второй строкой: без этого «да, согласен» ни о чём. */}
                    {r.my_body && (
                      <span className="thread-item-foot dim">в ответ на ваше: {String(r.my_body).slice(0, 80)}</span>
                    )}
                  </button>
                ))}
              </>
            )}
            {inbox && inbox.dms.length > 0 && (
              <>
                <div className="chat-group-head">Личные сообщения</div>
                {inbox.dms.map((c: any) => (
                  <button key={c.id} className="thread-item" onClick={() => { void openChat(String(c.id)); }}>
                    <span className="thread-item-head">
                      <b>{c.peer_name ?? c.title ?? 'Личный диалог'}</b>
                      <span className="chat-unread">{c.unread}</span>
                    </span>
                    <span className="thread-item-body dim">{c.last_author}: {String(c.last_body ?? '').slice(0, 120)}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {view === 'channels' && (
          <div className="threads-view">
            <div className="chat-head">{sectionBack}<span><Icon name="hash" size={15} /> <b>Все каналы</b></span></div>
            {channelList.length === 0 && (
              <EmptyState
                compact
                icon="hash"
                title="Публичных каналов пока нет"
                hint="Канал — общая тема компании: #разработка, #маркетинг, #баги. В публичный входят сами, в закрытый приглашают."
              />
            )}
            {channelList.map((c) => (
              <div key={c.id} className="thread-item channel-item">
                <span className="thread-item-head">
                  <b># {c.title}</b>
                  <span className="dim">{c.members} участн.</span>
                </span>
                {c.description && <span className="thread-item-body dim">{c.description}</span>}
                <span className="thread-item-foot">
                  {c.joined
                    ? <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => { setView('chat'); openChat(String(c.id)); }}>Открыть</button>
                    : <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => join(String(c.id))}>Вступить</button>}
                </span>
              </div>
            ))}
          </div>
        )}

        {view === 'saved' && (
          <div className="threads-view">
            <div className="chat-head">{sectionBack}<span><Icon name="star" size={15} /> <b>Сохранённое</b></span></div>
            {saved.length === 0 && (
              <EmptyState
                compact
                icon="star"
                title="Пока пусто"
                hint="Сохраняйте сообщения, из которых не получается задача: ссылку на макет, доступы, решение по спорному вопросу. Кнопка «Сохранить» — под сообщением."
              />
            )}
            {saved.map((m: any) => (
              <button key={m.id} className="thread-item" onClick={() => { void openChat(String(m.chat_id)); }}>
                <span className="thread-item-head">
                  <b>{m.project_name ?? m.chat_title ?? 'Личный диалог'}</b>
                </span>
                <span className="thread-item-body dim">
                  {m.author_name}: {String(m.body || m.file_name || 'вложение').slice(0, 120)}
                </span>
              </button>
            ))}
          </div>
        )}

        {view === 'threads' && (
          <div className="threads-view">
            <div className="chat-head">{sectionBack}<span><Icon name="chat" size={15} /> <b>Мои ветки</b></span></div>
            {threads.length === 0 && (
              <EmptyState
                compact
                icon="chat"
                title="Веток пока нет"
                hint="Ветка — обсуждение одного сообщения. Нажмите «Ответить в ветке» под любым сообщением, и разговор пойдёт отдельно, не засоряя чат."
              />
            )}
            {threads.map((t) => (
              <button
                key={t.root_id}
                className="thread-item"
                onClick={() => { void openChat(String(t.chat_id)).then(() => openThread(String(t.root_id), String(t.chat_id))); }}
              >
                <span className="thread-item-head">
                  <b>{t.project_name ?? t.chat_title ?? 'Личный диалог'}</b>
                  {t.unread > 0 && <span className="chat-unread">{t.unread}</span>}
                </span>
                <span className="thread-item-body dim">{t.root_author}: {t.root_body.slice(0, 120)}</span>
                <span className="thread-item-foot dim">
                  {t.reply_count} {plural(t.reply_count, 'ответ', 'ответа', 'ответов')}
                  {t.last_reply_at ? ` · ${timeOf(t.last_reply_at)}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}

        {view === 'anthill' && (
          <AnthillPanel
            fullscreen
            session={String(initialChatId) === 'anthill' ? initialThreadId ?? null : null}
            context={context?.taskId
              ? { type: 'task', id: context.taskId }
              : context?.projectId ? { type: 'project', id: context.projectId } : null}
            onClose={onClose ?? (() => setView('chat'))}
            onBack={() => { setView('chat'); setActiveId(null); }}
          />
        )}

        {!active && view === 'chat' && (
          <div className="chat-empty">
            <EmptyState
              icon="chat"
              title="Выберите, кому написать"
              hint="Слева — личные диалоги и группы. Группу, канал или видеоконференцию создаёт кнопка «Создать» над списком. Из любого чата можно позвонить — с ИИ, который запишет разговор."
            />
          </div>
        )}
        {active && view === 'chat' && (
          <>
            {/* #1584: на телефоне открытый поиск занимает шапку целиком — имя собеседника
                и подсказка «введите два знака» налезали друг на друга, а поле сжималось в щель */}
            <div className={`chat-head${inChatSearch ? ' chat-head-searching' : ''}`}>
              {/* Назад к списку: на телефоне переписка занимает весь экран, и вернуться
                  к выбору собеседника иначе нечем. На широком экране кнопки нет. */}
              <button
                className="ui-btn ui-btn-ghost ui-btn-sm chat-back"
                onClick={() => { setActiveId(null); setMessages([]); setThread(null); }}
                title="К списку чатов"
                aria-label="К списку чатов"
              >
                <Icon name="chevron-left" size={16} />
              </button>
              {/*
                Поиск ВНУТРИ открытого чата — как лупа в шапке мессенджера.

                Глобальный поиск слева отвечает на «где это вообще было», а этот —
                на «найди в этом разговоре». Разные вопросы, поэтому и места разные.
              */}
              {inChatSearch && (
                <span className="chat-insearch">
                  <Icon name="search" size={14} />
                  <input
                    className="input"
                    autoFocus
                    placeholder={`Поиск в «${active.title ?? 'чате'}»`}
                    value={inChatQuery}
                    onChange={(e) => setInChatQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') { setInChatSearch(false); setInChatQuery(''); setHighlight(null); return; }
                      // Enter — к более старому совпадению, Shift+Enter — к более новому: как в мессенджерах.
                      if (e.key === 'Enter' && inChatHits.length) {
                        e.preventDefault();
                        goToHit(e.shiftKey
                          ? Math.min(inChatHits.length - 1, inChatPos + 1)
                          : Math.max(0, inChatPos - 1));
                      }
                    }}
                  />
                  <span className={`dim chat-insearch-count${inChatQuery.trim().length < 2 ? ' is-hint' : ''}`}>
                    {inChatQuery.trim().length < 2 ? 'введите два знака'
                      : !inChatHits.length ? 'нет совпадений'
                        : `${inChatPos + 1} из ${inChatHits.length}`}
                  </span>
                  {/* Стрелки — и есть «показать совпадение»: вверх к старому, вниз к новому. */}
                  <button
                    className="ui-btn ui-btn-ghost ui-btn-sm"
                    disabled={!inChatHits.length || inChatPos <= 0}
                    onClick={() => goToHit(inChatPos - 1)}
                    title="Предыдущее совпадение (старее) — Enter"
                    aria-label="Предыдущее совпадение"
                  >
                    <Icon name="arrow-up" size={14} />
                  </button>
                  <button
                    className="ui-btn ui-btn-ghost ui-btn-sm"
                    disabled={!inChatHits.length || inChatPos >= inChatHits.length - 1}
                    onClick={() => goToHit(inChatPos + 1)}
                    title="Следующее совпадение (новее) — Shift+Enter"
                    aria-label="Следующее совпадение"
                  >
                    <Icon name="arrow-down" size={14} />
                  </button>
                  <button
                    className="ui-btn ui-btn-ghost ui-btn-sm"
                    onClick={() => { setInChatSearch(false); setInChatQuery(''); setHighlight(null); }}
                    title="Закрыть поиск"
                    aria-label="Закрыть поиск"
                  >
                    <Icon name="close" size={14} />
                  </button>
                </span>
              )}
              <span className="chat-head-title" style={{ minWidth: 0 }}>
                {active.kind === 'dm' && <span className={`presence ${active.peerOnline ? 'on' : ''}`} title={active.peerOnline ? 'в сети' : 'не в сети'} />}
                <b>{active.title ?? 'Чат'}</b>
                {canRenameChat(active) && (
                  <button className="ui-btn ui-btn-ghost ui-btn-sm chat-rename" onClick={() => void renameChat(active)} title="Переименовать чат" aria-label="Переименовать чат">
                    <Icon name="edit" size={14} />
                  </button>
                )}
                {active.kind === 'dm' && groupFor(active.peerId) && (
                  <span className="chat-row-group">{groupFor(active.peerId)}</span>
                )}
                {/* Чат знает, с какой сущностью CRM он связан, — этим он и отличается
                    от обычного мессенджера: статус и горящие задачи видно сразу. */}
                {active.kind === 'project' && ctx?.project_id && (
                  <>
                    <span className="ui-badge ui-badge-neutral" style={{ marginLeft: 6 }}>
                      {ctx.status === 'archived' ? 'в архиве' : 'проект'}
                    </span>
                    {ctx.client_name && <span className="chat-row-group">{ctx.client_name}</span>}
                    {/* #4902: при открытой правой панели строка сжимается многоточием и не выталкивает кнопки шапки */}
                    <span className="dim chat-ctx" style={{ display: 'block', minWidth: 0, flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {ctx.owner_name && <span style={{ display: 'inline' }} title="Ответственный за проект">ответственный: {ctx.owner_name} · </span>}
                      задач в работе: {ctx.open_tasks}
                      {ctx.overdue > 0 && <span className="chat-ctx-overdue" style={{ display: 'inline' }}> · просрочено: {ctx.overdue}</span>}
                      {ctx.nearest_deadline && <span style={{ display: 'inline' }}> · ближайший срок: {new Date(ctx.nearest_deadline).toLocaleDateString('ru-RU')}</span>}
                    </span>
                    <button
                      className="ui-btn ui-btn-ghost ui-btn-sm"
                      onClick={() => navigate({ section: 'projects', projectId: String(ctx.project_id) })}
                      title="Открыть доску проекта"
                    >
                      <Icon name="board" size={14} /> Проект
                    </button>
                  </>
                )}
                {active.kind === 'project' && !ctx?.project_id && <span className="ui-badge ui-badge-neutral" style={{ marginLeft: 6 }}>проект</span>}
                {/* #5426 п. 2: на телефоне звонок — в этой же строке (верхний ряд «Встречи / Ссылка / Созвон» спрятан) */}
                <button
                  className="ui-btn ui-btn-ghost ui-btn-sm chat-head-call"
                  disabled={!!inCall}
                  title="Начать созвон"
                  aria-label="Начать созвон"
                  onClick={async () => {
                    const ids = active.kind === 'dm' ? (active.peerId ? [String(active.peerId)] : [])
                      : await api.chatMembers(String(active.id)).then((r) => r.members.map((m: { userId: string | number }) => String(m.userId)).filter((id: string) => id !== String(user?.id ?? ''))).catch(() => [] as string[]);
                    onCall({ id: String(active.id), title: active.title ?? 'Созвон', memberIds: ids, projectId: active.projectId, withAi: false });
                  }}
                >
                  <Icon name="phone" size={15} />
                </button>
                {/* Лупа: поиск по этому разговору. */}
                <button
                  className="ui-btn ui-btn-ghost ui-btn-sm chat-head-find"
                  onClick={() => setInChatSearch((v) => !v)}
                  title="Поиск в этом чате"
                  aria-label="Поиск в этом чате"
                >
                  <Icon name="search" size={14} />
                </button>
                {/* Сведения о чате: участники по ролям, материалы, закреплённое, история.
                    Раньше шестерёнка открывала окно только у групп — сайдбар есть у любого чата. */}
                <button
                  className={`ui-btn ui-btn-ghost ui-btn-sm${infoOpen ? ' active' : ''}`}
                  title="Сведения о чате: участники, файлы, закреплённое"
                  aria-label="Сведения о чате"
                  aria-pressed={infoOpen}
                  onClick={() => { setInfoOpen((v) => !v); if (!infoOpen) { setThread(null); clearThreadPending(); } }}
                >
                  <Icon name="info" size={15} />
                </button>
              </span>
              {/* Закреплённое — в шапке: доступы к серверу и ссылку на макет ищут
                  прокруткой на сотню сообщений назад, и это самая частая потеря времени. */}
              {/* «47 непрочитанных» не отвечает на единственный вопрос, который человек
                  задаёт, открывая чат после отпуска: что там решили и что от меня хотят. */}
              {(active.unread > 0 || digest) && (
                <button
                  className="chat-pins-btn"
                  disabled={aiBusy}
                  onClick={async () => {
                    setAiBusy(true); setDigest(null);
                    try { setDigest((await api.chatAiDigest(String(active.id))).text); }
                    catch (e) { setErr(e instanceof ApiError ? e.message : 'ИИ не ответил'); }
                    finally { setAiBusy(false); }
                  }}
                  title="Пересказать непрочитанное в этом чате"
                >
                  <Icon name="sparkles" size={13} /> {aiBusy ? 'Читаю…' : 'Кратко'}
                </button>
              )}
              {pinned.length > 0 && (
                <button className="chat-pins-btn" onClick={() => setPinsOpen((v) => !v)} title="Закреплённые сообщения">
                  <Icon name="flag" size={13} /> <i className="chat-pins-word">Закреплено:</i> {pinned.length}
                </button>
              )}
              {/* Кнопки созвона стоят в шапке раздела — одни на все чаты,
                  чтобы не повторять их в каждой переписке. */}
            </div>
            {/* #4902 п. 9: вкладки рабочего чата; «Файлы» — материалы в сведениях ⓘ */}
            {['project', 'group', 'channel'].includes(active.kind) && (
              <Suspense fallback={null}>
                <ChatTabsBar
                  tab={chatTab === 'files' && !infoOpen ? 'chat' : chatTab}
                  onTab={(t) => { setChatTab(t); setInfoOpen(t === 'files'); if (t !== 'chat') setThread(null); if (t === 'threads') void loadThreads(); }}
                />
              </Suspense>
            )}

            {/*
              Предупреждение, а не бейдж.

              Сотрудник должен видеть, что здесь его читает клиент, ДО того как напишет
              «они опять всё переиграли». Это единственное место, где полоса поперёк
              экрана оправдана: цена ошибки — испорченные отношения с заказчиком.
            */}
            {active.kind === 'external' && (
              <div className="chat-external-warn">
                <Icon name="alert" size={14} />
                Здесь есть человек со стороны — он видит всё, что вы напишете.
                Внутреннее обсуждение ведите в чате проекта.
              </div>
            )}
            {/* #4902 п. 15: ИИ подсказывает ответ клиенту статусом задач — вставляется в поле, отправляет человек */}
            {active.kind === 'external' && (
              <div style={{ padding: '4px 12px' }}>
                <Suspense fallback={null}>
                  <ClientStatusHint chatId={String(active.id)} onInsert={(t) => { setDraft((d) => (d.trim() ? `${d.trimEnd()}\n${t}` : t)); focusComposer(); }} />
                </Suspense>
              </div>
            )}

            {pinsOpen && pinned.length > 0 && (
              <div className="chat-pins" data-pop>
                {pinned.map((m) => (
                  <button key={m.id} className="chat-pin-item" onClick={() => void goToMessage(String(m.id))}>
                    <b>{m.author_name}</b>: {String(m.body || m.file_name || 'вложение').slice(0, 120)}
                  </button>
                ))}
              </div>
            )}

            {digest && (
              <div className="ai-digest">
                <div className="ai-digest-head">
                  <Icon name="sparkles" size={13} /> <b>Кратко о непрочитанном</b>
                  <button className="msg-act" onClick={() => setDigest(null)}>Скрыть</button>
                </div>
                <div className="ai-digest-body">{digest}</div>
              </div>
            )}

            {err && <div className="error-text" style={{ padding: '0 12px' }}>{err}</div>}

            {/*
              Меню сообщения — одно на страницу: и для ленты, и для ветки. Ищем реплику
              в обоих списках, потому что правой кнопкой её могли позвать откуда угодно.
            */}
            {ctxFor && (() => {
              const m = messages.find((x) => String(x.id) === ctxFor.id)
                ?? thread?.messages.find((x) => String(x.id) === ctxFor.id);
              if (!m) return null;
              return (
                <MessageMenu
                  at={ctxFor.at}
                  reactions={REACTIONS}
                  onReact={(emoji) => react(String(m.id), emoji)}
                  onMoreEmoji={(at) => setEmojiFor({ id: String(m.id), at })}
                  items={messageMenuItems(m, String(m.author_id) === String(user?.id), ctxFor.picked, ctxFor.link)}
                  onClose={() => setCtxFor(null)}
                />
              );
            })()}

            <div
              className={`chat-feed${compact ? ' is-compact' : ''}`}
              ref={feedRef}
              // листает сам человек (колесо, палец) — к черте непрочитанного ленту больше не тянем (#4681)
              onWheel={() => { userScrolled.current = true; following.current = 0; }}
              onTouchMove={() => { userScrolled.current = true; following.current = 0; }}
              onScroll={(e) => {
                closePops();
                const el = e.currentTarget;
                onFeedScroll(el);
                if (el.scrollTop < 80) void loadOlder();
                // Низ окна вокруг старого сообщения — не конец переписки: тянем следующую страницу.
                if (hasNewer && el.scrollHeight - el.scrollTop - el.clientHeight < 200) void loadNewer();
              }}
            >
              {navBusy > 0 && <div className="chat-loading-bar" role="progressbar" aria-label="Загрузка" />}
              {olderBusy && <div className="dim chat-older"><span className="spin-sm" /> Загружаю более ранние…</div>}
              {msgLoading && <div style={{ padding: 12 }}><SkeletonList rows={4} /></div>}
              {!msgLoading && messages.length === 0 && (
                <EmptyState
                  compact
                  icon="send"
                  title="Здесь пока пусто"
                  hint={active.kind === 'self'
                    ? 'Пишите сюда что угодно — эти заметки видите только вы.'
                    : active.kind === 'dm'
                    ? 'Напишите первым — собеседник получит уведомление.'
                    : 'Начните обсуждение: сообщение увидят все участники группы.'}
                />
              )}
              {messages.map((m, i) => {
                const mine = String(m.author_id) === String(user?.id);
                const newDay = i === 0 || dayOf(m.created_at) !== dayOf(messages[i - 1].created_at);
                /*
                  Итог созвона — карточкой, а не серой строчкой.

                  Разговор закончился, и его результат должен вернуться туда, где
                  договаривались созвониться: сколько шёл, о чём договорились, что
                  предложено сделать. Иначе разбор оседает в разделе встреч, куда надо
                  специально пойти, и половина договорённостей теряется.
                */
                // #5002: карточки встреч и системные строки без меню — в «Заметках» у них своя кнопка «Удалить»
                const noteDel = active?.kind === 'self' ? (
                  <button className="note-del" onClick={() => { void removeMessage(String(m.id)); }} title="Удалить из заметок">
                    <Icon name="trash" size={12} /> Удалить
                  </button>
                ) : null;
                if (m.proposal_id) {
                  return (
                    <div key={m.id} data-msg={String(m.id)}>
                      {newDay && <div className="chat-day">{dayOf(m.created_at)}</div>}
                      <div className={noteDel ? 'note-wrap' : undefined}><Suspense fallback={<div className="chat-system">{m.body}</div>}><ProposalCard id={String(m.proposal_id)} body={String(m.body ?? '')} /></Suspense>{noteDel}</div>
                    </div>
                  );
                }
                if (m.meeting_id) {
                  const [head, ...rest] = String(m.body ?? '').split('\n');
                  // #4902: итог созвона, личный список задач или сбой — живая карточка (лениво); пока грузится — прежний вид
                  return (
                    <div key={m.id} data-msg={String(m.id)}>
                      {newDay && <div className="chat-day">{dayOf(m.created_at)}</div>}
                      <div className={noteDel ? 'note-wrap' : undefined}>
                      <Suspense fallback={
                      <div className="meet-card">
                        <div className="meet-card-head">
                          <Icon name="record" size={14} /> <b>{head}</b>
                          <span className="chat-time" title={new Date(m.created_at).toLocaleString('ru-RU')}>{stampLabel(m.created_at)}</span>
                        </div>
                        {rest.filter(Boolean).map((line, k) => (
                          <div key={k} className="meet-card-line">{line}</div>
                        ))}
                        <button
                          className="ui-btn ui-btn-ghost ui-btn-sm"
                          onClick={() => navigate({ section: 'chat', view: 'meetings', meetingId: String(m.meeting_id) })}
                          title="Стенограмма, сводка и предложенные задачи"
                        >
                          <Icon name="list" size={13} /> Открыть разбор
                        </button>
                      </div>}>
                        <MeetingChatCard messageId={String(m.id)} meetingId={String(m.meeting_id)} body={String(m.body ?? '')}
                          stamp={stampLabel(m.created_at)} stampTitle={new Date(m.created_at).toLocaleString('ru-RU')} />
                      </Suspense>
                      {noteDel}
                      </div>
                    </div>
                  );
                }
                // системная строка (кого добавили, кто вышел) — без автора и без «пузыря»
                if (!m.author_id && !m.guest_name) {
                  return (
                    <div key={m.id}>
                      {newDay && <div className="chat-day">{dayOf(m.created_at)}</div>}
                      <div className={noteDel ? 'note-wrap' : undefined}><div className="chat-system">{m.body}</div>{noteDel}</div>
                    </div>
                  );
                }
                const isNew = unreadIndex >= 0 && i >= unreadIndex && !mine;
                /*
                  #4825: подряд идущие сообщения одного автора — одним блоком, как в
                  Telegram. Время и галочки под каждой репликой разрывали «облако» на
                  куски: «Если» / «писать» / «по одному» — четыре отдельных пузыря.
                  Теперь имя — у первой реплики блока, время — у последней, пузыри
                  стоят вплотную. Черта «Непрочитанные» и смена дня блок разрывают.
                */
                const grouped = !newDay && unreadFrom !== String(m.id) && joinsChat(messages[i - 1], m);
                const next = messages[i + 1];
                const groupGoesOn = !!next && unreadFrom !== String(next.id) && joinsChat(m, next);
                // строку под пузырём прячем, только если в ней одно время: «изменено», задача, ветка — остаются
                const underQuiet = groupGoesOn && !m.edited_at && !m.reply_count && !m.task_id
                  && !taskDrafts[String(m.id)] && !m.pinned_at && remindFor !== String(m.id);
                return (
                  <div key={m.id} data-msg={String(m.id)}>
                    {newDay && <div className="chat-day">{dayOf(m.created_at)}</div>}
                    {/* Черта, как в Telegram: отсюда и ниже — то, чего вы ещё не видели. */}
                    {unreadFrom === String(m.id) && <div className="chat-unread-line">Непрочитанные сообщения</div>}
                    {/* Время — ПОД плашкой, а не внутри неё: серая строчка на цветном
                        пузыре не читалась вовсе, а место в углу отъедала. */}
                    <div onClickCapture={selClick(m)} className={`chat-line ${mine && !m.is_ai ? 'mine' : ''}${grouped ? ' chat-grouped' : ''}${groupGoesOn ? ' chat-group-on' : ''}${sel ? ` msg-selmode${sel.includes(String(m.id)) ? ' msg-sel-on' : ''}` : ''}${highlight === String(m.id) ? ' chat-found' : ''}${inChatHits.some((h) => h.id === String(m.id)) ? ' chat-match' : ''}${inChatHits[inChatPos]?.id === String(m.id) ? ' chat-match-current' : ''}${isNew ? ' chat-new' : ''}`}>
                      {sel && (
                        <button className="msg-sel" aria-pressed={sel.includes(String(m.id))} aria-label="Выбрать сообщение">
                          <Icon name="check" size={14} />
                        </button>
                      )}
                      <div
                        className={`chat-msg ${mine && !m.is_ai ? 'mine' : ''}${m.is_ai ? ' chat-msg-ai' : ''}`
                          + `${ctxFor?.id === String(m.id) ? ' msg-ctx-open' : ''}`}
                        {...messageMenuProps(m)}
                      >
                        {/*
                          Видимое троеточие — те же действия, что по правой кнопке.
                          Меню, которое открывается только правой кнопкой, для половины
                          людей не существует: заказчик искал «изменить сообщение»
                          десять минут и не нашёл.
                        */}
                        <button
                          className="msg-dots"
                          title="Действия с сообщением"
                          aria-label="Действия с сообщением"
                          onClick={(e) => {
                            e.stopPropagation();
                            const r = e.currentTarget.getBoundingClientRect();
                            setCtxFor({ id: String(m.id), at: { x: r.left, y: r.bottom + 4 }, picked: '' });
                          }}
                        >
                          <Icon name="more" size={14} />
                        </button>
                        {/* «Волшебная палочка» (ТЗ-26): превратить в задачу — на виду, а не в меню */}
                        {!m.is_ai && (
                          <button
                            className="msg-dots msg-wand"
                            title={m.task_id ? `Уже есть задача #${m.task_id} — создать ещё?` : 'Превратить в задачу'}
                            aria-label="Превратить в задачу"
                            onClick={(e) => { e.stopPropagation(); setToTask(m); }}
                          >
                            <Icon name="wand" size={14} />
                          </button>
                        )}
                        {m.is_ai && !grouped && <div className="chat-author"><Icon name="robot" size={11} /> QEVO-бот</div>}
                        {/* Кто именно писал со стороны: через месяц «внешний участник»
                            без имени в переписке не значит ничего. */}
                        {m.guest_name && !grouped && (
                          <div className="chat-author chat-author-guest">
                            <Icon name="user" size={11} /> {m.guest_name} · внешний участник
                          </div>
                        )}
                        {m.pinned_at && <span className="chat-pin-mark" title="Закреплено в шапке чата"><Icon name="flag" size={11} /></span>}
                        {!mine && !m.is_ai && !grouped && active.kind !== 'dm' && <div className="chat-author">{m.author_name}</div>}
                        {/* Шапка ответа: кому отвечают и что именно сказали. Нажатие
                            ведёт к исходной реплике — иначе цитата обрывается ни на чём. */}
                        {/*
                          Ответ ВСЕГДА показывает, на что отвечают.

                          Раньше блок рисовался, только если пришёл текст цитаты, — а он
                          пустой, когда отвечают на сообщение без слов (один снимок) или
                          когда кусок не сохранился. Ответ висел сам по себе, и понять, к
                          чему он, было нельзя (жалоба заказчика).
                        */}
                        {/* Пересланное: чьи это слова на самом деле. */}
                        {m.forwarded_author && (
                          <div className="msg-forwarded">
                            <Icon name="reply" size={11} /> Переслано от {m.forwarded_author}
                          </div>
                        )}
                        {m.reply_to_id && (
                          <button
                            className="msg-quote"
                            onClick={() => void goToQuoted(String(m.reply_to_id), m.reply_body)}
                            title="Перейти к исходному сообщению"
                          >
                            <b className="msg-quote-author">{m.reply_author ?? 'Собеседник'}</b>
                            <span className="msg-quote-text">
                              {String(m.reply_body ?? '').trim().slice(0, 200) || 'вложение'}
                            </span>
                          </button>
                        )}
                        {/* Ссылку в переписке нажимают, а не выделяют и копируют:
                            разбор тот же, что в карточке задачи. */}
                        {m.body && editing !== String(m.id) && (
                          <MessageText
                            text={translated(m)?.text ?? callNoteText(String(m.body), m.created_at)}
                            className="chat-body"
                            mark={quoteMark?.id === String(m.id) ? quoteMark.text : null}
                            // перевод делался по тексту с уже спрятанными секретами — отрезки оригинала к нему не подходят
                            secrets={translated(m) ? undefined : m}
                          />
                        )}
                        {editing !== String(m.id) && translateNote(m)}
                        {m.body && editing !== String(m.id) && (
                          <Suspense fallback={null}><LinkCards
                            text={m.body} messageId={String(m.id)} hidden={!!m.cards_hidden} mine={String(m.author_id) === String(user?.id)}
                            onHide={(h) => setCardsHidden(String(m.id), h)}
                          /></Suspense>
                        )}
                        {String(m.id) === driveMsgId && <Suspense fallback={null}><DriveHint /></Suspense>}
                        {/* #4902 п. 7–8: карточка поручений и ответ из контекста под сообщением */}
                        {m.body && editing !== String(m.id) && (
                          <Suspense fallback={null}><MessageActions
                            messageId={String(m.id)} body={String(m.body)} isAi={!!m.is_ai} createdAt={m.created_at}
                            mine={String(m.author_id) === String(user?.id)} meId={String(user?.id ?? '')}
                            mode={actMode(String(m.id))} onClose={() => actClose(String(m.id))} noAutoTasks={catcherOn}
                          /></Suspense>
                        )}
                        {/* Правка своего сообщения — прямо в пузыре: уводить человека
                            в отдельное окно ради опечатки незачем. */}
                        {editing === String(m.id) && (
                          <div
                            className="chat-edit"
                            /*
                              Esc отменяет правку — но только если подсказка «@» закрыта:
                              в открытом списке Esc закрывает его и отмечает событие
                              обработанным, иначе один Esc делал бы два дела сразу.
                            */
                            onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) stopEditing(editing); }}
                          >
                            {/*
                              Правим тем же полем, что и пишем.

                              Простая textarea не знала «@»: дописать упоминание в уже
                              отправленном сообщении было нельзя — приходилось удалять и
                              писать заново. Поле одно и то же, значит и повадки одни.
                            */}
                            <MentionField
                              value={editText}
                              users={mentionUsers}
                              onChange={setEditText}
                              onMention={(userId) => {
                                if (userId === 'ai') return;
                                setMentioned((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
                              }}
                              rows={2}
                              autoGrow
                              onEnter={() => { void saveEdit(String(m.id)); }}
                            />
                            <div className="chat-edit-actions">
                              <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => saveEdit(String(m.id))}>Сохранить</button>
                              <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => stopEditing(editing)}>Отмена</button>
                            </div>
                          </div>
                        )}
                        {/* Ссылкой файл открыть было нельзя: он за авторизацией и отдавал 401.
                            Картинка теперь видна сразу, остальное скачивается по нажатию. */}
                        {/* Несколько картинок — одно сообщение, как в мессенджерах.
                            Старые сообщения приходят с одним файлом и показываются так же. */}
                        {(m.files?.length ? m.files : m.file_id ? [{ fileId: String(m.file_id), name: m.file_name ?? 'файл' }] : []).map((f) => (
                          <ChatAttachment
                            key={f.fileId}
                            fileId={f.fileId}
                            fileName={f.name ?? 'файл'}
                            onOpen={() => openPreview(messages, String(f.fileId))}
                          />
                        ))}
                        {m.transcript_status === 'running' ? (
                          <div className="chat-transcript" role="status">
                            Расшифровываю <span className="chat-typing-dots" aria-hidden="true"><i /><i /><i /></span>
                          </div>
                        ) : clipKindOf(m.file_name) === 'voice' && m.transcript && m.transcript !== m.body ? (
                          null // #4902 п. 14: текст голосового, кратко и «Текст целиком» — в ClipInsight ниже
                        ) : m.transcript && m.transcript !== m.body ? (
                          // #4719: голосовое осталось голосовым — текст под ним, раскрыт: его попросили
                          <details className="chat-transcript" open={m.body === 'Голосовое сообщение'}>
                            <summary>Текст</summary>
                            <div>{m.transcript}</div>
                          </details>
                        ) : m.body === 'Голосовое сообщение' && m.file_id && activeId && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-ghost ui-btn-sm"
                            title="Расшифровать голосовое в текст"
                            onClick={() => { void transcribeVoice(activeId, String(m.id)); }}
                          >
                            <Icon name="file" size={14} /> В текст
                          </button>
                        )}
                        {/* #4902 п. 14: голосовое и запись экрана → кратко, метки, задача-баг, «Ответить голосом» */}
                        {m.file_id && activeId && clipKindOf(m.file_name) && (
                          <Suspense fallback={null}>
                            <ClipInsight
                              chatId={activeId}
                              messageId={String(m.id)}
                              kind={clipKindOf(m.file_name)!}
                              transcript={m.transcript}
                              status={m.transcript_status}
                              onVoiceReply={() => {
                                setReplyTo({ id: String(m.id), author: m.author_name ?? m.guest_name ?? 'Собеседник', excerpt: String(m.transcript || m.body || 'Голосовое сообщение').slice(0, 600) });
                                if (!clip.recording) void clip.start('voice', activeId);
                              }}
                            />
                          </Suspense>
                        )}
                      </div>
                      {learnedIn(m.body) && <Suspense fallback={null}><LearnDigestCard id={learnedIn(m.body)!} /></Suspense>}
                      {/* Поставленные реакции видны всегда: в них весь смысл — ответить
                          «понял», не засоряя переписку и не будя всех уведомлением. */}
                      {(m.reactions ?? []).length > 0 && (
                        <div className={`chat-reactions ${mine ? 'mine' : ''}`}>
                          {(m.reactions ?? []).map((r) => (
                            <button
                              key={r.emoji}
                              className={r.mine ? 'reaction mine' : 'reaction'}
                              onClick={() => react(String(m.id), r.emoji)}
                              title={r.mine ? 'Снять свою реакцию' : 'Поддержать'}
                            >
                              {r.emoji} {r.count}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className={`chat-under${underQuiet ? ' chat-under-quiet' : ''}`}>
                        <span className="chat-time" title={new Date(m.created_at).toLocaleString('ru-RU')}>{stampLabel(m.created_at)}</span>
                        {m.edited_at && <span className="dim chat-under-mark" title="Сообщение изменено">изменено</span>}
                        {/*
                          Две галочки — как в мессенджерах: одна «отправлено», две
                          «прочитали все собеседники». Считается по отметке «был в чате
                          после этого сообщения»: отдельной записи на каждое прочтение
                          ради галочки заводить незачем.

                          В чате проекта участников поимённо нет — там показываем одну
                          галочку и не врём про прочтение.
                        */}
                        {/* #5063: в группе (собеседников больше одного) — кто прочитал, по нажатию */}
                        {mine && !m.is_ai && (m.others ?? 0) > 1 && activeId && (
                          <Suspense fallback={null}>
                            <ReadTicks chatId={String(activeId)} messageId={String(m.id)} readBy={m.read_by ?? 0} others={m.others ?? 0} />
                          </Suspense>
                        )}
                        {mine && !m.is_ai && (m.others ?? 0) <= 1 && (
                          (m.others ?? 0) > 0 && (m.read_by ?? 0) >= (m.others ?? 0) ? (
                            <span className="chat-ticks read" title={`Прочитали все (${m.read_by})`}>
                              <Icon name="check" size={12} /><Icon name="check" size={12} />
                            </span>
                          ) : (
                            <span
                              className="chat-ticks"
                              title={(m.others ?? 0) > 0
                                ? `Прочитали ${m.read_by ?? 0} из ${m.others}`
                                : 'Отправлено'}
                            >
                              <Icon name="check" size={12} />
                              {(m.read_by ?? 0) > 0 && <Icon name="check" size={12} />}
                            </span>
                          )
                        )}



                        {/* Ответы в ветке — не действие, а состояние разговора:
                            строчка остаётся на виду, её не прячут в меню. */}
                        {!!m.reply_count && (
                          <button className="chat-thread-link" onClick={() => openThread(String(m.id))}>
                            <Icon name="chat" size={12} /> {m.reply_count} {plural(m.reply_count, 'ответ', 'ответа', 'ответов')}
                          </button>
                        )}
                        {!!m.task_id && (
                          <button
                            className="chat-thread-link"
                            onClick={() => openTask(m)}
                            title={m.task_title ?? 'Открыть задачу'}
                          >
                            <Icon name="check" size={12} /> Задача #{m.task_id}
                          </button>
                        )}
                        {/*
                          По этой фразе уже делают задачу. Видно всем участникам: пока
                          бот ждёт ответа о проекте, по ней не должны завести вторую.
                        */}
                        {taskDrafts[String(m.id)] && (
                          <button
                            className="chat-thread-link"
                            onClick={() => setToTask(m)}
                            title="Открыть черновик задачи"
                          >
                            <Icon name="sparkles" size={12} />
                            {taskDrafts[String(m.id)].status === 'needs_clarification'
                              ? ' Жду ответ: к какому проекту?'
                              : taskDrafts[String(m.id)].status === 'analyzing'
                                ? ' ИИ разбирает сообщение…'
                                : ' Черновик задачи готов'}
                            {/* #1554: куда и кому уйдёт задача — видно сразу, без открытия черновика */}
                            {taskDrafts[String(m.id)].status !== 'analyzing' && (taskDrafts[String(m.id)].projectId || taskDrafts[String(m.id)].assigneeId) && (
                              <span className="dim">
                                {' → '}{taskDrafts[String(m.id)].projectId ? (taskDrafts[String(m.id)].projectName ?? 'проект выбран') : 'без проекта'}
                                {taskDrafts[String(m.id)].assigneeName ? ` · ${taskDrafts[String(m.id)].assigneeName}` : ''}
                              </span>
                            )}
                          </button>
                        )}
                        {!m.task_id && catcherBy.get(String(m.id)) && (
                          <CatcherPlaque
                            cards={catcherBy.get(String(m.id))!}
                            onChanged={() => loadCatcher(activeId)}
                            onEdit={(c) => { setCatcherEdit(c.id); setToTask(m); }}
                            onCreated={(taskId, c) => {
                              setMessages((prev) => prev.map((x) => (String(x.id) === String(m.id) ? { ...x, task_id: taskId, task_title: c.title } : x)));
                            }}
                          />
                        )}
                        {m.pinned_at && <span className="dim chat-under-mark"><Icon name="flag" size={11} /> закреплено</span>}

                        {/* Выбор времени напоминания разворачивается на месте: отдельное
                            окно ради четырёх вариантов — лишний шаг. */}
                        {remindFor === String(m.id) && (
                          <span className="chat-remind-pick" onClick={(e) => e.stopPropagation()}>
                            {remindOptions().map((o) => (
                              <button key={o.key} className="chat-thread-link" onClick={() => remind(String(m.id), o.at)}>
                                {o.label}
                              </button>
                            ))}
                            <button className="chat-thread-link chat-thread-new" onClick={() => setRemindFor(null)}>Отмена</button>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {newerBusy && <div className="dim chat-older"><span className="spin-sm" /> Загружаю более новые…</div>}
              {/* Отправленное, на которое сервер ещё не ответил: видно сразу, а не через секунды загрузки */}
              {outbox.map((o) => (
                <div key={o.key} className="chat-line mine msg-queued">
                  <div className="chat-msg mine msg-sending">
                    {o.text && <MessageText text={o.text} className="chat-body" />}
                    {o.files > 0 && (
                      <div className="msg-outbox-files">
                        <Icon name="paperclip" size={13} /> {o.files} {o.files % 10 === 1 && o.files % 100 !== 11 ? 'файл' : [2, 3, 4].includes(o.files % 10) && ![12, 13, 14].includes(o.files % 100) ? 'файла' : 'файлов'}
                      </div>
                    )}
                  </div>
                  <div className="chat-under">
                    <span className="chat-time"><span className="spin-sm" /> {o.files ? 'загружаю…' : 'отправляется…'}</span>
                  </div>
                </div>
              ))}
              {/* Написанное без сети: висит в ленте своим пузырём, пока не уйдёт из очереди (волна 9) */}
              {queued.map((q) => (
                <div key={q.id} className="chat-line mine msg-queued">
                  <div className="chat-msg mine msg-sending">
                    <MessageText text={String((q.body as { body?: string })?.body ?? '')} className="chat-body" />
                  </div>
                  <div className="chat-under">
                    <span className="chat-time">{q.status === 'pending' ? 'ожидает сети' : 'не отправлено'}</span>
                  </div>
                </div>
              ))}
              {/*
                «Вниз» — как в мессенджерах (задача #1362).

                Появляется, когда человек отмотал ленту вверх, и уносит к последним
                репликам одним нажатием. Пришедшее, пока он читал старое, показано
                числом: без него непонятно, ради чего возвращаться. Прилипает к низу
                самой ленты, а не к окну: над полем ввода бывает строка ответа, правки
                или вложений — кнопка не должна закрывать её крестик (#4885).
              */}
              {(!atBottom || hasNewer) && (
                <div className="chat-jump-dock">
                  <button
                    className="chat-jump"
                    onClick={() => scrollToBottom()}
                    title="К последним сообщениям"
                    aria-label="К последним сообщениям"
                  >
                    <Icon name="chevron-down" size={18} />
                    {missed > 0 && <span className="chat-jump-count">{missed > 99 ? '99+' : missed}</span>}
                  </button>
                </div>
              )}
            </div>


            {/* Идёт запись — это должно быть видно без сомнений: человек говорит вслух,
                и «пишется или нет» он обязан понимать сразу. */}
            {(clip.recording || clipBusy || clip.error) && (
              <div className="chat-clip-state" role="status">
                {clip.recording && (
                  <>
                    <span className="chat-clip-dot" aria-hidden="true" />
                    {clip.recording === 'voice' ? 'Говорите…' : 'Идёт запись экрана…'}
                    <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={clip.stop}>Отправить</button>
                  </>
                )}
                {clip.sending && <span className="dim">Отправляю… {Math.round(clip.progress * 100)}%</span>}
                {clip.error && <span className="error-text">{clip.error}</span>}
                {clip.failed && (
                  <>
                    <span className="error-text">{clip.failed}</span>
                    <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => void clip.retry()}>Повторить</button>
                  </>
                )}
                {(clip.recording || clipBusy) && <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={clip.cancel}>Отменить</button>}
              </div>
            )}

            {/* Вложение перед отправкой: видно, что именно уйдёт, и можно подписать.
                Отправлять вслепую — верный способ прислать не тот скриншот. */}
            {pending.length > 0 && (
              <div className="chat-pending">
                {pending.map((p, i) => (
                  <span key={`${p.file.name}-${i}`} className="chat-pending-item">
                    {p.url
                      ? <img className="chat-pending-img" src={p.url} alt={p.file.name} />
                      : <Icon name="paperclip" size={16} />}
                    <span className="chat-pending-name">
                      {p.file.name} <span className="dim">· {humanSize(p.file.size)}</span>
                    </span>
                    <button
                      className="ui-btn ui-btn-ghost ui-btn-sm"
                      onClick={() => dropPending(i)}
                      title="Убрать это вложение"
                      aria-label="Убрать вложение"
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </span>
                ))}
                {pending.length > 1 && (
                  <button className="chat-thread-link" onClick={clearPending}>Убрать все ({pending.length})</button>
                )}
              </div>
            )}

            {/*
              Строка «печатает» стоит ВСЕГДА, просто пустая.

              Раньше она появлялась и исчезала вместе с собеседником, а вместе с ней
              прыгало поле ввода и вся лента — заказчик назвал это раздражающим. Место
              под неё занято постоянно, поэтому ничего не сдвигается.
            */}
            <div className="chat-typing" aria-live="polite">
              {typingNames.length > 0 && (
                <>
                  <span className="chat-typing-dots" aria-hidden="true"><i /><i /><i /></span>
                  {typingNames.length === 1 ? `${typingNames[0]} печатает…` : `${typingNames.slice(0, 2).join(', ')}${typingNames.length > 2 ? ` и ещё ${typingNames.length - 2}` : ''} печатают…`}
                </>
              )}
            </div>
            {/* Контекст страницы: задача или проект под окном — в чат одной кнопкой (ТЗ-5, раздел 30). */}
            {overlay && context && (context.taskId || context.projectId) && (
              <div className="chat-context-row">
                {context.taskId && (
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => void shareContext('task', String(context.taskId))} title="Отправить карточку задачи в этот чат">
                    <Icon name="check-circle" size={13} /> Отправить задачу #{context.taskId}
                  </button>
                )}
                {context.projectId && !context.taskId && (
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => void shareContext('project', String(context.projectId))} title="Отправить карточку проекта в этот чат">
                    <Icon name="board" size={13} /> Отправить проект
                  </button>
                )}
              </div>
            )}
            {/* Кому отвечаем — видно над полем, с именем, куском реплики и отменой. */}
            {replyTo && (
              <div className="comment-reply-to chat-reply-to">
                <Icon name="reply" size={13} />
                <span className="reply-to-body">
                  <b>{replyTo.author}</b>
                  <span className="dim"> · {replyTo.excerpt.slice(0, 120)}</span>
                </span>
                <button className="msg-act" onClick={() => setReplyTo(null)} title="Не отвечать" aria-label="Отменить ответ">
                  <Icon name="close" size={13} />
                </button>
              </div>
            )}
            {/* Собеседник в глубоком фокусе — честно сказать и дать «постучать» (ТЗ-16). */}
            {active?.kind === 'dm' && active.peerId && (
              <DeepFocusGuard peerId={String(active.peerId)} peerName={active.title ?? ''} />
            )}
            {sel && (
              <Suspense fallback={null}>
                <ChatSelectBar
                  chatId={String(activeId)}
                  selected={selected}
                  userId={user?.id}
                  onForward={() => setForwardOf({ ids: selected.map((m) => String(m.id)), preview: selected.map((m) => m.body || 'вложение').join(' · ') })}
                  onTasks={() => {
                    const ids = selected.filter((m) => !m.is_ai && m.body).map((m) => String(m.id)).slice(0, 10);
                    if (ids.length) setActFor({ id: ids[0], mode: 'tasks', ids });
                    setSel(null);
                  }}
                  onDeleted={(gone) => setMessages((list) => list.filter((m) => !gone.has(String(m.id))))}
                  onDone={() => setSel(null)}
                />
              </Suspense>
            )}
            <div
              className="chat-input"
              style={sel ? { display: 'none' } : undefined}
              // Файл можно и перетащить — то же действие, что и вставка из буфера.
              onDragOver={(e) => e.preventDefault()}
              // Перетащить можно и пачку: снимки экрана носят по нескольку сразу.
              onDrop={(e) => {
                const list = Array.from(e.dataTransfer.files ?? []);
                if (list.length) { e.preventDefault(); void attach(list); }
              }}
            >
              <label className="ui-btn ui-btn-ghost ui-btn-sm" title="Прикрепить файл" style={{ cursor: 'pointer' }}>
                <Icon name="paperclip" size={16} />
                {/* multiple: выбрать сразу несколько снимков — обычное дело, а уходил только первый. */}
                <input
                  type="file"
                  hidden
                  multiple
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    if (list.length) void attach(list);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
              {/*
                Подсказка по «@» — как в ленте компании и в чате задачи.
                Позвать человека по имени в чате на сто сообщений в день — единственный
                способ до него достучаться; сам он это сообщение не найдёт.
              */}
              {/* Смайл рядом с полем: за эмодзи не должно приходиться лезть в меню сообщения. */}
              {!phoneInput && <button
                className="ui-btn ui-btn-ghost ui-btn-sm"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setEmojiFor({ id: null, at: { x: r.left, y: r.top } });
                }}
                title="Эмодзи"
                aria-label="Эмодзи"
              >
                <Icon name="smile" size={16} />
              </button>}
              <MentionField
                className="chat-mention-input"
                focusKey={composerFocus}
                value={draft}
                users={mentionUsers}
                everyone={!!active && active.kind !== 'dm' && active.kind !== 'self'}
                onChange={(v) => { setDraft(v); if (v.trim()) noteTyping(); }}
                onMention={(userId) => {
                  if (userId === 'ai') return; // помощник участником чата не становится
                  setMentioned((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
                }}
                placeholder={pending.length ? 'Подпись к вложению…' : 'Сообщение… «@» — позвать по имени'}
                onEnter={send}
                // Enter отправляет, Shift+Enter или Ctrl+Enter переносит строку — как в мессенджерах.
                autoGrow
              />
              {/*
                Второстепенные действия — AI голосом, запись экрана, отложить.

                В окне поверх CRM они не помещаются в строку: поле ввода сжималось до
                щели, а кнопки стояли лесенкой — заказчик назвал это «бардак». Там они
                живут за одной кнопкой «+», в разделе — как раньше, в ряд.
              */}
              {/* #5426 п. 6: на телефоне — тоже за «+»: в строке остаются скрепка, поле, микрофон и «Отправить» */}
              {(overlay || phoneInput) && (
                <button
                  className={`ui-btn ui-btn-ghost ui-btn-sm${extraOpen ? ' active' : ''}`}
                  onClick={() => setExtraOpen((v) => !v)}
                  title={extraOpen ? 'Скрыть действия' : 'Ещё: AI голосом, запись экрана, отложить'}
                  aria-label="Ещё действия"
                  aria-expanded={extraOpen}
                >
                  <Icon name={extraOpen ? 'close' : 'plus'} size={16} />
                </button>
              )}
              <span className={`chat-input-extra${overlay || phoneInput ? ' chat-input-extra-overlay' : ''}${extraOpen ? ' open' : ''}`}>
              {/* Спросить помощника голосом: вопрос расшифровывается и уходит как «@AI». */}
              <button
                className={aiVoice.recording ? 'ui-btn ui-btn-primary ui-btn-sm' : 'ui-btn ui-btn-ghost ui-btn-sm'}
                {...aiHold.bind}
                disabled={aiBusy || aiVoice.transcribing || !!clip.recording}
                title={aiVoice.recording ? 'Остановить и спросить' : aiVoice.transcribing ? 'Расшифровываю вопрос…' : 'Спросить ИИ голосом'}
                aria-label="Спросить ИИ голосом"
              >
                <Icon name={aiVoice.recording ? 'stop' : 'robot'} size={16} />
              </button>
              {/* Запись экрана: «вот нажимаю кнопку, и всё зависает» показать проще,
                  чем описать словами. Из такого сообщения потом делают задачу. */}
              <button
                className={clip.recording === 'screen' ? 'ui-btn ui-btn-primary ui-btn-sm' : 'ui-btn ui-btn-ghost ui-btn-sm'}
                onClick={() => (clip.recording ? clip.stop() : activeId && clip.start('screen', activeId))}
                disabled={clipBusy}
                title={clip.recording === 'screen' ? 'Остановить и отправить' : 'Записать экран с голосом'}
                aria-label="Записать экран"
              >
                <Icon name="screen" size={16} />
              </button>
              {/*
                Полоска «отложено: N» над полем — как в мессенджерах.

                Раньше здесь висели сами сообщения строчками, и что с ними делать
                было непонятно. Теперь одна строка открывает окно, где отложенные
                показаны как сообщения: отправить сейчас, перенести, удалить.
              */}
              {scheduled.length > 0 && (
                <button className="chat-later-queue" onClick={() => setQueueOpen(true)}>
                  <Icon name="clock" size={12} />
                  Отложено: {scheduled.length} · ближайшее {laterLabel(scheduled[0])}
                </button>
              )}
              {/*
                Отправить позже — как в мессенджерах.

                Рядом с «отправить», а не в меню: решение «сейчас или потом»
                принимают в тот же момент, что и решение отправить.
              */}
              <span className="chat-later">
                <button
                  className="ui-btn ui-btn-ghost ui-btn-sm chat-later-btn"
                  onClick={() => setLaterOpen((v) => !v)}
                  disabled={!draft.trim()}
                  title="Отправить позже — напомнить о встрече, написать утром"
                  aria-label="Отправить позже"
                >
                  <Icon name="clock" size={16} />
                </button>
                {laterOpen && (
                  <span className="chat-later-pick" data-pop onClick={(e) => e.stopPropagation()}>
                    {/*
                      Два способа и всё.

                      Готовые варианты («через час», «завтра утром») убраны по просьбе
                      заказчика: они угадывают за человека, а он обычно знает точное
                      время — за полчаса до планёрки, в девять утра каждый день.
                    */}
                    <span className="later-mode">
                      <button
                        className={`view-btn${laterRepeat === 'none' ? ' active' : ''}`}
                        onClick={() => setLaterRepeat('none')}
                      >
                        Один раз
                      </button>
                      <button
                        className={`view-btn${laterRepeat === 'daily' ? ' active' : ''}`}
                        onClick={() => setLaterRepeat('daily')}
                      >
                        Каждый день
                      </button>
                    </span>

                    {laterRepeat === 'none' ? (
                      <label className="chat-later-own">
                        <span className="dim">Дата и время</span>
                        <DateInput
                          type="datetime-local"
                          className="input"
                          value={laterAt}
                          onChange={(e) => setLaterAt(e.target.value)}
                        />
                      </label>
                    ) : (
                      <label className="chat-later-own">
                        <span className="dim">Время — каждый день</span>
                        <DateInput
                          type="time"
                          className="input"
                          value={laterTime}
                          onChange={(e) => setLaterTime(e.target.value)}
                        />
                      </label>
                    )}

                    <span className="later-actions">
                      <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={confirmLater}>Отложить</button>
                      <button className="chat-thread-link chat-thread-new" onClick={() => setLaterOpen(false)}>Отмена</button>
                    </span>
                  </span>
                )}
              </span>
              </span>
              {/* #5765: всегда на виду, слева от «Отправить» — и на телефоне, и в окне поверх CRM.
                  Голосовое: сказать быстрее, чем напечатать, — но только если сказанное
                  потом можно найти. Расшифровка приходит с сервера в тело сообщения. */}
              <button
                className={`${clip.recording === 'voice' ? 'ui-btn ui-btn-primary ui-btn-sm' : 'ui-btn ui-btn-ghost ui-btn-sm'} chat-voice-btn`}
                {...voiceHold.bind}
                disabled={clipBusy}
                title={clip.recording === 'voice' ? 'Отпустите — отправлю; вверх — отменить' : 'Голосовое сообщение — удерживайте и говорите'}
                aria-label="Голосовое сообщение"
              >
                <Icon name={clip.recording === 'voice' ? 'stop' : 'mic'} size={16} />
              </button>
              <button
                className="ui-btn ui-btn-primary ui-btn-sm"
                onClick={send}
                disabled={!draft.trim() && !pending.length}
                title="Отправить"
              >
                <Icon name="send" />
              </button>
            </div>
          </>
        )}
      </section>

      {/*
        Ветка — третьей колонкой, а не поверх переписки: обсуждение одного сообщения
        ведут, не теряя из виду сам чат. На узком экране колонка закрывает ленту,
        иначе обе становятся нечитаемыми.
      */}
      {infoOpen && active && !thread && (
        <ChatInfoPanel
          chatId={String(active.id)}
          meId={String(user?.id ?? '')}
          users={users}
          onClose={() => setInfoOpen(false)}
          onJumpTo={(messageId) => void openFound({ chatId: String(active.id), messageId, threadRootId: null })}
          onWriteTo={(userId) => void writeTo(userId)}
          canCall={!inCall}
          onCall={(memberIds) => onCall({ id: String(active.id), title: active.title ?? 'Созвон', memberIds, projectId: active.projectId })}
          onMention={(name) => setDraft((d) => `${d}${d && !d.endsWith(' ') ? ' ' : ''}@${name} `)}
          onChanged={reload}
          onLeft={() => { setInfoOpen(false); setActiveId(null); setMessages([]); reload(); }}
          onTasksOf={(userId) => {
            navigate({ section: 'tasks', view: 'all' });
            // реестр слушает и ставит фильтр по исполнителю
            window.dispatchEvent(new CustomEvent('teamcrm:tasks-of', { detail: { userId } }));
          }}
          onCalendar={() => navigate({ section: 'calendar' })}
          openMaterials={chatTab === 'files'}
        />
      )}
      {/* #4902 п. 9: панель вкладки — тот же правый слот, что у сведений и ветки */}
      {active && !infoOpen && !thread && ['threads', 'decisions', 'tasks', 'meetings'].includes(chatTab) && (
        <Suspense fallback={null}>
          <ChatTabPane
            tab={chatTab}
            chatId={String(active.id)}
            threads={threads}
            onClose={() => setChatTab('chat')}
            onJumpTo={(messageId) => void openFound({ chatId: String(active.id), messageId, threadRootId: null })}
            onOpenThread={(rootId) => void openThread(rootId, String(active.id), true)}
            canCall={!inCall}
            onCall={(memberIds) => onCall({ id: String(active.id), title: active.title ?? 'Созвон', memberIds, projectId: active.projectId })}
          />
        </Suspense>
      )}
      {thread && (
        <section
          className="chat-thread"
          ref={threadPaneRef}
          // Файл, брошенный на ветку, — в ветку (#1556): раньше браузер просто открывал его.
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
          onDrop={(e) => { const list = Array.from(e.dataTransfer.files ?? []); if (list.length) { e.preventDefault(); e.stopPropagation(); attachToThread(list); } }}
        >
          <div className="chat-head">
            <span><Icon name="chat" size={15} /> <b>Ветка обсуждения</b></span>
            <button
              className="ui-btn ui-btn-ghost ui-btn-sm"
              onClick={() => { setThread(null); clearThreadPending(); }}
              title="Закрыть ветку"
              aria-label="Закрыть ветку"
            >
              <Icon name="close" size={15} />
            </button>
          </div>
          <div className="chat-feed" onScroll={closePops}>
            {thread.messages.map((m, i) => (
              <div key={m.id} className={i === 0 ? 'thread-root' : ''}>
                <div className="chat-line">
                  <div
                    className={`chat-msg${ctxFor?.id === String(m.id) ? ' msg-ctx-open' : ''}`}
                    {...messageMenuProps(m)}
                  >
                    <div className="chat-author">{m.author_name}</div>
                    {/* Ссылки кликаются и здесь: ветка — такая же переписка. */}
                    {m.body && editing !== String(m.id) && <MessageText text={translated(m)?.text ?? m.body} className="chat-body" secrets={translated(m) ? undefined : m} />}
                    {editing !== String(m.id) && translateNote(m)}
                    {/* #4902 п. 7–8: и в ветке — поручения и ответ из контекста */}
                    {m.body && editing !== String(m.id) && (
                      <Suspense fallback={null}><MessageActions
                        messageId={String(m.id)} body={String(m.body)} isAi={!!m.is_ai} createdAt={m.created_at}
                        mine={String(m.author_id) === String(user?.id)} meId={String(user?.id ?? '')}
                        mode={i > 0 ? actMode(String(m.id)) : null} onClose={() => actClose(String(m.id))} noAutoTasks={catcherOn}
                      /></Suspense>
                    )}
                    {/*
                      Правка своего сообщения — и в ветке тоже.

                      Пункт «Изменить» в меню был, а поля правки здесь не было:
                      человек нажимал и не получал ничего. Разметка та же, что в
                      ленте: Enter сохраняет, Esc отменяет.
                    */}
                    {editing === String(m.id) && (
                      <div
                        className="chat-edit"
                        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) stopEditing(editing); }}
                      >
                        {/* Правим тем же полем, что и пишем: «@» должно работать и здесь. */}
                        <MentionField
                          value={editText}
                          users={mentionUsers}
                          onChange={setEditText}
                          onMention={(userId) => {
                            if (userId === 'ai') return;
                            setMentioned((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
                          }}
                          rows={2}
                          autoGrow
                          onEnter={() => { void saveEdit(String(m.id)); }}
                        />
                        <div className="chat-edit-actions">
                          <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => saveEdit(String(m.id))}>Сохранить</button>
                          <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => stopEditing(editing)}>Отмена</button>
                        </div>
                      </div>
                    )}
                    {(m.files?.length ? m.files : m.file_id ? [{ fileId: String(m.file_id), name: m.file_name ?? 'файл' }] : []).map((f) => (
                      <ChatAttachment
                        key={f.fileId}
                        fileId={f.fileId}
                        fileName={f.name ?? 'файл'}
                        onOpen={() => openPreview(thread?.messages ?? [], String(f.fileId))}
                      />
                    ))}
                  </div>
                  {/* Поставленные реакции — как в ленте: ответить «понял» можно и в ветке. */}
                  {(m.reactions ?? []).length > 0 && (
                    <div className="chat-reactions">
                      {(m.reactions ?? []).map((r) => (
                        <button
                          key={r.emoji}
                          className={r.mine ? 'reaction mine' : 'reaction'}
                          onClick={() => react(String(m.id), r.emoji)}
                          title={r.mine ? 'Снять свою реакцию' : 'Поддержать'}
                        >
                          {r.emoji} {r.count}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="chat-under">
                    <span className="chat-time" title={new Date(m.created_at).toLocaleString('ru-RU')}>{stampLabel(m.created_at)}</span>
                    {m.edited_at && <span className="dim chat-under-mark" title="Сообщение изменено">изменено</span>}
                    {/* Полный набор действий, тот же, что в ленте: реакция, правка,
                        удаление, напоминание, задача из сообщения. */}

                  </div>
                </div>
                {i === 0 && thread.messages.length > 1 && (
                  <div className="thread-divider">
                    {thread.messages.length - 1} {plural(thread.messages.length - 1, 'ответ', 'ответа', 'ответов')}
                  </div>
                )}
              </div>
            ))}
          </div>
          {/* «Также отправить в основной чат»: иногда ответ важен не только участникам
              ветки — тогда он показывается и в общей ленте, оставаясь одним сообщением. */}
          <label className="thread-also">
            <input type="checkbox" checked={alsoInChannel} onChange={(e) => setAlsoInChannel(e.target.checked)} />
            Также отправить в основной чат
          </label>
          {/* Приготовленные вложения ветки: видно, что уйдёт, и можно убрать лишнее.
              #4845: над строкой ввода, как в ленте, — внутри строки снимок выталкивал поле и кнопку «Отправить». */}
          {threadPending.length > 0 && (
            <div className="chat-pending">
              {threadPending.map((p, i) => (
                <span key={`${p.file.name}-${i}`} className="chat-pending-item">
                  {p.url
                    ? <img className="chat-pending-img" src={p.url} alt={p.file.name} />
                    : <Icon name="paperclip" size={16} />}
                  <span className="chat-pending-name">{p.file.name}</span>
                  <button
                    className="ui-btn ui-btn-ghost ui-btn-sm"
                    onClick={() => dropThreadPending(i)}
                    title="Убрать это вложение"
                    aria-label="Убрать вложение"
                  >
                    <Icon name="close" size={14} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="chat-input">
            {/* Скрепка и в ветке: показать снимком быстрее, чем описать словами. */}
            <label className="ui-btn ui-btn-ghost ui-btn-sm" title="Приложить файлы" style={{ cursor: 'pointer' }}>
              <Icon name="paperclip" size={16} />
              <input
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  if (list.length) attachToThread(list);
                  e.currentTarget.value = '';
                }}
              />
            </label>
            <MentionField
              className="chat-mention-input"
              focusKey={threadFocusKey}
              value={threadBody}
              users={mentionUsers}
              everyone={!!active && active.kind !== 'dm' && active.kind !== 'self'}
              onChange={setThreadBody}
              onMention={(userId) => {
                if (userId === 'ai') return; // помощник участником чата не становится
                setThreadMentioned((prev) => (prev.includes(userId) ? prev : [...prev, userId]));
              }}
              placeholder={isTouch() ? 'Ответить в ветке… «@» — позвать' : 'Ответить в ветке… «@» — позвать, Ctrl+V — картинка'}
              onEnter={() => { void sendToThread(); }}
              // Enter отправляет, Shift+Enter или Ctrl+Enter переносит строку — как в ленте чата.
              autoGrow
            />
            <button
              className="ui-btn ui-btn-primary ui-btn-sm"
              onClick={sendToThread}
              disabled={!threadBody.trim() && !threadPending.length}
              title="Ответить"
            >
              <Icon name="send" />
            </button>
          </div>
        </section>
      )}

      {forwardOf && activeId && (
        <ForwardDialog
          chatId={String(activeId)}
          messageIds={forwardOf.ids}
          preview={forwardOf.preview}
          onClose={() => setForwardOf(null)}
          onDone={(toChatIds, title) => {
            setForwardOf(null);
            setSel(null);
            toastSaved('Переслано', title);
            // Переслали в открытый чат — показываем сразу, иначе придёт только сокетом.
            if (toChatIds.some((id) => String(id) === String(activeId))) reload();
          }}
        />
      )}

      {/*
        Палитра эмодзи. Для сообщения — ставит реакцию, для поля ввода — дописывает
        знак к набранному и возвращает курсор в поле.
      */}
      {emojiFor && (
        <EmojiPicker
          at={emojiFor.at}
          onPick={(emoji) => {
            if (emojiFor.id) react(emojiFor.id, emoji);
            else { setDraft((d) => d + emoji); focusComposer(); }
          }}
          onClose={() => setEmojiFor(null)}
        />
      )}

      {toTask && activeId && (
        <Suspense fallback={null}><MessageToTask
          chatId={activeId}
          messageId={String(toTask.id)}
          messageText={String(toTask.body || toTask.file_name || '')}
          draft={taskDrafts[String(toTask.id)] ?? null}
          catcherFactId={catcherEdit}
          onClose={() => { setToTask(null); setCatcherEdit(null); }}
          onCreated={(taskId, title, projectId) => {
            setMessages((prev) => prev.map((m) => (String(m.id) === String(toTask.id)
              ? { ...m, task_id: taskId, task_title: title, task_project_id: projectId } : m)));
            setToTask(null);
            setCatcherEdit(null);
            loadCatcher(activeId);
            /*
              #1554: после «Создать задачу» — окно задачи, а не обратно в чат: туда
              дописывают правки, файлы, чек-лист. Закрыли — снова в переписке.
            */
            setCardTask({ projectId: String(projectId), taskId: String(taskId) });
          }}
        /></Suspense>
      )}
      {cardTask && (
        <Suspense fallback={null}>
          <TaskCardWindow projectId={cardTask.projectId} taskId={cardTask.taskId} onClose={() => setCardTask(null)} />
        </Suspense>
      )}

      {/*
        Отложенные сообщения — отдельным окном, как в Telegram.

        Показываем их так же, как в переписке: пузырь с текстом и временем. Над
        каждым три действия — отправить сейчас, перенести, удалить. Без такого окна
        отложенное было чёрным ящиком: непонятно, что в нём и как это изменить.
      */}
      {queueOpen && (
        <div className="modal-overlay" {...overlayProps(() => setQueueOpen(false))}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h3><Icon name="clock" size={16} /> Отложенные сообщения</h3>
              <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setQueueOpen(false)} title="Закрыть" aria-label="Закрыть">
                <Icon name="close" size={16} />
              </button>
            </div>
            {scheduled.length === 0 && <div className="dim">Здесь пусто — отложенных сообщений нет.</div>}
            {scheduled.map((x) => (
              <div key={x.id} className="later-item">
                <div className="later-when">
                  <Icon name={x.repeat === 'daily' ? 'refresh' : 'clock'} size={13} /> Отправлю {laterLabel(x)}
                </div>
                <MessageText text={x.body} className="chat-body later-text" />
                {/*
                  Состояние отложенного (задача #1349).

                  Галочек «прочитано» здесь быть не может: сообщения ещё нет в
                  переписке, читать нечего. Поэтому говорим правду — «ждёт отправки»,
                  а для повторяющегося ещё и сколько раз уже ушло. Прочтение видно
                  после отправки, в самой ленте, обычными галочками.
                */}
                <div className="later-state">
                  <Icon name="clock" size={12} />
                  {x.sentCount > 0
                    ? `Отправлено раз: ${x.sentCount} · следующее ${laterLabel(x)}`
                    : 'Ждёт отправки · в переписке пока не видно, прочитать нельзя'}
                </div>
                <div className="later-actions">
                  <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => sendScheduledNow(x.id)}>
                    <Icon name="send" size={13} /> Отправить сейчас
                  </button>
                  <label className="ui-btn ui-btn-ghost ui-btn-sm later-time" title="Перенести на другое время">
                    <Icon name="calendar" size={13} /> Перенести
                    <DateInput
                      type="datetime-local"
                      onChange={(e) => {
                        const at = new Date(e.target.value);
                        if (!Number.isNaN(at.getTime())) void rescheduleAt(x.id, at);
                      }}
                    />
                  </label>
                  <button className="ui-btn ui-btn-ghost ui-btn-sm btn-delete" onClick={() => cancelScheduled(x.id)}>
                    <Icon name="trash" size={13} /> Удалить
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}


      {channelOpen && (
        <ChannelModal
          meId={user?.id}
          onClose={() => setChannelOpen(false)}
          onCreated={async (chatId) => {
            setChannelOpen(false);
            await reload();
            setView('chat');
            openChat(chatId);
          }}
        />
      )}

      {groupOpen && (
        <GroupChatModal
          users={users}
          meId={user?.id}
          onClose={() => setGroupOpen(false)}
          onCreated={async (chatId) => {
            setGroupOpen(false);
            await reload();
            openChat(chatId); // сразу открываем созданную группу — иначе её надо искать в списке
          }}
        />
      )}

      {/* Картинки смотрят целиком, не уходя из переписки, и листают стрелками —
          как в мессенджерах. Просмотр забирает соседние снимки заранее. */}
      {preview && (
        <Lightbox items={preview.items} index={preview.index} onClose={() => setPreview(null)} />
      )}
    </div>
  );
}

function ChatRow({ chat, active, group, onClick, onStar, onUnread, onInfo, onRename, onLeave, onDelete, onMeet }: {
  chat: Chat; active: boolean; group?: string; onClick: () => void;
  /** Закрепить сверху. В списке из сорока переписок нужные четыре ищут глазами. */
  onStar?: () => void;
  /** #4843: «Пометить как непрочитанное / прочитанное», не заходя в чат. */
  onUnread?: () => void;
  /** Действия с чатом прямо из списка: сведения, выйти, удалить (нет — пункта нет). */
  onInfo?: () => void;
  onRename?: () => void;
  /** #4892, п. 5: «Назначить встречу» — QEVO AI предложит время всем участникам. */
  onMeet?: () => void;
  onLeave?: () => void;
  onDelete?: () => void;
}) {
  const icon = initialsOf(chat.title);
  return (
    <div className={`chat-row-wrap${active ? ' active' : ''}`}>
    <button className={`chat-row ${active ? 'active' : ''}`} onClick={onClick}>
      {/* у личного диалога — лицо собеседника: по десятку одинаковых кружков с буквой
          чат не находится взглядом, а по фотографии находится сразу */}
      <Avatar path={chat.avatarUrl ?? null} fallback={icon} className={`avatar-sm${chat.kind === 'dm' ? '' : ' avatar-group'}`} />
      <span className="chat-row-main">
        <span className="chat-row-title">
          {chat.kind === 'dm' && <span className={`presence ${chat.peerOnline ? 'on' : ''}`} />}
          {chat.title ?? 'Чат'}
          {/* подразделение собеседника: когда в компании полсотни человек, одно имя мало что говорит */}
          {group && <span className="chat-row-group" title={`Подразделение: ${group}`}>{group}</span>}
        </span>
        {chat.lastBody && (
          <span className="chat-row-last">
            {chat.kind !== 'dm' && chat.lastAuthor ? `${chat.lastAuthor}: ` : ''}{chat.lastBody}
          </span>
        )}
      </span>
      {chat.unread > 0
        ? <span className="chat-unread">{chat.unread}</span>
        : chat.markedUnread && <span className="chat-unread chat-unread-mark" title="Помечен непрочитанным" aria-label="Помечен непрочитанным" />}
    </button>
    {/* Звезда вынесена из кнопки чата: кнопку внутрь кнопки не вложить, а закреплять
        нужно, не открывая переписку. */}
    {onStar && (
      <button
        className={`chat-star${chat.favorite ? ' on' : ''}`}
        onClick={onStar}
        title={chat.favorite ? 'Убрать из избранного' : 'Закрепить сверху'}
        aria-label={chat.favorite ? 'Убрать из избранного' : 'Закрепить сверху'}
      >
        <Icon name="star" size={13} />
      </button>
    )}
    {/* Управление чатом из списка: раньше «Удалить» пряталось в самом низу «Сведений» */}
    {(onStar || onUnread || onInfo || onRename || onLeave || onDelete) && (
      <DropdownMenu
        trigger={(
          <button className="chat-star chat-row-more" title="Действия с чатом" aria-label={`Действия с чатом «${chat.title ?? 'Чат'}»`}>
            <Icon name="more" size={13} />
          </button>
        )}
      >
        {/* #5426 п. 4: на телефоне звезды в строке нет — «Закрепить» здесь */}
        {onStar && (
          <MenuItem onSelect={() => onStar()} icon={<Icon name="star" size={15} />}>
            {chat.favorite ? 'Убрать из избранного' : 'Закрепить сверху'}
          </MenuItem>
        )}
        {onUnread && (
          <MenuItem onSelect={onUnread} icon={<Icon name="mail" size={15} />}>
            {chat.unread > 0 || chat.markedUnread ? 'Пометить как прочитанное' : 'Пометить как непрочитанное'}
          </MenuItem>
        )}
        {onInfo && <MenuItem onSelect={onInfo} icon={<Icon name="info" size={15} />}>Сведения и участники</MenuItem>}
        {onMeet && <MenuItem onSelect={onMeet} icon={<Icon name="calendar" size={15} />}>Назначить встречу</MenuItem>}
        {onRename && <MenuItem onSelect={onRename} icon={<Icon name="edit" size={15} />}>Переименовать</MenuItem>}
        {onLeave && <MenuItem onSelect={onLeave} icon={<Icon name="logout" size={15} />}>Выйти из чата</MenuItem>}
        {onDelete && (
          <>
            <MenuSeparator />
            <MenuItem destructive onSelect={onDelete} icon={<Icon name="trash" size={15} />}>Удалить чат</MenuItem>
          </>
        )}
      </DropdownMenu>
    )}
    </div>
  );
}

/**
 * Свайп влево по сообщению = «В задачу» (ТЗ-26, решение 12.10), поверх долгого нажатия.
 *
 * Порог умеренный (70 px) и только почти горизонтально: вертикальная прокрутка ленты и
 * системный «назад» от края экрана жестом задачи не становятся. Вправо оставлен свободным
 * под будущий «Ответить».
 */
type TouchHandlers = { onTouchStart?: (e: React.TouchEvent) => void; onTouchMove?: (e: React.TouchEvent) => void; onTouchEnd?: (e: React.TouchEvent) => void };
// начало жеста — на уровне модуля: обработчики пересоздаются при каждой перерисовке
// ленты, а палец на экране один
let swipeStart: { x: number; y: number } | null = null;
function withSwipeLeft<T extends TouchHandlers>(base: T, onSwipe: () => void): T {
  return {
    ...base,
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      // от самого края — это системный жест «назад», не наш
      swipeStart = t && t.clientX > 24 && t.clientX < window.innerWidth - 24 ? { x: t.clientX, y: t.clientY } : null;
      base.onTouchStart?.(e);
    },
    onTouchMove: (e: React.TouchEvent) => { base.onTouchMove?.(e); },
    onTouchEnd: (e: React.TouchEvent) => {
      base.onTouchEnd?.(e);
      const t = e.changedTouches[0];
      if (!swipeStart || !t) return;
      const dx = t.clientX - swipeStart.x;
      const dy = Math.abs(t.clientY - swipeStart.y);
      swipeStart = null;
      if (dx < -70 && dy < 40) onSwipe();
    },
  };
}
