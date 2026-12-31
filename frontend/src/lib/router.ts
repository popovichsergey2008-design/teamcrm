/**
 * Мини-роутер TEAMCRM на History API.
 *
 * Зачем свой, а не react-router: нужен ровно разбор пути, переход и подписка на
 * изменение — это сотня строк. Во фронте нет ни одной UI-зависимости намеренно
 * (см. Icon.tsx), и ради navigate() ломать это правило не стоит.
 *
 * Что было до него: раздел лежал в localStorage (`teamcrm.route`). Из-за этого
 * ссылку на задачу нельзя было никому отправить, «назад» в браузере выкидывало
 * из приложения целиком, а две вкладки дрались за один и тот же ключ.
 */
import { useEffect, useState } from 'react';

export type Section = 'focus' | 'calendar' | 'news' | 'tasks' | 'projects' | 'chat' | 'radar' | 'support'
  /** Клиенты (ТЗ-17): `/clients`, карточка — `/clients/:id` */
  | 'clients'
  /** Консоль техотдела вендора: клиентам этого раздела не существует. */
  | 'console'
  | 'settings' | 'profile'
  /** Встреча по постоянной ссылке `/meet/{publicId}` (ТЗ-14): в меню её нет, в неё приходят по ссылке. */
  | 'meet'
  /** #4807 §6: «Входящие» — `/inbox`, вкладка — `/inbox/ai` и т. п. */
  | 'inbox'
  /** #4922: страница поиска `/search/<запрос>`; запрос — в `view` */
  | 'search'
  /** #4997: стикеры-напоминалки — `/stickers` */
  | 'stickers'
  /** #5682: «Доступы» — `/vault`, раздел — `/vault/:id` */
  | 'vault';

/**
 * Разобранный адрес. Плоский на одном уровне: сузить тип по секции можно и в месте
 * использования, а разбирать вложенный union в каждом обработчике — шумно.
 */
export type Route = {
  section: Section;
  /** подраздел секции: `inbox` (в фокусе), `clients` (в проектах), `meetings` (в чате) */
  view?: string;
  projectId?: string;
  taskId?: string;
  chatId?: string;
  /** ветка в чате: `/chat/:id/thread/:rootId` — из push и ссылок (ТЗ-9) */
  threadId?: string;
  /** вкладка настроек */
  tab?: string;
  /** пакет задач из быстрой команды: `/tasks/batch/:id` (ТЗ-10) */
  batchId?: string;
  /** только что созданные задачи, номера через запятую: `/tasks/created/1,2,3` */
  taskIds?: string;
  /** встреча: `/meet/:publicId` (ТЗ-14) */
  meetId?: string;
  /** карточка клиента: `/clients/:id` (ТЗ-17) */
  clientId?: string;
  /** пост в «Новостях»: `/news/:id` (ТЗ-20) — ссылки из писем, push и хайлайтов */
  postId?: string;
  /** стикеры из напоминания, номера через запятую: `/stickers/12` (#5537) */
  stickerIds?: string;
  /** встреча с записью: `/meetings/:id?t=735` (ТЗ-21) — из ответов памяти и обещаний */
  meetingId?: string;
  /**
   * Итоги встречи сразу после звонка (ТЗ-22): `/postcall/room/:roomId`, пока встреча ещё
   * дописывается, затем `/meetings/:id/postcall`.
   */
  roomId?: string;
};

const SECTIONS: Section[] = [
  'focus', 'calendar', 'news', 'tasks', 'projects', 'chat', 'radar', 'support', 'console', 'settings', 'profile', 'meet', 'clients', 'inbox', 'search', 'stickers', 'vault',
];

/** Первые части адресов, которые разбирает не роутер (App, main, вход) — для них «не найдено» не показываем. */
const OTHER_PATHS = new Set([
  'call', 'drafts', 'more', 'secretary', 'register', 'signup', 'login', 'signin', 'get', 'onboarding', 'index.html', 'app',
  'demo', 'join', 'invite', 'reset', 'verify', 'oauth', 'auth', 'legal', 'delete-account', 'tg', 'book', 'r', 'cc', 'api', 'welcome', 'start',
]);

/** По ТЗ приложение открывается на «Фокусе дня», а не на досках. */
export const DEFAULT_PATH = '/focus';

/**
 * Адрес консоли техподдержки — тот же сайт под своим именем (ТЗ-8).
 *
 * Открытый по нему QEVO сразу показывает консоль: у техотдела свой вход, и идти
 * через «Фокус дня» ему незачем. Дальше по сайту он ходит как обычно — приложение
 * одно, отдельной сборки для поддомена нет.
 *
 * Скрытием это не является и являться не должно: права проверяет сервер, а адрес
 * лишь избавляет клиентов от лишней строки в чужой адресной строке.
 */
const CONSOLE_HOST = 'console.';

export function isConsoleHost(): boolean {
  return window.location.hostname.startsWith(CONSOLE_HOST);
}

/**
 * Куда вести за консолью с основного домена.
 *
 * На боевом адресе — на поддомен: у техотдела свой вход, и в меню обычного сайта
 * консоли нет. В разработке (localhost, голый IP) поддомена не существует — там
 * остаёмся внутри приложения, иначе ссылка вела бы в никуда.
 *
 * Имя выводим из текущего домена, а не пишем строкой: установок у продукта будет
 * больше одной, и «anthill.team» в коде фронта — чужое имя в чужой копии.
 */
/**
 * Обратный путь: с консоли — в саму CRM.
 *
 * Сотруднику техотдела иногда нужна обычная система (своя доска, задача по багу из
 * обращения). Открывается она на основном домене отдельной вкладкой: смешивать два
 * разных рабочих места в одном окне — ровно то, от чего мы уходим.
 */
export function mainSiteHref(): string {
  const host = window.location.hostname;
  if (!isConsoleHost()) return '/';
  // с 26.10 CRM живёт на app.qevo.one, а корень домена — сайт компании
  return `${window.location.protocol}//app.${host.slice(CONSOLE_HOST.length)}/`;
}

export function consoleHref(): string {
  const host = window.location.hostname;
  const local = host === 'localhost' || host === '127.0.0.1' || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  if (isConsoleHost() || local) return '/console';
  // console.qevo.one, а не console.app.qevo.one: консоль — поддомен корня
  return `${window.location.protocol}//${CONSOLE_HOST}${host.replace(/^(www|app)\./, '')}/console`;
}

const NAV_EVENT = 'teamcrm:navigate';
const enc = encodeURIComponent;

/** Чат QEVO Bot: внутренний ключ 'anthill', в адресной строке — 'qevobot'. */
const botChat = (seg: string) => (seg === 'qevobot' ? 'anthill' : seg);
const botPath = (chatId: string) => (chatId === 'anthill' ? 'qevobot' : chatId);

export function parsePath(pathname: string): Route {
  const seg = pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  // встреча живёт в «Чатах → Встречи»; свой короткий адрес — для ссылок на секунду записи
  if (seg[0] === 'onboarding' && seg[1] === 'ai-call') return { section: 'focus', view: 'ai-call' };
  if (seg[0] === 'meetings' && seg[1] && seg[2] === 'postcall') return { section: 'chat', view: 'postcall', meetingId: seg[1] };
  if (seg[0] === 'postcall' && seg[1] === 'room' && seg[2]) return { section: 'chat', view: 'postcall', roomId: seg[2] };
  // #5429 п. 13: «Пульс команды» по адресу /pulse — тот же раздел, что /radar
  // короткая ссылка на задачу без проекта: «Похожая открытая задача → Открыть»; проект находит App
  if (seg[0] === 'task' && /^\d+$/.test(seg[1] ?? '')) return { section: 'projects', taskId: seg[1] };
  if (seg[0] === 'pulse') return { section: 'radar' as Section };
  if (seg[0] === 'meetings') return seg[1] ? { section: 'chat', view: 'meetings', meetingId: seg[1] } : { section: 'chat', view: 'meetings' };
  const section = SECTIONS.includes(seg[0] as Section) ? (seg[0] as Section) : null;
  // #5428 п. 11: неизвестный адрес — «Раздел не найден», а не молча «Фокус дня».
  // Адреса, которые разбирают другие места приложения (вход, звонок, секретарь…), — не «чужие».
  if (!section) return seg[0] && !OTHER_PATHS.has(seg[0].toLowerCase()) ? { section: 'focus', view: 'notfound' } : { section: 'focus' };

  switch (section) {
    case 'search':
      return seg[1] ? { section, view: seg[1] } : { section };
    case 'focus':
      if (seg[1] === 'inbox') return { section, view: 'inbox' };
      // календарь стал отдельным разделом; старый адрес продолжает работать —
      // он уже разослан ссылками в письмах-приглашениях и лежит в закладках
      if (seg[1] === 'calendar') return { section: 'calendar' };
      return { section };
    // Реестр задач: срез живёт в адресе, чтобы ссылкой делились вкладкой
    // («вот всё, что я поставил»), а не чьим-то временным набором фильтров.
    case 'tasks':
      // Результат пакетного создания живёт по адресу: переживает перезагрузку и ссылку.
      if (seg[1] === 'batch' && seg[2]) return { section, view: 'batch', batchId: seg[2] };
      // Предпросмотр созданных из быстрой команды по одной — у них нет общего пакета.
      if (seg[1] === 'created' && seg[2]) return { section, view: 'created', taskIds: seg[2] };
      return seg[1] ? { section, view: seg[1] } : { section };
    case 'projects': {
      if (!seg[1]) return { section };
      // #5079/#5078: «Задачи, проекты и спринты → Спринты» и «Scrum» (полный режим)
      if (seg[1] === 'sprints' || seg[1] === 'scrum') return { section, view: seg[1] };
      // `/check` — отчёт «было/стало» задачи (#4657): ссылка из уведомления и «Поделиться»
      return seg[2] === 'task' && seg[3]
        ? { section, projectId: seg[1], taskId: seg[3], ...(seg[4] === 'check' ? { view: 'check' } : {}) }
        : { section, projectId: seg[1] };
    }
    case 'news':
      return seg[1] ? { section, postId: seg[1] } : { section };
    case 'chat':
      if (seg[1] === 'meetings') return { section, view: 'meetings' };
      // Лента переехала из чатов в свой раздел «Новости»: она не переписка, а издание.
      // Старый адрес разослан в письмах и лежит в закладках — ведём его на новый.
      if (seg[1] === 'feed') return { section: 'news' };
      // QEVO Bot: адрес /chat/qevobot (прежний /chat/anthill из писем и закладок тоже ведёт к нему)
      if (seg[1] && seg[2] === 'thread' && seg[3]) return { section, chatId: botChat(seg[1]), threadId: seg[3] };
      return seg[1] ? { section, chatId: botChat(seg[1]) } : { section };
    case 'settings':
    case 'console':
      return seg[1] ? { section, tab: seg[1] } : { section };
    case 'stickers':
      return /^\d+(,\d+)*$/.test(seg[1] ?? '') ? { section, stickerIds: seg[1] } : { section };
    case 'meet':
      return seg[1] ? { section, meetId: seg[1] } : { section: 'calendar' };
    case 'clients':
      return seg[1] ? { section, clientId: seg[1] } : { section };
    // #4807: вкладка «Входящих»; «Профиль → Уведомления» прямой ссылкой — /profile/notify
    case 'vault':
      return seg[1] ? { section, tab: seg[1], ...(seg[2] ? { view: seg[2] } : {}) } : { section };
    case 'inbox':
    case 'profile':
      return seg[1] ? { section, tab: seg[1] } : { section };
    default:
      return { section };
  }
}

export function buildPath(r: Route): string {
  switch (r.section) {
    case 'search':
      return r.view ? `/search/${enc(r.view)}` : '/search';
    case 'stickers':
      return r.stickerIds ? `/stickers/${r.stickerIds}` : '/stickers';
    case 'vault':
      return r.tab ? `/vault/${enc(r.tab)}${r.view ? `/${enc(r.view)}` : ''}` : '/vault';
    case 'inbox':
      return r.tab && r.tab !== 'important' ? `/inbox/${enc(r.tab)}` : '/inbox';
    case 'focus':
      if (r.view === 'inbox') return '/focus/inbox';
      if (r.view === 'ai-call') return '/onboarding/ai-call';
      return '/focus';
    case 'tasks':
      if (r.view === 'batch' && r.batchId) return `/tasks/batch/${enc(r.batchId)}`;
      if (r.view === 'created' && r.taskIds) return `/tasks/created/${r.taskIds}`;
      return r.view ? `/tasks/${enc(r.view)}` : '/tasks';
    case 'projects':
      if (!r.projectId && r.taskId) return `/task/${enc(r.taskId)}`;
      if (!r.projectId) return r.view === 'sprints' || r.view === 'scrum' ? `/projects/${r.view}` : '/projects';
      return r.taskId
        ? `/projects/${enc(r.projectId)}/task/${enc(r.taskId)}${r.view === 'check' ? '/check' : ''}`
        : `/projects/${enc(r.projectId)}`;
    case 'chat':
      if (r.view === 'meetings') return r.meetingId ? `/meetings/${enc(r.meetingId)}` : '/chat/meetings';
      if (r.view === 'postcall') {
        if (r.meetingId) return `/meetings/${enc(r.meetingId)}/postcall`;
        if (r.roomId) return `/postcall/room/${enc(r.roomId)}`;
        return '/chat/meetings';
      }
      if (r.view === 'feed') return '/news';
      if (r.chatId && r.threadId) return `/chat/${enc(botPath(r.chatId))}/thread/${enc(r.threadId)}`;
      return r.chatId ? `/chat/${enc(botPath(r.chatId))}` : '/chat';
    case 'settings':
      return r.tab ? `/settings/${enc(r.tab)}` : '/settings';
    case 'console':
      return r.tab ? `/console/${enc(r.tab)}` : '/console';
    case 'meet':
      return r.meetId ? `/meet/${enc(r.meetId)}` : '/calendar';
    case 'clients':
      return r.clientId ? `/clients/${enc(r.clientId)}` : '/clients';
    case 'news':
      return r.postId ? `/news/${enc(r.postId)}` : '/news';
    case 'profile':
      return r.tab ? `/profile/${enc(r.tab)}` : '/profile';
    default:
      return `/${r.section}`;
  }
}

/**
 * Переход. `replace` — когда адрес лишь догоняет состояние экрана (выбрали проект
 * внутри доски): в историю такие шаги класть нельзя, иначе «назад» будет ходить
 * по собственным следам вместо возврата в предыдущий раздел.
 */
export function navigate(to: Route | string, opts: { replace?: boolean } = {}) {
  const path = typeof to === 'string' ? to : buildPath(to);
  // свой запрос в адресе (`/meetings/7?t=735`) — его и ставим; иначе сохраняем текущий
  // секунда записи и номер сообщения относятся к своей странице — дальше их не несём
  const carry = new URLSearchParams(window.location.search);
  carry.delete('t'); carry.delete('m');
  const qs = carry.toString();
  const full = path.includes('?') ? path : path + (qs ? `?${qs}` : '');
  if (full === window.location.pathname + window.location.search && !opts.replace) return;
  window.history[opts.replace ? 'replaceState' : 'pushState']({}, '', full);
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parsePath(window.location.pathname));
  useEffect(() => {
    // Адрес тот же — маршрут прежний (шаг «Назад» с записи открытой картинки, #4667):
    // новый объект с теми же полями перерисовал бы весь экран без причины.
    const here = () => window.location.pathname + window.location.search;
    let last = here();
    const sync = () => {
      if (here() === last) return;
      last = here();
      setRoute(parsePath(window.location.pathname));
    };
    window.addEventListener('popstate', sync);
    window.addEventListener(NAV_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(NAV_EVENT, sync);
    };
  }, []);
  return route;
}

const LEGACY_KEY = 'teamcrm.route';
/** Старые значения раздела → новые адреса. Живёт до тех пор, пока у людей не обновится вкладка. */
const LEGACY_PATHS: Record<string, string> = {
  board: '/projects',
  mytasks: '/focus',
  chats: '/chat',
  meetings: '/chat/meetings',
  profile: '/profile',
};

/**
 * Разовая настройка адреса при старте. Вызывается до первой отрисовки.
 *
 * Ссылки-приглашения приходят как `/?invite=…`, поэтому query сохраняем —
 * иначе человек потеряет токен на первом же шаге.
 */
export function initRouter() {
  const saved = localStorage.getItem(LEGACY_KEY);
  if (saved) localStorage.removeItem(LEGACY_KEY);
  if (window.location.pathname !== '/') return;
  const path = (saved && LEGACY_PATHS[saved]) || (isConsoleHost() ? '/console' : DEFAULT_PATH);
  window.history.replaceState({}, '', path + window.location.search);
}
