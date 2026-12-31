import { everyVisible } from './lib/every-visible';
import { ScreenBoundary } from './components/ScreenBoundary';
import { en } from './lib/locale';
import { Icon } from './components/Icon';
import { lazy, ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CLIENTS_ENABLED } from './config';
import { useAuth } from './state/auth';
import { firstTaskFresh, useNewbie } from './lib/newbie';
import { api } from './lib/api';
import { getSocket } from './lib/socket';
import { isAuthPath } from './lib/signup-intent';
import { dropPreRegister } from './lib/pre-register';
import { precheckCall } from './lib/call-precheck';
import { legalKindOf } from './legal';
import { BoardPage } from './pages/BoardPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { FocusPage } from './pages/FocusPage';
import { TasksPage } from './pages/TasksPage';
import { MY_SCOPE, toScope } from './lib/task-registry-view';
import { ChatsPage } from './pages/chats-lazy';
import { preloadWhenIdle } from './lib/lazy';
import { IncomingCallBanner, IncomingCallDialog, useIncomingCalls } from './components/IncomingCall';
import { useGuestHostCalls } from './components/GuestHostCall';
import { useCalendarReminders } from './hooks/useCalendarReminders';
import { useChatNotifications } from './hooks/useChatNotifications';
import { useFeedMentions } from './hooks/useFeedMentions';
import { useAssistantPings } from './hooks/useAssistantPings';
import { useMeetingModerator } from './hooks/useMeetingModerator';
import { useNavCounters } from './hooks/useNavCounters';
import { useTabAlert } from './hooks/useTabAlert';
import { Sidebar } from './components/Sidebar';
import { BottomNav } from './components/BottomNav';
import { Toasts } from './components/Toasts';
import { isConsoleHost, mainSiteHref, navigate, parsePath, Section, useRoute } from './lib/router';
import { pageTitleFor, phoneTitleFor, TITLE_HINTS_EVENT } from './lib/page-title';
import { setPageTitle } from './lib/tab-alert';
import { lastProject } from './lib/last-project';
import { isTeamCode } from './lib/signup-intent';
import { dropCache } from './lib/cache';
import { notificationPermission, showToast, START_CALL_EVENT, StartCallRequest } from './lib/notifications';
import { useShortcuts } from './hooks/useShortcuts';
import { lazyComponent } from './lib/lazy';
import { prefetchFocus } from './pages/FocusPage';
import { ChatBar } from './components/chatbar/ChatBar';
import { openSupport, SupportDock } from './components/support/SupportDock';
import { isNativeShell, platform } from './platform';
import { useAppLock } from './hooks/useAppLock';
import { useDeviceRegistration } from './hooks/useDeviceRegistration';
import { useMobileConfig } from './hooks/useMobileConfig';
import { openInboxItem, openPath, useMobileInbox } from './hooks/useMobileInbox';
import { useNotificationCenter } from './hooks/useNotificationCenter';
import { NotificationBell } from './components/NotificationBell';
import { OPEN_CENTER_EVENT } from './lib/notification-center';
import { useLiveSignals } from './hooks/useLiveSignals';
import { TaskDraftButton } from './components/TaskDraftButton';
import { TASK_QUICK_DRAFT_OPEN, type TaskDraft } from './lib/task-draft';
import { useOfflineQueue } from './hooks/useOfflineQueue';
import { useDeltaSync } from './hooks/useDeltaSync';
import { OfflineBar } from './components/OfflineBar';
import { useConsoleAlerts } from './hooks/useConsoleAlerts';
import { useSeedStickyChecks } from './lib/sticky-checks';
import { setEffectsPrefs } from './lib/feedback';
import { seedTour, useTourWanted, useWelcome } from './lib/tour';
import { seedNewbieStart } from './lib/newbie-start';
import { confirmAction, promptText } from './components/ui/dialog';
import { dmPushAsked, enableDmPush, setDmPush } from './lib/device-prefs';
import { BOT_PANEL_OPEN, STICKER_NEW, stickerTaskCreated } from './lib/stickers-api';

/*
  Разделы, которые открывают не каждый день, грузятся по требованию (ТЗ-15, этап 0).

  Раньше весь интерфейс приезжал одним куском — 1,5 МБ кода до первого экрана, хотя
  человеку с утра нужны «Фокус» и чаты, а не консоль техотдела и настройки. Здесь —
  то, без чего первый экран обходится: созвон (с mediasoup), календарь, встречи,
  настройки, консоль, гостевые страницы. Пока кусок едет, на его месте крутилка.
*/
/**
 * #5345: ссылка из личного сообщения «зову на мит» — /call/<id комнаты>. Читаем адрес
 * при загрузке, до того как роутер заменит незнакомый путь на «Фокус дня».
 */
const CALL_LINK = typeof window === 'undefined' ? null
  : (/^\/call\/([0-9a-f-]{36})\/?$/i.exec(window.location.pathname)?.[1] ?? null);
const GuestMeetPage = lazy(() => import('./pages/GuestMeetPage').then((m) => ({ default: m.GuestMeetPage })));
const OperatorCallPage = lazy(() => import('./pages/OperatorCallPage'));
// открывают по Ctrl+K и по кнопке — первому экрану они не нужны (бюджет, 02.11)
// вход нужен только тем, кто не вошёл, — первому экрану вошедшего он ни к чему (бюджет 300 КБ)
const LoginPage = lazyComponent(() => import('./pages/LoginPage').then((m) => m.LoginPage));
const SprintsPage = lazyComponent(() => import('./pages/sprints/SprintsPage').then((m) => m.SprintsPage));
const CommandPalette = lazyComponent(() => import('./components/CommandPalette').then((m) => m.CommandPalette));
const SecretaryPanel = lazyComponent(() => import('./components/SecretaryPanel').then((m) => m.SecretaryPanel));
const GetAppPage = lazy(() => import('./pages/GetAppPage').then((m) => ({ default: m.GetAppPage })));
// #4675: политики — публичные страницы, до входа и после
const DeleteAccountPage = lazy(() => import('./pages/DeleteAccountPage').then((m) => ({ default: m.DeleteAccountPage })));
const LegalPage = lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.LegalPage })));
const TaskBatchPage = lazy(() => import('./pages/TaskBatchPage').then((m) => ({ default: m.TaskBatchPage })));
// Клиенты (ТЗ-17) — отдельным куском: пока раздел только в сборке для dev
const ClientsPage = lazy(() => import('./pages/clients/ClientsPage').then((m) => ({ default: m.ClientsPage })));
// «Пульс команды» (ТЗ-19) — своим куском сборки со своими стилями: экран руководителя, первый экран за него не платит
// окно обновления — только телефону и только при новой версии: из стартовой сборки вон
const UpdateSheet = lazy(() => import('./components/UpdateSheet').then((m) => ({ default: m.UpdateSheet })));
const PulsePage = lazy(() => import('./pages/PulsePage').then((m) => ({ default: m.PulsePage })));
const SearchPage = lazy(() => import('./pages/SearchPage').then((m) => ({ default: m.SearchPage })));
// #4807 §6: «Входящие» — лениво: первый экран их не грузит
const InboxPage = lazy(() => import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })));
const prefetchRadar = () => { void import('./pages/PulsePage').then((m) => m.prefetchPulse()); };
const CalendarPage = lazy(() => import('./pages/CalendarPage').then((m) => ({ default: m.CalendarPage })));
const FeedPage = lazy(() => import('./pages/FeedPage').then((m) => ({ default: m.FeedPage })));
const MeetingsPage = lazy(() => import('./pages/MeetingsPage').then((m) => ({ default: m.MeetingsPage })));
// Открываются только по ссылке из письма — в стартовую сборку им незачем (бюджет 292 КБ)
const AcceptInvitePage = lazy(() => import('./pages/AcceptInvitePage').then((m) => ({ default: m.AcceptInvitePage })));
const JoinOrgPage = lazy(() => import('./pages/JoinOrgPage').then((m) => ({ default: m.JoinOrgPage })));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage })));
const AiDemoPage = lazy(() => import('./pages/AiDemoPage').then((m) => ({ default: m.AiDemoPage })));
const PostCallPage = lazy(() => import('./pages/PostCallPage').then((m) => ({ default: m.PostCallPage })));
const SupportPage = lazy(() => import('./pages/SupportPage').then((m) => ({ default: m.SupportPage })));
const ConsolePage = lazy(() => import('./pages/ConsolePage').then((m) => ({ default: m.ConsolePage })));
// #1562: полоса «вы вошли как тестовый» — только у переключившихся
const QaSwitchBar = lazy(() => import('./components/QaSwitchBar'));
const VerifyEmailBar = lazy(() => import('./components/auth/VerifyEmailBar'));
const MfaGate = lazy(() => import('./components/auth/MfaGate'));
const BillingBar = lazy(() => import('./components/billing/BillingBar'));
const SystemNoticeBar = lazy(() => import('./components/SystemNoticeBar'));
const TzMismatchPrompt = lazy(() => import('./components/TzMismatchPrompt'));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const ClientPortal = lazy(() => import('./pages/ClientPortal').then((m) => ({ default: m.ClientPortal })));
const MeetingPage = lazy(() => import('./pages/MeetingPage').then((m) => ({ default: m.MeetingPage })));
const CallPanel = lazy(() => import('./components/CallPanel').then((m) => ({ default: m.CallPanel })));
// обучение новичка (#4605): грузится, только когда есть что показать
const TourHost = lazy(() => import('./components/tour/TourHost'));
// первый запуск (#4620): слайды, выбор и Qevo-бот — один раз, своим куском
const WelcomeHost = lazy(() => import('./components/welcome/WelcomeHost'));
const NpsPrompt = lazy(() => import('./components/feedback/NpsPrompt'));
// шапка консоли нужна только службе заботы — первому экрану CRM не нужна
const ConsoleTopBar = lazy(() => import('./components/console/ConsoleTopBar').then((m) => ({ default: m.ConsoleTopBar })));
// #4779: имя и название пространства после регистрации — один раз, отдельным куском
const SetupNames = lazy(() => import('./components/auth/SetupNames'));
const TgOffer = lazy(() => import('./components/auth/TgOffer'));
const TG_BEFORE: { due?: string; later?: number; done?: boolean } = { due: '2026-12-01T00:00:00Z', later: 0 };
// итоги клиенту (#1525): окно поверх любого экрана, когда итог встречи готов
const FollowupPopup = lazy(() => import('./components/followup/FollowupPopup'));

// Окна по нажатию — тоже по требованию: на первом экране их нет.
// экран блокировки — только у включивших код в приложении (бюджет первого экрана)
// фокус-сессия (стук, конец таймера) — сразу после первого экрана; до этого слушать нечего (бюджет)
const FocusSessionHost = lazyComponent(() => import('./components/FocusSessionHost').then((m) => m.FocusSessionHost));
const GuestHostCallCard = lazyComponent(() => import('./components/GuestHostCallCard').then((m) => m.GuestHostCallCard));
const ChatOverlay = lazyComponent(() => import('./components/chatbar/ChatOverlay').then((m) => m.ChatOverlay));
const LockScreen = lazyComponent(() => import('./components/LockScreen').then((m) => m.LockScreen));
const ProfilePanel = lazyComponent(() => import('./components/ProfilePanel').then((m) => m.ProfilePanel));
const NlCommandModal = lazyComponent(() => import('./components/NlCommandModal').then((m) => m.NlCommandModal));
// #4997: стикеры — окно, раздел и QEVO Bot справа грузятся по первому вызову, не в стартовую сборку
const QuickSticker = lazyComponent(() => import('./components/stickers/QuickSticker').then((m) => m.QuickSticker));
const StickersPage = lazy(() => import('./pages/stickers/StickersPage').then((m) => ({ default: m.StickersPage })));
const VaultPage = lazy(() => import('./pages/vault/VaultPage').then((m) => ({ default: m.VaultPage })));
const BotDrawer = lazyComponent(() => import('./components/stickers/BotDrawer').then((m) => m.BotDrawer));
const InboxPanel = lazyComponent(() => import('./components/InboxPanel').then((m) => m.InboxPanel));
// центр уведомлений (#4655): в первом экране — только значок со счётчиком
const NotificationCenter = lazyComponent(() => import('./components/notifications/NotificationCenter').then((m) => m.NotificationCenter));
const ShortcutsHelp = lazyComponent(() => import('./components/ShortcutsHelp').then((m) => m.ShortcutsHelp));
// #5118 п. 7: панель действий над выделенным текстом — отдельным куском, не в первом экране
const SelectionBar = lazyComponent(() => import('./components/SelectionBar').then((m) => m.SelectionBar));

/** Заглушка на время загрузки раздела: место под ним уже занято, экран не прыгает. */
const pageFallback = <div className="center-screen"><div className="spinner" /></div>;

/**
 * Обёртка раздела, который остаётся жить после ухода с него.
 * `display: none` вместо размонтирования: React сохраняет состояние, браузер —
 * позицию прокрутки, а сеть не трогается вовсе.
 */
function Pane({ active, children }: { active: boolean; children: ReactNode }) {
  // сбой одного раздела не роняет приложение до пустого фона (14.10)
  return <div className="pane" style={{ display: active ? 'flex' : 'none' }}><ScreenBoundary>{children}</ScreenBoundary></div>;
}

/*
  Высота экрана на телефоне — по visualViewport (ТЗ-9, волна 1).

  Safari на iPhone не сжимает страницу под клавиатуру: `100dvh` остаётся прежним, а
  поле ввода уезжает под клавиатуру. visualViewport знает настоящую видимую высоту —
  кладём её в CSS-переменную, и полноэкранные листы (чат, поддержка, диктовка) держат
  композер над клавиатурой. На компьютере переменная равна высоте окна и ничего не меняет.
*/
function useAppHeight(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    // #4721: открыта клавиатура — нижние вкладки прячем, иначе они встают над клавиатурой
    // и закрывают инструменты под полем ввода (микрофон, отправку)
    let full = 0;
    let width = window.innerWidth;
    let lastH = -1;
    const apply = () => {
      const h = Math.round((vv?.height ?? window.innerHeight) - hiddenBottom());
      if (window.innerWidth !== width) { width = window.innerWidth; full = 0; } // повернули экран
      full = Math.max(full, h);
      if (h !== lastH) { lastH = h; document.documentElement.style.setProperty('--app-h', `${h}px`); }
      document.documentElement.classList.toggle('kb-open', full - h > 150);
    };
    apply();
    vv?.addEventListener('resize', apply);
    window.addEventListener('resize', apply);
    // #5119: окно двигают мышью без смены размера — событий нет, проверяем изредка и при возврате
    window.addEventListener('focus', apply);
    const tick = window.setInterval(apply, 3000);
    return () => {
      vv?.removeEventListener('resize', apply); window.removeEventListener('resize', apply);
      window.removeEventListener('focus', apply); window.clearInterval(tick);
    };
  }, []);
}

/*
  #5119: нижняя часть приложения «не видна» в части Chrome на Windows.

  Не развёрнутое окно Chrome может уходить нижним краем под панель задач: 100vh тогда
  включает полосу, которую закрывает панель, и профиль с нижними кнопками оказываются под
  ней. Сравниваем низ окна с рабочей областью экрана и отдаём приложению только видимую
  высоту. Полноэкранный режим (F11) не трогаем — там панель задач прячется сама; телефоны
  и планшеты тоже: у них свои отступы (visualViewport и safe-area).
*/
function hiddenBottom(): number {
  if (window.innerWidth < 700 || !window.matchMedia('(pointer: fine)').matches) return 0;
  const s = window.screen as Screen & { availTop?: number };
  const outer = window.outerHeight;
  if (!outer || !s.availHeight || !Number.isFinite(window.screenY)) return 0;
  if (outer >= s.height - 1 && window.innerHeight >= s.height - 1) return 0;
  const over = window.screenY + outer - ((s.availTop ?? 0) + s.availHeight);
  // до 24 px — невидимая рамка развёрнутого окна Windows, а не «под панелью задач»
  if (over <= 24) return 0;
  return Math.min(over, Math.round(window.innerHeight / 3));
}

/*
  Ссылка, по которой открыли приложение (ТЗ-9): Universal Link / App Link в оболочке.

  Путь тот же, что в вебе, — роутер разбирает его как обычный адрес. Если человек ещё
  не вошёл, ссылку держим до входа и открываем после: «нажал в push, вошёл, попал в
  задачу», а не «вошёл и оказался на главной». В браузере событий нет — хук молчит.
*/
function useDeepLinks(signedIn: boolean): void {
  const pending = useRef<string | null>(null);
  const go = (path: string) => {
    openPath(path);
    // Push от службы заботы ведёт в /support/<обращение>: раздел плюс сама панель разговора.
    if (/^\/support\/\d+/.test(path)) openSupport();
  };
  useEffect(() => platform.deepLinks.onOpen((path) => {
    // подтверждение почты и приглашение вход не ждут
    if (signedIn || path[1] === '?') go(path); else pending.current = path;
  }), [signedIn]);
  useEffect(() => {
    if (signedIn && pending.current) { go(pending.current); pending.current = null; }
  }, [signedIn]);
}

export function App() {
  const { user, organizations, loading, logout, switchOrg, createOrg } = useAuth();
  // #5427 п. 8: на телефоне наведения нет — код «Новостей» подтягиваем в простое через 8 с после входа
  useEffect(() => {
    if (!user || !window.matchMedia('(max-width: 720px)').matches) return;
    const t = window.setTimeout(() => { void import('./pages/FeedPage'); }, 8000);
    return () => window.clearTimeout(t);
  }, [user]);
  // #5247: лёгкая форма регистрации из index.html не нужна, если человек уже внутри
  useEffect(() => { if (user) dropPreRegister(); }, [user]);
  const route = useRoute();
  /*
    Заголовок вкладки по странице (#1516): ссылка, скопированная из браузера, несёт имя
    задачи, а не голое «QEVO». Имена сообщают экраны; пересчёт — на смену адреса и имён.
  */
  const [titleTick, setTitleTick] = useState(0);
  useEffect(() => {
    const bump = () => setTitleTick((n) => n + 1);
    window.addEventListener(TITLE_HINTS_EVENT, bump);
    return () => window.removeEventListener(TITLE_HINTS_EVENT, bump);
  }, []);
  useEffect(() => { setPageTitle(pageTitleFor(route)); }, [route, titleTick]);
  useAppHeight();
  useDeepLinks(!!user);
  /** На странице встречи нажали «Я сотрудник — войти»: показываем вход, адрес встречи остаётся. */
  const [staffLogin, setStaffLogin] = useState(false);
  useDeviceRegistration(!!user);
  const lock = useAppLock(!!user);
  const mobile = useMobileConfig(!!user);
  useMobileInbox(!!user);
  useLiveSignals(!!user);
  /*
    Консоль техотдела — автономное рабочее место (см. ветку ниже).

    Всё, что живёт в оболочке ради CRM — входящие звонки коллег, уведомления чатов,
    напоминания календаря, пинги секретаря, счётчики меню, — на поддомене консоли
    НЕ запускается: сотрудник вендора разбирает чужие обращения, и звонок из своей
    компании там не просто лишний — он выглядит как звонок клиента. Признак — адрес,
    он не меняется за время жизни страницы.
  */
  const consoleMode = isConsoleHost();
  const crmAlive = !!user && user.role !== 'client' && !consoleMode;
  // Работа без сети (волна 9): очередь изменений и догон пропущенного после разрыва.
  const offline = useOfflineQueue(crmAlive);
  useDeltaSync(crmAlive);
  // центр уведомлений (#4655): счётчик на значке и всплывашка о событии по задаче
  useNotificationCenter(crmAlive);

  /**
   * Доска умеет принимать «куда прыгнуть» только при монтировании, поэтому переход
   * ИЗВНЕ (из фокуса, по уведомлению, кнопкой «назад») отмечается сменой nonce —
   * он же ключ пересоздания. Обычное переключение разделов доску не трогает: она
   * остаётся жить в скрытой панели со всеми загруженными задачами.
   */
  const [boardWanted, setBoardWanted] = useState(!!route.projectId);
  const [boardJump, setBoardJump] = useState<{ projectId?: string; taskId?: string; nonce: number }>(
    () => ({ projectId: route.projectId, taskId: route.taskId, nonce: 0 }),
  );
  const boardReported = useRef<{ projectId?: string; taskId?: string }>({
    projectId: route.projectId,
    taskId: route.taskId,
  });

  /**
   * #5204: задачу открыли из «Общих задач» — закрыв её, возвращаемся туда же, к своим фильтрам.
   * `seen` — доска действительно показала карточку: пока она собирается, «задача не открыта»
   * ещё не значит «закрыли». Ушли с карточки в другое место — возвращать уже некуда.
   */
  const taskBack = useRef<{ path: string; seen: boolean } | null>(null);
  // /task/123 — номер без проекта: узнаём проект и открываем карточку по полному адресу
  useEffect(() => {
    if (route.section !== 'projects' || !route.taskId || route.projectId) return;
    let alive = true;
    const id = route.taskId;
    api.taskBrief(id)
      .then((t) => { if (alive) navigate({ section: 'projects', projectId: String(t.projectId), taskId: id }, { replace: true }); })
      .catch(() => { if (alive) { showToast({ title: 'Задача не открылась', body: 'Её удалили или у вас нет к ней доступа' }); navigate({ section: 'projects' }, { replace: true }); } });
    return () => { alive = false; };
  }, [route.section, route.taskId, route.projectId]);
  useEffect(() => {
    if (route.section !== 'projects' || !route.taskId) taskBack.current = null;
  }, [route.section, route.taskId]);

  // созвон: id комнаты, в которой мы сейчас, и список идущих в организации
  const [callId, setCallId] = useState<string | null>(null);
  const [callInvite, setCallInvite] = useState<string[]>([]);
  // #4907: кого вызываем — для «Вызываем Константина…» в окне звонка
  const [callLabel, setCallLabel] = useState<string | undefined>(undefined);
  /** Видеозвонок: камера включается сразу. Комната та же — разница только в этом. */
  const [callCamera, setCallCamera] = useState(false);
  // #5345: пришли по ссылке на мит — сразу входим (позванного сервер пускает без стука)
  const callLinkUsed = useRef(false);
  useEffect(() => {
    if (!crmAlive || !CALL_LINK || callLinkUsed.current) return;
    callLinkUsed.current = true;
    setCallInvite([]);
    setCallId(CALL_LINK);
    navigate('/chat', { replace: true });
  }, [crmAlive]);
  // Идёт созвон — ОС не должна усыпить приложение (ТЗ-9, волна 7); в браузере это ничего не делает.
  useEffect(() => {
    if (!callId) return;
    void platform.calls.keepAwake(true);
    return () => { void platform.calls.keepAwake(false); };
  }, [callId]);
  // какой чат открыт — чтобы не слать уведомление о сообщении, которое человек и так видит
  const [openChatId, setOpenChatId] = useState<string | null>(null);
  const [activeCalls, setActiveCalls] = useState<{
    id: string; canJoin?: boolean; startedAt?: number; wasIn?: boolean;
    participants: { userId?: string; displayName: string }[];
  }[]>([]);
  /*
    Созвон, в который можно войти по кнопке «Идёт созвон», — только СВОЙ: начатый мной,
    куда меня звали или впустили. Раньше кнопка вела в первый попавшийся созвон компании,
    и любой коллега мог войти в чужой разговор — или к человеку, забывшему выйти.
    Кто в созвоне, по-прежнему видно всем (статус «занят»), но войти в чужой нельзя.
    Фильтр canJoin — в панели (см. Sidebar activeCalls) и в joinActiveCall.
  */
  // окно быстрой команды: null — закрыто; текст и голос приходят из командной строки
  const [nl, setNl] = useState<{ text?: string; voice?: boolean; draft?: TaskDraft } | null>(null);
  /*
    #4997: быстрый стикер — кнопкой «＋ Стикер», Alt+N с любого экрана или из меню сообщения;
    QEVO Bot — панелью справа поверх страницы.
  */
  const [sticker, setSticker] = useState<{ text?: string; sourceRef?: Record<string, unknown>; source?: string } | null>(null);
  const [botPanel, setBotPanel] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setSticker((e as CustomEvent).detail ?? {});
    const bot = () => setBotPanel(true);
    // #5118 п. 8: удержание кнопки бота в меню — сказать задачу голосом, как на телефоне
    const voiceTask = () => setNl({ voice: true });
    window.addEventListener('qevo:voice-task', voiceTask);
    const key = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyN') { e.preventDefault(); setSticker({}); }
      // #1233: Alt+V — поиск голосом; держат клавишу — второй раз не открываем
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyV') { e.preventDefault(); if (!e.repeat) setPaletteOpen((p) => p ?? { voice: true }); }
    };
    window.addEventListener(STICKER_NEW, on);
    window.addEventListener(BOT_PANEL_OPEN, bot);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener(STICKER_NEW, on); window.removeEventListener(BOT_PANEL_OPEN, bot); window.removeEventListener('keydown', key); window.removeEventListener('qevo:voice-task', voiceTask); };
  }, []);
  // «Создать задачу» из любого места с готовым текстом (ТЗ-20 §50: комментарий новости → задача)
  useEffect(() => {
    const open = (e: Event) => setNl({ text: (e as CustomEvent<{ text?: string }>).detail?.text ?? '' });
    // #4668: черновик быстрой постановки — то же окно с сохранённой фразой
    const openDraft = (e: Event) => setNl({ draft: (e as CustomEvent<TaskDraft>).detail });
    window.addEventListener('teamcrm:quick-task', open);
    window.addEventListener(TASK_QUICK_DRAFT_OPEN, openDraft);
    return () => {
      window.removeEventListener('teamcrm:quick-task', open);
      window.removeEventListener(TASK_QUICK_DRAFT_OPEN, openDraft);
    };
  }, []);
  // #4718: перешли к задаче (всплывашка «посмотреть», «Править») — окно постановки не висит поверх неё
  const taskInRoute = route.taskId;
  useEffect(() => { if (taskInRoute) setNl(null); }, [taskInRoute]);
  const [paletteOpen, setPaletteOpen] = useState<{ voice?: boolean } | null>(null);
  const [secretaryOpen, setSecretaryOpen] = useState<false | true | 'journal' | 'docs' | 'commitments'>(false);
  /** Предложение секретаря из push или ссылки `/secretary/:id` (ТЗ-21). */
  const [secretaryFocus, setSecretaryFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return; // до входа адрес не трогаем — после входа ссылка сработает
    // #1476: /secretary/docs — сразу вкладка «Документы» (ссылка из карточки о сроке документа)
    /*
      #5118: ссылки бота на места, у которых нет своей страницы, — «Черновики» и «Ещё» в меню,
      вкладки AI-агента («журнал агента», «обещания агента»).
    */
    const nav = window.location.pathname.match(/^\/(drafts|more)\/?$/);
    if (nav) {
      window.dispatchEvent(new Event('teamcrm:open-sidebar'));
      window.dispatchEvent(new CustomEvent('qevo:open-menu-block', { detail: nav[1] }));
      navigate('/focus', { replace: true });
      return;
    }
    const m = window.location.pathname.match(/^\/secretary(?:\/(\d+|docs|journal|commitments))?\/?$/);
    if (!m) return;
    setSecretaryFocus(m[1] && /^\d+$/.test(m[1]) ? m[1] : null);
    setSecretaryOpen(m[1] === 'docs' || m[1] === 'journal' || m[1] === 'commitments' ? m[1] : true);
    navigate('/focus', { replace: true });
  }, [route, user]);
  const [helpOpen, setHelpOpen] = useState(false);
  /** Центр уведомлений (#4655): открывают колокольчики в панелях и всплывашки. */
  const [centerOpen, setCenterOpen] = useState(false);
  useEffect(() => {
    // #4807 §6.6: колокольчики и всплывашки ведут во «Входящие» — одно место для всего
    const open = () => navigate({ section: 'inbox' });
    window.addEventListener(OPEN_CENTER_EVENT, open);
    return () => window.removeEventListener(OPEN_CENTER_EVENT, open);
  }, []);
  /*
    Chat Bar и окно чата поверх CRM (ТЗ-5, этап 1).

    Панель справа видна во всех разделах, кроме самого мессенджера — там список
    чатов и так слева (решение заказчика). Нажатие на чат в мессенджере открывает
    его в разделе, в любом другом месте — окном поверх страницы. Свёрнута панель
    или развёрнута и какой ширины окно — хранится у человека на сервере.
  */
  const [barExpanded, setBarExpanded] = useState(false);
  const [overlayChat, setOverlayChat] = useState<string | null>(null);
  const [overlayWidth, setOverlayWidth] = useState(480);
  const [overlayActive, setOverlayActive] = useState<string | null>(null);
  useEffect(() => {
    const bar = user?.uiPrefs?.chatBar;
    if (!bar) return;
    if (typeof bar.expanded === 'boolean') setBarExpanded(bar.expanded);
    if (typeof bar.width === 'number') setOverlayWidth(bar.width);
    // прочитали один раз при входе: дальше правда — в состоянии, а не в токене
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);
  const toggleBar = () => {
    setBarExpanded((v) => {
      void api.saveUiPrefs({ chatBar: { expanded: !v, width: overlayWidth } }).catch(() => undefined);
      return !v;
    });
  };
  const rememberWidth = (w: number) => {
    setOverlayWidth(w);
    void api.saveUiPrefs({ chatBar: { expanded: barExpanded, width: w } }).catch(() => undefined);
  };
  const openChatAnywhere = (chatId: string) => {
    if (route.section === 'chat') { navigate({ section: 'chat', chatId }); return; }
    setOverlayChat(chatId);
  };
  // #5118 п. 1: «Открыть рядом с ботом» — страница открыта, бот остаётся окном поверх неё
  useEffect(() => {
    const on = () => { if (window.location.pathname.split('/')[1] !== 'chat') setOverlayChat('anthill'); };
    window.addEventListener('teamcrm:open-bot', on);
    return () => window.removeEventListener('teamcrm:open-bot', on);
  }, []);
  // ушли в мессенджер — окно поверх больше не нужно, чат и так перед глазами
  useEffect(() => { if (route.section === 'chat') setOverlayChat(null); }, [route.section]);
  /*
    «Проекты» открываются там, где работу оставили.

    Человек весь день сидит в одном проекте: показывать ему таблицу всех досок при
    каждом возвращении — лишний шаг к каждому заходу. Память живёт сутки и своя у
    каждой организации (см. lib/last-project), а «Все проекты» в переключателе её
    забывает — иначе список было бы не открыть вовсе.

    replace, а не переход: в истории браузера не должно остаться шага «/projects»,
    с которого «назад» тут же возвращало бы сюда же.
  */
  useEffect(() => {
    if (route.section !== 'projects' || route.projectId) return;
    // #5079: «Спринты» и «Scrum» — свои страницы раздела, к последней доске не уводим
    if (route.view === 'sprints' || route.view === 'scrum') return;
    const back = lastProject(user?.tenantId);
    if (back) navigate({ section: 'projects', projectId: back }, { replace: true });
  }, [route.section, route.projectId, route.view, user?.tenantId]);
  /*
    Консоль техподдержки — не для клиентов.

    Адрес `/console` можно набрать руками (и он открывается сам на поддомене консоли),
    поэтому уводим отсюда тех, кто не в техотделе: пустой экран пугает сильнее, чем
    привычный «Фокус дня». Настоящая защита — на сервере: ручки консоли всё равно
    отвечают отказом.
  */
  useEffect(() => {
    if (route.section === 'console' && user && !user.platformStaff) navigate({ section: 'focus' }, { replace: true });
  }, [route.section, user]);
  // какие разделы уже открывали: только их держим смонтированными
  const [visited, setVisited] = useState<Set<Section>>(() => new Set([route.section]));
  const [avatarPath, setAvatarPath] = useState<string | null>(null);

  useEffect(() => {
    setVisited((v) => (v.has(route.section) ? v : new Set(v).add(route.section)));
  }, [route.section]);

  const onSwitchOrg = async (tenantId: string) => {
    if (tenantId === '__new__') {
      const name = await promptText({
        title: 'Новая организация',
        description: 'Отдельное пространство со своими проектами, людьми и чатами. Переключаться между ними — в меню профиля.',
        placeholder: en('Например: ООО «Вектор»', 'For example: Acme Inc.'),
        confirmLabel: 'Создать',
        singleLine: true,
      });
      if (name && name.trim()) await createOrg(name.trim());
      return;
    }
    if (user && tenantId !== user.tenantId) {
      // данные прошлой организации не должны пережить переключение ни в кэше, ни в разделах
      dropCache();
      setVisited(new Set([route.section]));
      await switchOrg(tenantId);
    }
  };

  // приглашение в команду: одноразовое /?invite=<token> или многоразовое /?join=<token>;
  // сброс пароля по ссылке от владельца: /?reset=<token>
  const params = new URLSearchParams(window.location.search);
  /*
    `/meet/…` — два вида ссылок. Длинный токен — гостевая ссылка: гостю вход не нужен
    никогда. Короткий public_id — постоянная ссылка встречи (ТЗ-14): одна на всех;
    сотрудник после входа попадает на страницу встречи внутри приложения, человек со
    стороны — на её открытую страницу.
  */
  const meetPathId = window.location.pathname.startsWith('/meet/')
    ? decodeURIComponent(window.location.pathname.slice('/meet/'.length)).replace(/\/+$/, '')
    : null;
  const guestMeetToken = meetPathId && meetPathId.length > 20 ? meetPathId : null;
  const meetingPublicId = meetPathId && !guestMeetToken ? meetPathId : null;
  const inviteToken = isTeamCode(params.get('invite')) ? null : params.get('invite');
  const joinToken = params.get('join');
  const resetToken = params.get('reset');
  const verifyToken = params.get('verify');
  /** Почта не подтверждена — плашка сверху. Узнаём из /me: в ответе входа этого поля нет. */
  const [emailUnverified, setEmailUnverified] = useState(false);
  /** Организация требует второй фактор, а он не включён — вместо приложения экран настройки. */
  const [mfaGate, setMfaGate] = useState(false);

  useEffect(() => {
    if (user) api.me().then((m) => { setAvatarPath(m.avatarUrl); setEmailUnverified(m.emailVerified === false); setMfaGate(m.mfaSetupRequired === true); }).catch(() => undefined);
  }, [user]);

  /*
    Кто-то уже созванивается — показываем вход в комнату. Вход и выход из созвона
    сервер и так рассылает компании как смену присутствия («на мите»): по ней список
    обновляется сразу, а не к следующему опросу (#1567: «не показывает, пока не
    перезагрузишь»). Опрос остаётся страховкой на случай оборванного сокета.
  */
  useEffect(() => {
    if (!crmAlive) return;
    const inCall = new Map<string, boolean>();
    const poll = () => api.activeCalls().then((calls) => {
      setActiveCalls(calls);
      // кто уже в созвоне — чтобы его выход тоже был «сменой»
      for (const c of calls) for (const p of c.participants) if (p.userId) inCall.set(String(p.userId), true);
    }).catch(() => undefined);
    poll();
    // #5435 п. 3: созвоны приходят событиями; опрос — страховка, реже и только на виду
    const stopPoll = everyVisible(poll, 45_000);
    let soon: number | undefined;
    const later = () => { window.clearTimeout(soon); soon = window.setTimeout(poll, 400); };
    /*
      Нагрузка 05.11: на КАЖДЫЙ вход человека в сеть вся компания перечитывала созвоны —
      N входов × N клиентов, на 350 сотрудниках запрос доходил до 15 с. Список созвонов
      меняется, только когда кто-то входит в созвон или выходит из него: перечитываем
      лишь при смене «на мите» (источник meeting) у этого человека.
    */
    const onPresence = (p?: { userId?: string; source?: string }) => {
      if (!p?.userId) return;
      const now = p.source === 'meeting';
      const was = inCall.get(String(p.userId)) ?? false;
      inCall.set(String(p.userId), now);
      if (now !== was) later();
    };
    const socket = getSocket();
    socket.on('presence.updated', onPresence);
    socket.on('connect', later); // сокет переподключился — что-то могли пропустить
    return () => {
      stopPoll(); window.clearTimeout(soon);
      socket.off('presence.updated', onPresence); socket.off('connect', later);
    };
  }, [crmAlive]);

  const [followupId, setFollowupId] = useState('');
  useEffect(() => {
    // гость созвона и экран входа — без учётной записи: спрашивать итоги некому (04.11)
    if (!user?.id) return;
    const show = (e: unknown) => { const id = (e as { id?: string }).id ?? (e as CustomEvent).detail; if (id) setFollowupId(String(id)); };
    const socket = getSocket();
    socket.on('followup.ready', show);
    window.addEventListener('qevo:followup', show);
    // пропустил событие (не был в сети) — покажем при входе (#1525)
    const late = window.setTimeout(() => {
      void import('./components/followup/pending').then((m) => m.pendingFollowup()).then((id) => { if (id) setFollowupId(id); }).catch(() => undefined);
    }, 4000);
    return () => { window.clearTimeout(late); socket.off('followup.ready', show); window.removeEventListener('qevo:followup', show); };
  }, [user?.id]);

  // #4839: пункты планерки больше не кладём в «Черновики» — убираем разложенные прежней версией
  useEffect(() => {
    if (!user?.id || user.role === 'client') return;
    const t = window.setTimeout(() => { void import('./lib/brief-drafts').then((m) => m.dropBriefDrafts(String(user.id))).catch(() => undefined); }, 3000);
    return () => window.clearTimeout(t);
  }, [user?.id, user?.role]);

  // Адрес сменился извне доски (клик по разделу, «назад», уведомление) — пересобираем доску.
  // Подраздел («Клиенты») адрес занимает под себя, доска под ним остаётся как есть.
  useEffect(() => {
    // `/check` — та же задача, только сразу на вкладке «Было/стало» (#4657): доска нужна как обычно
    if (route.section !== 'projects' || (route.view && route.view !== 'check')) return;
    if (route.projectId === boardReported.current.projectId && route.taskId === boardReported.current.taskId) return;
    boardReported.current = { projectId: route.projectId, taskId: route.taskId };
    setBoardJump((j) => ({ projectId: route.projectId, taskId: route.taskId, nonce: j.nonce + 1 }));
    if (route.projectId) setBoardWanted(true);
  }, [route.section, route.view, route.projectId, route.taskId]);

  // Раздел, куда человеку закрыт вход, не должен оставаться в адресе: уводим на фокус.
  useEffect(() => {
    if (!user || user.role === 'client') return;
    const manager = user.role === 'owner' || user.role === 'manager';
    if (route.section === 'radar' && !manager) navigate({ section: 'focus' }, { replace: true });
    if (route.section === 'settings' && route.tab === 'integrations' && user.role !== 'owner') {
      navigate({ section: 'settings' }, { replace: true });
    }
  }, [user, route.section, route.tab]);

  // свайп вниз от верха экрана на телефоне открывает поиск (ТЗ-34, п. 2.3) — событие из Отдела заботы
  useEffect(() => {
    const on = () => setPaletteOpen({});
    window.addEventListener('qevo:palette-open', on);
    return () => window.removeEventListener('qevo:palette-open', on);
  }, []);

  useShortcuts(crmAlive, {
    newTask: () => setNl({}),
    voice: () => setNl({ voice: true }),
    palette: () => setPaletteOpen({}),
    bot: () => setBotPanel(true),
    help: () => setHelpOpen((v) => !v),
    toggleSidebar: () => window.dispatchEvent(new Event('teamcrm:toggle-sidebar')),
    go: (section) => navigate({ section }),
  });

  /**
   * Какой чат открыт: нужен и уведомлениям, и адресу.
   * Ссылка обязана быть стабильной — иначе эффект внутри чатов пересобирается
   * на каждый рендер. Уход из раздела приходит как null уже после смены адреса,
   * поэтому переписываем адрес, только пока мы действительно в чатах.
   */
  const onActiveChat = useCallback((chatId: string | null) => {
    setOpenChatId(chatId);
    const now = parsePath(window.location.pathname);
    // «Встречи» — тоже раздел чата, но со своим адресом: перебивать его нельзя,
    // иначе уход в них тут же отбрасывал бы обратно в переписку.
    if (now.section !== 'chat' || now.view) return;
    // тот же чат — адрес ветки не трогаем: иначе ссылка на ветку тут же превращалась
    // в ссылку на чат, и ветка закрывалась сразу после открытия
    if (chatId && String(now.chatId) === String(chatId) && now.threadId) return;
    navigate({ section: 'chat', chatId: chatId ?? undefined }, { replace: true });
  }, []);

  /** Присоединиться к уже идущему созвону. */
  const joinActiveCall = (roomId?: string) => {
    // уже в этом созвоне — развернуть окно разговора, а не входить заново
    if (callId && (!roomId || roomId === callId)) { window.dispatchEvent(new Event('teamcrm:call-expand')); return; }
    const existing = activeCalls.find((c) => c.canJoin && (!roomId || c.id === roomId));
    if (!existing) return;
    setCallInvite([]);
    setCallId(existing.id);
  };

  /**
   * Звонок из чата: поднимаем комнату и зовём собеседников — им прилетит входящий.
   * Для чата проекта передаём проект: тогда задачи из стенограммы сразу лягут в его доску.
   */
  const callFromChat = async (chat: {
    id: string; title: string; memberIds: string[]; projectId?: string | null; withAi?: boolean;
  }) => {
    // Уже в созвоне — второй не начинаем. Иначе собеседник, с которым вы и так
    // говорите, получал вызов в новую комнату, и разговор рвался пополам.
    if (callId) return;
    // #4782, п. 8: звонок одному — сначала его статус (занят, на созвоне, обед, фокус)
    if (!(await precheckCall(chat.memberIds, user?.id))) return;
    try {
      // Чат передаём серверу: после разбора итог созвона вернётся именно в этот
      // разговор, а не осядет в разделе встреч, куда надо специально пойти.
      const room = await api.startCall(chat.projectId ?? undefined, chat.withAi === true, chat.id);
      setCallInvite(chat.memberIds);
      setCallLabel(chat.title);
      setCallId(room.id);
    } catch { /* недоступность медиа покажет само окно звонка */ }
  };

  /*
    Звонок из карточки задачи.

    Приходит событием, а не свойством: карточку открывают доска, реестр, фокус дня и
    поиск, и тащить обработчик созвона через все эти экраны ради одной кнопки —
    лишнее. Комнате передаём задачу: итог разговора вернётся в её обсуждение.
  */
  useEffect(() => {
    const onRequest = async (e: Event) => {
      const req = (e as CustomEvent<StartCallRequest>).detail;
      if (!req || callId) return;
      if (!req.roomId && !(await precheckCall(req.memberIds, user?.id))) return;
      try {
        // Комната уже есть (созвон из службы заботы) — входим в неё, второй не поднимаем.
        const roomId = req.roomId
          ?? (await api.startCall(req.projectId ?? undefined, false, undefined, req.taskId ?? undefined)).id;
        setCallInvite(req.memberIds);
        setCallCamera(req.video === true);
        setCallId(roomId);
      } catch { /* недоступность медиа покажет само окно звонка */ }
    };
    window.addEventListener(START_CALL_EVENT, onRequest);
    return () => window.removeEventListener(START_CALL_EVENT, onRequest);
  }, [callId, user?.id]);

  /** Созвон из панели чатов: та же комната, что и из чата, только без переписки вокруг. */
  const startCallFromPanel = async ({ memberIds, withAi }: { memberIds: string[]; withAi: boolean }) => {
    if (callId) return; // уже разговариваем — второй созвон рвал бы первый пополам
    if (!(await precheckCall(memberIds, user?.id))) return;
    try {
      const room = await api.startCall(undefined, withAi);
      setCallInvite(memberIds);
      setCallId(room.id);
    } catch { /* недоступность медиа покажет само окно звонка */ }
  };

  // запомненные галочки — сразу при входе, до первой открытой формы
  useSeedStickyChecks();
  // настройки эффектов (ТЗ-23) — из аккаунта, общие на все устройства
  setEffectsPrefs(user?.uiPrefs?.effects);
  // обучение (#4605): что пройдено — из аккаунта, общее на все устройства
  seedTour(user?.id ? String(user.id) : null, user?.uiPrefs ? (user.uiPrefs.tour ?? {}) : undefined);
  seedNewbieStart(user?.id ? String(user.id) : null, user?.uiPrefs ? (user.uiPrefs.welcome ?? {}) : undefined);
  const tourWanted = useTourWanted();
  // #4632: бот начат и не закрыт — продолжаем его и после перезагрузки
  // настроек ещё нет (#4696) — первый запуск не показываем: неизвестно, пройден ли он
  // #4864: открытое окно «Откуда переносим задачи?» (care) тоже продолжается после перезагрузки
  const welcome = useWelcome(!user?.uiPrefs || (user.uiPrefs.welcome?.done && !user.uiPrefs.welcome.bot && !user.uiPrefs.welcome.care));
  // #4779: сначала знакомство (имя, пространство), потом первый запуск
  const [namesLater, setNamesLater] = useState(false);
  const needNames = !!user?.uiPrefs?.setupNames && !namesLater;
  // #5467: после создания пространства — окно про Telegram; пока оно открыто, приветствие ждёт
  const [tgClosed, setTgClosed] = useState(false);
  const tgSaved = user?.uiPrefs?.tgOffer;
  // #5740: владелец назвал пространство до появления окна — у него нет и отметки; ему — только пока нет первой задачи
  const tgPrefs = tgSaved ?? (user?.role === 'owner' && user.uiPrefs && !user.uiPrefs.setupNames ? TG_BEFORE : undefined);
  const tgDue = !needNames && !tgClosed && !!tgPrefs && !tgPrefs.done && !!tgPrefs.due && Date.parse(tgPrefs.due) <= Date.now();
  /*
    #5591 п. 2: сначала человек видит свою первую задачу, потом — одно спокойное окно про
    Telegram: задача есть, карточка закрыта, других окон на экране нет.
  */
  const newbie = useNewbie(!!user && tgDue);
  const [tgReady, setTgReady] = useState(false);
  // #5740: первой задачи так и нет — то же окно на следующий день после названия пространства (включается в консоли)
  const [tgInvite, setTgInvite] = useState(false);
  const tgWait = tgDue && newbie === true && ((tgPrefs?.later ?? 0) > 0 || new Date(tgPrefs!.due!).toDateString() !== new Date().toDateString());
  useEffect(() => { if (tgWait) void api.telegramStatus().then((s) => setTgInvite(!!s.invite && !s.linked)).catch(() => undefined); }, [tgWait]);
  // кнопка письма «Подключить Telegram» — /focus?connect=telegram
  const [tgMail, setTgMail] = useState(false);
  useEffect(() => {
    if (!user || needNames || params.get('connect') !== 'telegram') return;
    window.history.replaceState(null, '', window.location.pathname);
    setTgMail(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- адрес читаем при входе, а не на каждый рендер
  }, [user, needNames]);
  useEffect(() => {
    if (!tgDue || tgReady || !(newbie === false ? tgSaved : tgWait && tgInvite)) return;
    let calm = 0;
    const t = window.setInterval(() => {
      const busy = document.hidden || !!document.querySelector('.ui-backdrop, .modal-overlay, .drawer-overlay, .tour-layer, .wl-layer, .wl-bot, .wl-spot, .call-panel, .sheet-overlay, .bb-undo');
      calm = busy ? 0 : calm + 1;
      if (calm >= 4) setTgReady(true);
    }, 1000);
    return () => window.clearInterval(t);
  }, [tgDue, newbie, tgReady, tgSaved, tgWait, tgInvite]);
  const showTg = tgMail || (tgDue && tgReady);
  // вошли по кнопке сайта /login или /register — дальше «Фокус дня»
  useEffect(() => { if (user && isAuthPath()) navigate('/focus', { replace: true }); }, [user]);
  // #5670: кнопка письма «Создать первую задачу» — /projects?new=task; приветствие подождёт закрытия формы
  const [mailTask, setMailTask] = useState(false);
  useEffect(() => {
    if (!user || needNames || params.get('new') !== 'task') return;
    window.history.replaceState(null, '', window.location.pathname);
    setMailTask(true); setNl({});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- адрес читаем при входе, а не на каждый рендер
  }, [user, needNames]);
  useEffect(() => { if (mailTask && !nl) setMailTask(false); }, [mailTask, nl]);
  // чаты своим куском — подтягиваем в простое, чтобы открывались сразу
  useEffect(() => { if (user) preloadWhenIdle(ChatsPage, ChatOverlay); }, [user]);
  /*
    #5023: один раз на устройстве предлагаем уведомления о личных сообщениях — окном «Да / Нет»
    (непрошеный системный запрос браузеры глушат). Ответ запоминается; поменять — Профиль → Уведомления.
  */
  useEffect(() => {
    if (!user || user.role === 'client' || isNativeShell() || dmPushAsked() || notificationPermission() !== 'default') return;
    const t = window.setTimeout(async () => {
      // #5591 п. 3: писать в личку пока некому — спросим, когда в команде появится второй
      const team = await api.listUsers().catch(() => [] as unknown[]);
      if (document.hidden || dmPushAsked() || team.length < 2) return;
      void confirmAction({
        title: 'Показывать уведомления о личных сообщениях?',
        description: 'Когда вам напишут в личку, а QEVO открыт в другой вкладке или свёрнут, браузер покажет уведомление. Сообщения в группах — без уведомлений. Отключить можно в Профиле → Уведомления.',
        confirmLabel: 'Да', cancelLabel: 'Нет',
      }).then((yes) => { if (yes) void enableDmPush(); else setDmPush(false); });
    }, 20_000);
    return () => window.clearTimeout(t);
  }, [user]);
  const counters = useNavCounters(crmAlive, route.section);
  const { incoming, accept, decline } = useIncomingCalls(crmAlive, !!callId);
  // гость ждёт за дверью, а в комнате никого — зов с кнопкой «Войти» в любом разделе
  const hostCall = useGuestHostCalls(crmAlive);
  // напоминания о встречах приходят в любой раздел: календарь для этого открывать не нужно
  useCalendarReminders(crmAlive);
  // позвали через @ в ленте — узнать об этом человек должен из любого раздела
  useFeedMentions(crmAlive, () => navigate({ section: 'news' }));
  // напоминание о просроченном должно догонять человека в любом разделе
  useAssistantPings(crmAlive, () => navigate({ section: 'focus' }));
  // повестка встречи и итог её разбора приходят в любой раздел
  useMeetingModerator(
    crmAlive,
    () => navigate({ section: 'focus' }),
    (meetingId) => navigate({ section: 'chat', view: 'meetings', meetingId }),
  );
  const { unread } = useChatNotifications(
    crmAlive,
    user?.id ? String(user.id) : null,
    // открытый чат — в разделе или в окне поверх CRM: по нему всплывашки не нужны
    route.section === 'chat' && !route.view ? openChatId : overlayActive,
    (chatId, threadId) => navigate({ section: 'chat', chatId, threadId: chatId ? threadId : undefined }),
  );
  // заголовок вкладки мигает, когда появилось новое: в соседней вкладке иначе не видно
  useTabAlert(crmAlive, counters, unread);
  // консоль: новые обращения и ответы клиентов — единственное, о чём здесь сообщают
  useConsoleAlerts(!!user && !!user.platformStaff && consoleMode);

  // Гость по ссылке `/meet/<токен>` — до всякой авторизации: у него нет учётной записи,
  // и экран входа на его пути означал бы «встреча только для сотрудников».
  // оператор консоли поддержки по пропуску из support.qevo.one — тоже до входа
  if (meetPathId === 'op') return <Suspense fallback={pageFallback}><OperatorCallPage /></Suspense>;
  if (guestMeetToken) return <Suspense fallback={pageFallback}><GuestMeetPage token={guestMeetToken} /></Suspense>;
  // «Скачать приложение» — тоже до входа: ссылку присылают новому сотруднику (волна 12).
  if (window.location.pathname.replace(/\/+$/, '') === '/get') return <Suspense fallback={pageFallback}><GetAppPage /></Suspense>;
  // #5663: адрес этой страницы указан в магазинах приложений
  if (window.location.pathname.replace(/\/+$/, '') === '/delete-account') return <Suspense fallback={pageFallback}><DeleteAccountPage /></Suspense>;
  // Политики (#4675) — тоже до входа: на них ведёт галочка формы регистрации.
  const legalKind = legalKindOf(window.location.pathname);
  if (legalKind) return <Suspense fallback={pageFallback}><LegalPage kind={legalKind} /></Suspense>;

  if (inviteToken) return <Suspense fallback={null}><AcceptInvitePage token={inviteToken} /></Suspense>;
  if (joinToken) return <Suspense fallback={null}><JoinOrgPage token={joinToken} /></Suspense>;
  if (resetToken) return <Suspense fallback={null}><ResetPasswordPage token={resetToken} /></Suspense>;
  if (verifyToken) return <Suspense fallback={null}><VerifyEmailPage token={verifyToken} /></Suspense>;

  if (loading) {
    return (
      <div className="center-screen">
        <div className="spinner" />
      </div>
    );
  }

  // постоянная ссылка встречи без входа — открытая страница; «я сотрудник» ведёт к входу здесь же
  if (!user && meetingPublicId && !staffLogin) {
    return <Suspense fallback={pageFallback}><GuestMeetPage publicId={meetingPublicId} onStaffLogin={() => setStaffLogin(true)} /></Suspense>;
  }
  if (!user) return <LoginPage />;

  if (mfaGate) return <Suspense fallback={null}><MfaGate onLogout={() => void logout()} /></Suspense>;
  // Заблокировано: ничего из содержимого не рисуем — ни в переключателе приложений, ни глазу соседа.
  if (lock.locked) return <LockScreen onUnlock={lock.unlock} />;
  // Версия оболочки ниже минимальной — только «скачать обновление».
  if (mobile.verdict === 'required' && mobile.config?.android) {
    return <Suspense fallback={null}><UpdateSheet release={mobile.config.android} required onClose={() => undefined} /></Suspense>;
  }

  // клиент видит отдельный портал (без внутренних досок/финансов)
  if (user.role === 'client') return <Suspense fallback={pageFallback}><ClientPortal /></Suspense>;

  /*
    Консоль техотдела — своё рабочее место, а не CRM со скрытой строкой меню.

    На этом адресе человек занят одним: разбирает обращения клиентов. Доски, задачи,
    календарь, лента, панель чатов и диктовка задач голосом здесь не просто лишние —
    они путают: сотрудник вендора видел бы СВОЮ компанию рядом с чужими обращениями и
    легко принял бы одно за другое. Поэтому от оболочки остаются три вещи: консоль,
    панель разговора и созвон. Остальное — на основном домене, отдельной вкладкой.

    Тем, кто не в техотделе, этот адрес не показывает ничего: не пустой каркас и не
    отказ на пол-экрана, а строчка с дорогой обратно.
  */
  if (consoleMode) {
    if (!user.platformStaff) {
      return (
        <div className="center-screen console-denied">
          <p>Этот адрес — рабочее место службы заботы.</p>
          <a className="ui-btn ui-btn-primary ui-btn-sm" href={mainSiteHref()}>Перейти в CRM</a>
        </div>
      );
    }
    return (
      <div className="shell console-shell">
        <Suspense fallback={null}><ConsoleTopBar name={user.fullName} avatarPath={avatarPath} onLogout={logout} /></Suspense>
        <div className="console-body">
          <main className="console-main">
            <Suspense fallback={pageFallback}><ConsolePage route={route} /></Suspense>
          </main>

          {/*
            Разговор — правой колонкой рядом с очередью, а не окошком поверх страницы.

            Панель та же, что у человека (второго мессенджера с той же лентой не заводим),
            но здесь она открывается на ВЫБРАННОМ обращении: щёлкнул в очереди — справа
            переписка с этим клиентом, кнопка «Взять себе» и поле ответа.
          */}
          <SupportDock embedded />
        </div>

        {/* Всплывашки консоли: «новое обращение», «клиент ответил» — щелчок открывает разговор. */}
        <Toasts onOpenChat={() => undefined} onOpenSupport={(id) => openSupport(id)} />

        {/*
          Созвон по обращению обязан работать и здесь: без него «позвоните мне» упирается
          в никуда. А вот ВХОДЯЩИХ звонков в консоли нет: сюда не звонят коллеги из своей
          компании — созвон с клиентом начинается из разговора по согласию обеих сторон.
        */}
        {callId && (
          <Suspense fallback={null}><CallPanel
            key={callId}
            meetingId={callId}
            inviteUserIds={callInvite} calleeLabel={callLabel}
            withCamera={callCamera}
            onClose={() => { setCallId(null); setCallInvite([]); setCallCamera(false); }}
          /></Suspense>
        )}
      </div>
    );
  }

  const canManage = user.role === 'owner' || user.role === 'manager';

  return (
    <div className="shell">
      <Sidebar
        route={route}
        user={user}
        organizations={organizations}
        avatarPath={avatarPath}
        unread={unread}
        counters={counters}
        activeCalls={activeCalls.filter((c) => c.canJoin).map((c) => ({
          id: c.id, startedAt: c.startedAt, wasIn: !!c.wasIn,
          // себя в списке «кто в созвоне» не показываем
          names: c.participants.filter((p) => String(p.userId ?? '') !== String(user.id)).map((p) => p.displayName),
        }))}
        inCall={!!callId}
        currentCallId={callId}
        onSwitchOrg={onSwitchOrg}
        onSearch={(voice) => setPaletteOpen({ voice })}
        onHoverSection={(section) => {
          if (section === 'focus') prefetchFocus();
          if (section === 'radar' && canManage) prefetchRadar();
          // #5427 п. 8: «Новости» грузились ~8 с (код и стили ленты) — подтягиваем заранее
          if (section === 'news') void import('./pages/FeedPage');
        }}
        onJoinCall={joinActiveCall}
        onOpenSecretary={(journal) => setSecretaryOpen(journal ? 'journal' : true)}
        onLogout={logout}
      />

      {/*
        Разделы не пересобираются при переключении: однажды открытый остаётся
        смонтированным и просто прячется. Это и есть требование ТЗ «без спиннеров» —
        доска не грузит заново проекты и задачи, чат не теряет ленту и прокрутку.
        Ключ по организации: при её смене всё содержимое обязано исчезнуть, иначе
        человек увидит данные чужой компании.
      */}
      <main className="app-main" key={user.tenantId}>
        <OfflineBar online={offline.online} items={offline.items} summary={offline.summary} onRetry={offline.flush} />
        {user.qaSwitch?.actingAs && <Suspense fallback={null}><QaSwitchBar name={user.fullName} /></Suspense>}
        <Suspense fallback={null}><SystemNoticeBar /></Suspense>
        {/* #5419 п. 4, #5525: пояс устройства не тот, что в профиле — полосой над разделом, а не поверх кнопок */}
        <Suspense fallback={null}><TzMismatchPrompt /></Suspense>
        {!user.platformStaff && <Suspense fallback={null}><BillingBar isOwner={user.role === 'owner'} /></Suspense>}
        {emailUnverified && !user.qaSwitch?.actingAs && (
          <Suspense fallback={null}><VerifyEmailBar email={user.email} onVerified={() => setEmailUnverified(false)} /></Suspense>
        )}
        {visited.has('focus') && (
          <Pane active={route.section === 'focus'}>
            <FocusPage
              active={route.section === 'focus'}
              onOpenTask={(projectId, taskId) => navigate({ section: 'projects', projectId, taskId })}
              onJoinCall={(roomId) => { setCallInvite([]); setCallId(roomId); }}
            />
          </Pane>
        )}
        {visited.has('projects') && (
          <Pane active={route.section === 'projects'}>
            {/*
              Без номера проекта в адресе показываем СПИСОК проектов таблицей, а доска
              остаётся жить под ним со всеми загруженными задачами: возврат к доске
              должен быть мгновенным, как и раньше.
            */}
            {/* #5079/#5078: «Спринты» и «Scrum» — подпункты «Задачи, проекты и спринты», доска под ними не меняется */}
            {!route.projectId && (route.view === 'sprints' || route.view === 'scrum') ? (
              <div className="pane-fill" style={{ overflow: 'auto' }}>
                <Suspense fallback={null}>
                  <SprintsPage key="sprints" onOpenTask={(projectId, taskId) => navigate({ section: 'projects', projectId, taskId })} />
                </Suspense>
              </div>
            ) : !route.projectId && (
              <ProjectsPage onOpen={(projectId) => navigate({ section: 'projects', projectId })} />
            )}
            <div className="pane-fill" style={{ display: route.projectId ? 'flex' : 'none' }}>
            {/* #5435: под «Спринтами» и списком проектов доска не грузится, пока её ни разу не открыли */}
            {boardWanted && <BoardPage
              key={boardJump.nonce}
              onVoiceTask={() => setNl({ voice: true })}
              initial={boardJump.projectId ? { projectId: boardJump.projectId, taskId: boardJump.taskId } : undefined}
              onNavigate={(projectId, taskId) => {
                boardReported.current = { projectId: projectId ?? undefined, taskId: taskId ?? undefined };
                // Доска живёт в фоне и может доложить о себе, когда открыт другой раздел
                // или подраздел, — адрес тогда принадлежит не ей.
                const now = parsePath(window.location.pathname);
                if (now.section !== 'projects' || now.view) return;
                // На «/projects» открыт СПИСОК проектов — доска, живущая под ним в
                // фоне, не вправе подменять адрес своим последним проектом.
                if (!now.projectId) return;
                const back = taskBack.current;
                if (back && taskId) back.seen = true;
                if (back?.seen && !taskId && now.taskId && String(projectId) === now.projectId) {
                  taskBack.current = null;
                  navigate(back.path, { replace: true });
                  return;
                }
                navigate(
                  { section: 'projects', projectId: projectId ?? undefined, taskId: taskId ?? undefined },
                  { replace: true },
                );
              }}
            />}
            </div>
          </Pane>
        )}
        {visited.has('chat') && (
          <Pane active={route.section === 'chat' && !route.view}>
            <ChatsPage
              shown={route.section === 'chat' && !route.view}
              onCall={callFromChat}
              onActiveChat={onActiveChat}
              initialChatId={route.chatId ?? null}
              initialThreadId={route.threadId ?? null}
              inCall={!!callId}
            />
          </Pane>
        )}
        {/* Остальное открывают редко и ненадолго — держать это в памяти незачем */}
        {/* Новости — свой раздел, а не вкладка чатов: это издание компании, а не переписка */}
        {route.section === 'news' && <Suspense fallback={pageFallback}><FeedPage postId={route.postId} /></Suspense>}
        {route.section === 'inbox' && <Suspense fallback={pageFallback}><InboxPage tab={route.tab} /></Suspense>}
        {route.section === 'chat' && route.view === 'postcall' && (
          <Suspense fallback={pageFallback}><PostCallPage meetingId={route.meetingId} roomId={route.roomId} /></Suspense>
        )}
        {route.section === 'chat' && route.view === 'meetings' && (
          <Suspense fallback={pageFallback}><MeetingsPage openMeetingId={route.meetingId} onEnterGuestMeet={(roomId) => { setCallInvite([]); setCallId(roomId); }} onStartCall={startCallFromPanel} inCall={!!callId} /></Suspense>
        )}
        {route.section === 'calendar' && (
          <Suspense fallback={pageFallback}><CalendarPage onStartCall={(roomId) => { setCallInvite([]); setCallId(roomId); }} /></Suspense>
        )}
        {/* Встреча по постоянной ссылке (ТЗ-14): страница перед входом — время, состояние, проверка устройств */}
        {route.section === 'meet' && route.meetId && (
          <Suspense fallback={pageFallback}>
            {route.meetId.length > 20
              ? <GuestMeetPage token={route.meetId} />
              : <MeetingPage publicId={route.meetId} inCall={!!callId} onJoin={(roomId) => { setCallInvite([]); setCallId(roomId); }} />}
          </Suspense>
        )}
        {/*
          Реестр задач остаётся смонтированным, как «Фокус» и доски: набранные фильтры
          и страница обязаны выжить переход в задачу и обратно — иначе человек, открыв
          третью задачу из списка, каждый раз начинает отбор заново.
        */}
        {/* Пакет задач — отдельный экран той же секции: реестр под ним не показываем. */}
        {visited.has('tasks') && (
          <Pane active={route.section === 'tasks' && route.view !== 'batch' && route.view !== 'created'}>
            <TasksPage
              active={route.section === 'tasks' && route.view !== 'batch' && route.view !== 'created'}
              onNewTask={() => setNl({})}
              onVoiceTask={() => setNl({ voice: true })}
              scope={toScope(route.view === 'batch' || route.view === 'created' ? undefined : route.view)}
              onScope={(scope) => navigate({ section: 'tasks', view: scope === MY_SCOPE ? undefined : scope })}
              onOpenTask={(projectId, taskId) => {
                taskBack.current = { path: window.location.pathname, seen: false };
                navigate({ section: 'projects', projectId, taskId });
              }}
            />
          </Pane>
        )}
        {/* Результат пакетного создания задач: свой адрес, переживает перезагрузку (ТЗ-10). */}
        {route.section === 'tasks' && route.view === 'batch' && route.batchId && (
          <Suspense fallback={pageFallback}><TaskBatchPage batchId={route.batchId} /></Suspense>
        )}
        {route.section === 'tasks' && route.view === 'created' && route.taskIds && (
          <Suspense fallback={pageFallback}><TaskBatchPage taskIds={route.taskIds} /></Suspense>
        )}
        {route.section === 'radar' && canManage && <Suspense fallback={pageFallback}><PulsePage /></Suspense>}
        {route.section === 'search' && <Suspense fallback={pageFallback}><SearchPage query={route.view ?? ''} /></Suspense>}
        {route.section === 'stickers' && <Suspense fallback={pageFallback}><StickersPage focusIds={route.stickerIds} /></Suspense>}
        {route.section === 'vault' && <Suspense fallback={pageFallback}><VaultPage sectionId={route.tab} itemId={route.view} /></Suspense>}
        {route.section === 'clients' && CLIENTS_ENABLED && (
          <Suspense fallback={pageFallback}><ClientsPage clientId={route.clientId} /></Suspense>
        )}
        {route.section === 'support' && (
          <Suspense fallback={pageFallback}><SupportPage /></Suspense>
        )}
        {/*
          Консоль техотдела вендора.

          Проверка здесь — чтобы клиент не увидел пустой каркас, набрав адрес руками;
          настоящая защита на сервере: каждая ручка консоли спрашивает техотдел.
        */}
        {route.section === 'console' && user.platformStaff && <Suspense fallback={pageFallback}><ConsolePage route={route} /></Suspense>}
        {route.section === 'settings' && <Suspense fallback={pageFallback}><SettingsPage route={route} role={user.role} /></Suspense>}
        {route.section === 'profile' && (
          <ProfilePanel onClose={() => navigate({ section: 'settings' })} onAvatar={setAvatarPath} initialTab={route.tab === 'notify' || route.tab === 'security' ? route.tab : undefined} />
        )}
      </main>

      {route.section !== 'chat' && (
        <ChatBar
          expanded={barExpanded}
          onToggle={toggleBar}
          onOpenChat={openChatAnywhere}
          onCollapse={() => { if (barExpanded) toggleBar(); }}
          onStartCall={startCallFromPanel}
          inCall={!!callId}
          onOpenAi={() => openChatAnywhere('anthill')}
          onNewChat={() => navigate({ section: 'chat' })}
          currentUserId={String(user.id)}
          onCallUserIds={new Set(activeCalls.flatMap((c) => c.participants.map((p) => String(p.userId ?? ''))).filter(Boolean))}
          activeChatId={overlayChat}
        />
      )}
      {overlayChat && route.section !== 'chat' && (
        <ChatOverlay
          chatId={overlayChat}
          width={overlayWidth}
          onWidth={rememberWidth}
          onClose={() => { setOverlayChat(null); setOverlayActive(null); }}
          onCall={callFromChat}
          inCall={!!callId}
          onActiveChat={setOverlayActive}
          context={{ taskId: route.taskId ?? boardReported.current.taskId, projectId: route.projectId ?? boardReported.current.projectId }}
        />
      )}

      {/*
        Служба заботы — поверх любого раздела (ТЗ-8).

        Живёт рядом с чат-баром, а не внутри раздела: у человека, у которого что-то
        сломалось, помощь должна быть под рукой на любом экране и без ухода со
        страницы — он видит свою задачу и разговор одновременно.
      */}
      <SupportDock />

      {/* Подразделы, живущие поверх своего раздела: адрес у них свой, экран — родительский */}
      {/* демо «ИИ-созвон за 30 секунд» (ТЗ-24) — во весь экран, как звонок */}
      {route.section === 'focus' && route.view === 'ai-call' && (
        <Suspense fallback={null}><AiDemoPage /></Suspense>
      )}
      {/* #5428 п. 11: неизвестный адрес — сообщение и кнопка «На главную» вместо молчаливого «Фокуса дня» */}
      {route.section === 'focus' && route.view === 'notfound' && (
        <div role="alertdialog" aria-labelledby="nf-title" style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'grid', placeItems: 'center', background: 'var(--bg)', padding: 24 }}>
          <div style={{ textAlign: 'center', maxWidth: 360 }}>
            <h2 id="nf-title" style={{ margin: '0 0 8px' }}>Раздел не найден</h2>
            <p className="dim" style={{ margin: '0 0 20px' }}>Такого адреса в QEVO нет — возможно, ссылка устарела или в ней опечатка.</p>
            <button type="button" className="ui-btn ui-btn-primary ui-btn-md" style={{ minHeight: 44 }} onClick={() => navigate({ section: 'focus' })}>На главную</button>
          </div>
        </div>
      )}
      {route.section === 'focus' && route.view === 'inbox' && canManage && (
        <InboxPanel onClose={() => navigate({ section: 'focus' })} />
      )}

      {/* «Черновик» несозданной задачи — в любом разделе (#1534) */}
      <TaskDraftButton />

      <Toasts
        onOpenChat={(chatId, threadId) => navigate({ section: 'chat', chatId: chatId ?? undefined, threadId: chatId ? threadId : undefined })}
        onOpenFeed={() => navigate({ section: 'news' })}
        onOpenFocus={() => navigate({ section: 'focus' })}
        onOpenMeetings={() => navigate({ section: 'chat', view: 'meetings' })}
        onOpenInbox={openInboxItem}
      />

      {/* Глубокая работа (ТЗ-16): таймер поверх всего, тишина, «постучать срочно». */}
      <FocusSessionHost onOpenTask={(projectId, taskId) => navigate({ section: 'projects', projectId, taskId })} />

      {/*
        Обновление приложения (просьба заказчика): вышла новая сборка — лист снизу,
        одно нажатие, приложение скачивает и ставит себя само. «Позже» молчит час
        в этом запуске; при следующем запуске окно появится снова.
      */}
      {mobile.offer && mobile.config?.android && (
        <Suspense fallback={null}><UpdateSheet release={mobile.config.android} onClose={mobile.skip} /></Suspense>
      )}
      {callId && (
        <Suspense fallback={null}><CallPanel
          key={callId}
          meetingId={callId}
          inviteUserIds={callInvite} calleeLabel={callLabel}
          withCamera={callCamera}
          onClose={(end) => {
            setCallId(null); setCallInvite([]); setCallCamera(false);
            // Итоги встречи (ТЗ-22): звонок с записью не исчезает молча. Вышел последним —
            // сразу итоги; ушёл раньше остальных — итоги придут, когда встреча закончится.
            if (!end?.recorded) return;
            if (end.last) navigate({ section: 'chat', view: 'postcall', roomId: end.roomId });
            else showToast({ title: 'Вы вышли из созвона', body: 'Итоги встречи придут, когда она закончится', section: 'meetings' });
          }}
        /></Suspense>
      )}
      {/* В этой же комнате уже сидим — звать незачем */}
      {hostCall.call && callId !== hostCall.call.roomId && (
        <GuestHostCallCard
          call={hostCall.call}
          onJoin={(roomId) => { setCallInvite([]); setCallId(roomId); }}
          onDismiss={hostCall.dismiss}
        />
      )}
      {incoming && !callId && (
        <IncomingCallDialog
          call={incoming}
          onAccept={() => { const id = accept(); if (id) { setCallInvite([]); setCallId(id); } }}
          onDecline={decline}
        />
      )}
      {/* уже на мите, а зовут на другой: «Перейти» — CallPanel с новым key выходит из прежней комнаты */}
      {incoming && callId && callId !== incoming.meetingId && (
        <IncomingCallBanner
          call={incoming}
          onAccept={() => { const id = accept(); if (id) { setCallInvite([]); setCallCamera(false); setCallLabel(undefined); setCallId(id); } }}
          onDecline={decline}
        />
      )}
      {/*
        #4997, шаг 0.1: плавающего микрофона больше нет — голос теперь удержанием центральной
        кнопки бота. #5014: меню на телефоне — бургер вверху слева, откуда и выезжает панель
        разделов (раньше — кружок с инициалами справа, его не находили). Класс прежний — на него
        опирается шаг обучения.
      */}
      <button className="mob-avatar" onClick={() => window.dispatchEvent(new Event('teamcrm:open-sidebar'))} aria-label="Меню и все разделы" title="Меню">
        <Icon name="menu" size={22} />
      </button>
      {phoneTitleFor(route) && <b className="mob-title" aria-hidden="true">{phoneTitleFor(route)}</b>}

      {/*
        Нижние вкладки — только на телефоне (CSS прячет их шире 720px).

        «Ещё» открывает ту же панель разделов, что и раньше, — второго меню нет.
      */}
      {(firstTaskFresh() || (tgDue && !!tgSaved) || showTg) && <i data-tour-hold hidden />}
      {tourWanted && <Suspense fallback={null}><TourHost route={route} /></Suspense>}
      {/* пока кусок первого запуска грузится, обучение ждёт (data-tour-hold) */}
      {needNames && <Suspense fallback={null}><SetupNames onDone={() => setNamesLater(true)} /></Suspense>}
      {showTg && <Suspense fallback={null}><TgOffer prefs={tgPrefs ?? {}} again={tgMail || newbie === true} mail={tgMail} onClose={() => { setTgClosed(true); setTgMail(false); }} /></Suspense>}
      {welcome > 0 && !needNames && !showTg && !mailTask && <Suspense fallback={<i data-tour-hold hidden />}><WelcomeHost key={welcome} resume={welcome < 2} /></Suspense>}
      {/* ТЗ 10.11: «Порекомендовали бы QEVO коллеге?» — не поверх знакомства с продуктом */}
      {welcome === 0 && !needNames && !showTg && user && <Suspense fallback={null}><NpsPrompt /></Suspense>}
      {followupId && <Suspense fallback={null}><FollowupPopup key={followupId} id={followupId} onClose={() => setFollowupId('')} /></Suspense>}

      <BottomNav
        route={route}
        unread={unread}
        counters={counters}
        onMore={() => window.dispatchEvent(new Event('teamcrm:open-sidebar'))}
      />

      <SelectionBar />
      {paletteOpen && (
        <CommandPalette
          role={user.role}
          autoVoice={paletteOpen.voice}
          onClose={() => setPaletteOpen(null)}
          onCreate={(opts) => setNl(opts)}
        />
      )}
      {secretaryOpen && (
        <SecretaryPanel
          canManage={user.role === 'owner' || user.role === 'manager'}
          focusId={secretaryFocus}
          initialTab={secretaryOpen === 'journal' || secretaryOpen === 'docs' || secretaryOpen === 'commitments' ? secretaryOpen : undefined}
          onClose={() => { setSecretaryOpen(false); setSecretaryFocus(null); }}
        />
      )}
      {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
      {centerOpen && <NotificationCenter onClose={() => setCenterOpen(false)} />}
      {/*
        Колокольчик на узком экране — сверху справа: левой панели нет, правой панели
        чатов тоже. На широком он живёт в левой панели рядом с аккаунтом (CSS).
      */}
      <NotificationBell className="notif-bell-float" />
      {nl && (
        <NlCommandModal
          key={nl.draft?.id ?? 'nl'}
          onClose={() => setNl(null)}
          initialText={nl.text}
          draft={nl.draft}
          autoRecord={nl.voice}
          /* Доска, на которой человек работает: диктуя задачу, он имеет в виду её,
             а не «выберите проект из списка». Раздел мог смениться — тогда берём
             последнюю открытую доску. */
          currentProjectId={route.projectId ?? boardReported.current.projectId ?? null}
          /* ТЗ-31: на доске — она и есть проект; не на доске — последняя доска лишь среди вариантов */
          currentKind={route.projectId ? 'board' : 'last'}
          onCreated={(projectId, taskId) => { void stickerTaskCreated(String(taskId)); navigate({ section: 'projects', projectId, taskId }); }}
        />
      )}
      {sticker && <QuickSticker prefill={sticker} onClose={() => setSticker(null)} />}
      {botPanel && <BotDrawer onClose={() => setBotPanel(false)} />}
    </div>
  );
}
