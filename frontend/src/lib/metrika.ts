/**
 * Яндекс Метрика в приложении (#5039, ТЗ сайта п. 22).
 *
 * Счётчик 113818325 — тот же, что на qevo.one. #5409 (25.12, решение владельца): запускается
 * сразу, как и на сайте, а на входе — уведомление. Не загружается только при
 * qevo_consent=necessary: человек сам отключил аналитику в «Изменить настройки cookie» на сайте.
 *
 * #5175: счётчик общий с сайтом и с той же cookie _ym_uid на .qevo.one (cookieDomain не
 * задаём, referer не подменяем), поднимается при загрузке приложения — визит с сайта
 * продолжается здесь, а не начинается заново. Просмотр уходит при каждой смене адреса.
 * Внутри приложения — чужая переписка и задачи, поэтому запись экрана, карта кликов и
 * внешние ссылки выключены, а в адресе нет ни токенов, ни поисковых запросов, ни заголовка
 * страницы (в нём бывает название задачи).
 *
 * Цели — registration_complete, team_created, team_3plus, invite_sent, first_task, без имён,
 * почты и телефонов в параметрах. Цели воронки шлём только для пространства, которое
 * зарегистрировали в этом браузере (`fresh`): иначе старые компании «создавали бы первую
 * задачу» каждый раз в новом браузере.
 */
export const METRIKA_ID = 113818325;
const CONSENT = 'qevo_consent';
const CONSENT_V = 'qevo_consent_v';
/** «Понятно» нажато здесь или на сайте — cookie общая, второй раз уведомление не показываем. */
const NOTICE = 'qevo_cookie_notice';
/** Пиксель VK Рекламы (#5080) и его событие. */
const VK_PIXEL = '3826972';
const FRESH = 'qevo.metrika.fresh';
const SENT = 'qevo.metrika.sent';
/** #5247: регистрация была, а счётчик не поднялся (адрес с токеном) — цель уйдёт при следующей загрузке. */
const REG_PENDING = 'qevo.metrika.reg';

type Ym = ((id: number, method: string, ...args: unknown[]) => void) & { a?: unknown[]; l?: number };
declare global { interface Window { ym?: Ym; _tmr?: Record<string, unknown>[] } }

export type Consent = 'all' | 'necessary' | null;
export type Goal = 'registration_complete' | 'team_created' | 'team_3plus' | 'invite_sent' | 'first_task';

export function consent(): Consent {
  const m = typeof document !== 'undefined' ? document.cookie.match(/(?:^|;\s*)qevo_consent=([^;]+)/) : null;
  const v = m ? decodeURIComponent(m[1]) : '';
  return v === 'all' ? 'all' : v === 'necessary' ? 'necessary' : null;
}

/** Та же cookie, что у сайта, — на весь .qevo.one, на год. */
function writeCookie(name: string, value: string): void {
  const domain = /(^|\.)qevo\.one$/.test(location.hostname) ? '; Domain=.qevo.one' : '';
  document.cookie = `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}${domain}`;
}

/** Показывать ли уведомление о cookie: там, где счётчик работает, и пока не нажали «Понятно». */
export const noticeNeeded = (): boolean => allowedHost() && consent() !== 'necessary' && !/(?:^|;\s*)qevo_cookie_notice=seen/.test(document.cookie);
export const noticeSeen = (): void => writeCookie(NOTICE, 'seen');

/** Только боевое приложение: dev, консоли, локальная разработка и APK статистику не портят. */
const allowedHost = () => typeof location !== 'undefined' && location.hostname === 'app.qevo.one' && location.protocol === 'https:';

/** Разделы, где в самом адресе лежит ключ доступа или текст человека. */
const PRIVATE = /^\/(meet|cc|r|book|tg|search)(\/|$)/;
/** Одноразовые ссылки: пока токен в адресе, счётчика на странице нет вовсе. */
const secretAddress = () => {
  const q = new URLSearchParams(location.search);
  return PRIVATE.test(location.pathname) || ['join', 'reset', 'verify', 'tglogin', 'token'].some((k) => q.has(k)) || (q.get('invite') ?? '').length > 16;
};

/** Адрес для Метрики: раздел и номера; из параметров — только метки рекламы и только при входе. */
export function metrikaUrl(href: string, withMarks = false): string {
  const u = new URL(href);
  const secret = PRIVATE.exec(u.pathname);
  const path = secret ? `/${secret[1]}`
    : `/${u.pathname.split('/').filter(Boolean).map((s) => (/^(\d{1,12}|[a-z][a-z-]{0,23})$/.test(s) ? s : 'x')).join('/')}`;
  const marks = new URLSearchParams();
  if (withMarks) u.searchParams.forEach((v, k) => { if (/^(utm_[a-z_]{1,20}|yclid|qv_go)$/.test(k)) marks.set(k, v); });
  const qs = marks.toString();
  return `${u.origin}${path}${qs ? `?${qs}` : ''}`;
}

let loaded = false;
/** Последний отправленный адрес — он же referer следующего просмотра. */
let shown = '';
/** Загрузить счётчик (если аналитику не отключили) и отправить первый просмотр. */
export function ensureMetrika(): boolean {
  const said = consent();
  if (said === 'necessary') return false;
  if (loaded) return true;
  if (!allowedHost() || secretAddress()) return false;
  if (!said) { writeCookie(CONSENT, 'all'); writeCookie(CONSENT_V, '2'); }
  loaded = true;
  const w = window;
  w.ym = w.ym || (function (...args: unknown[]) { (w.ym!.a = w.ym!.a || []).push(args); } as Ym);
  w.ym.l = Date.now();
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://mc.yandex.ru/metrika/tag.js?id=${METRIKA_ID}`;
  document.head.appendChild(s);
  w.ym(METRIKA_ID, 'init', { ssr: true, defer: true, webvisor: false, clickmap: false, trackLinks: false, accurateTrackBounce: true });
  w.ym(METRIKA_ID, 'hit', metrikaUrl(location.href, true), { referer: document.referrer, title: 'QEVO' });
  shown = metrikaUrl(location.href);
  return true;
}

/** При загрузке приложения, до первой смены адреса; дальше — просмотр на каждую смену. */
export function startMetrika(): void {
  if (ensureMetrika()) flushRegistration();
  const onMove = () => {
    if (!loaded) { ensureMetrika(); return; } // первый просмотр отправит сама загрузка
    const url = metrikaUrl(location.href);
    if (url === shown) return;
    try { window.ym?.(METRIKA_ID, 'hit', url, { referer: shown, title: 'QEVO' }); } catch { /* статистика не важнее работы */ }
    shown = url;
  };
  window.addEventListener('teamcrm:navigate', onMove);
  window.addEventListener('popstate', onMove);
}

let vkLoaded = false;
/**
 * Пиксель VK Рекламы: сразу на экранах входа и регистрации. Внутри пространства не грузим —
 * чужому скрипту там видны адреса и заголовки с названиями задач.
 */
export function startVk(): boolean {
  if (consent() === 'necessary' || !allowedHost() || secretAddress()) return false;
  if (vkLoaded) return true;
  vkLoaded = true;
  const q = (window._tmr = window._tmr || []);
  q.push({ id: VK_PIXEL, type: 'pageView', start: Date.now(), url: metrikaUrl(location.href, true) });
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://top-fwz1.mail.ru/js/code.js';
  document.head.appendChild(s);
  return true;
}

/** Регистрация для VK Рекламы. */
export function vkRegistration(): void {
  if (startVk()) window._tmr!.push({ id: VK_PIXEL, type: 'reachGoal', goal: 'registration_complete' });
}

/** ClientID для офлайн-конверсий (этап 2); нет за 1,5 с или аналитику отключили — без него. */
export function clientId(): Promise<string | undefined> {
  if (!ensureMetrika() || !window.ym) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const t = window.setTimeout(() => resolve(undefined), 1500);
    try {
      window.ym!(METRIKA_ID, 'getClientID', (id: unknown) => { window.clearTimeout(t); resolve(/^\d{5,30}$/.test(String(id)) ? String(id) : undefined); });
    } catch { window.clearTimeout(t); resolve(undefined); }
  });
}

/** Отправлена ли цель: счётчик мог не подняться (аналитику отключили, адрес с токеном) — тогда false. */
export function goal(name: Goal): boolean {
  if (!ensureMetrika() || !window.ym) return false;
  try { window.ym(METRIKA_ID, 'reachGoal', name); return true; } catch { return false; /* статистика не важнее работы */ }
}

/** Короткий отпечаток почты: в хранилище браузера саму почту для отметки «цель ушла» не кладём. */
function mailKey(email: string): string {
  let h = 5381;
  for (const ch of email.trim().toLowerCase()) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `reg:${h.toString(36)}`;
}

/**
 * #5247: цель 697413502 «Приложение: регистрация завершена» (registration_complete) — один раз
 * на аккаунт. Счётчик не поднялся — запоминаем и отправляем при следующей загрузке; до этого
 * Директ узнает о регистрации из офлайн-конверсий по yclid.
 */
export function registrationGoal(email: string): void {
  try {
    const key = mailKey(email);
    const sent = JSON.parse(localStorage.getItem(SENT) ?? '{}') as Record<string, true>;
    if (sent[key]) return;
    if (!goal('registration_complete')) { localStorage.setItem(REG_PENDING, key); return; }
    sent[key] = true;
    localStorage.setItem(SENT, JSON.stringify(sent));
    localStorage.removeItem(REG_PENDING);
  } catch { /* статистика не важнее работы */ }
}

function flushRegistration(): void {
  try {
    const key = localStorage.getItem(REG_PENDING);
    if (!key) return;
    const sent = JSON.parse(localStorage.getItem(SENT) ?? '{}') as Record<string, true>;
    if (!sent[key] && !goal('registration_complete')) return;
    sent[key] = true;
    localStorage.setItem(SENT, JSON.stringify(sent));
    localStorage.removeItem(REG_PENDING);
  } catch { /* ничего */ }
}

/**
 * Аккаунт зарегистрировали здесь. Пространство узнаем после первого входа (почту ещё
 * подтверждают) — тогда `claimFresh` привяжет воронку к нему.
 */
export function markFreshEmail(email: string): void {
  try { localStorage.setItem(FRESH, `email:${email.trim().toLowerCase()}`); } catch { /* без хранилища — без воронки */ }
}
export function claimFresh(email: string | null | undefined, tenantId: string | number | null | undefined): void {
  try {
    if (!email || tenantId == null) return;
    if (localStorage.getItem(FRESH) === `email:${email.trim().toLowerCase()}`) localStorage.setItem(FRESH, String(tenantId));
  } catch { /* ничего */ }
}

/**
 * Окно «Давайте познакомимся» видит только создатель нового пространства — воронка его, даже
 * если письмо открыли в другом браузере, где регистрации не было (#5175: так терялась team_created).
 */
export function claimSpace(tenantId: string | number | null | undefined): void {
  try { if (tenantId != null) localStorage.setItem(FRESH, String(tenantId)); } catch { /* без хранилища — без воронки */ }
}

let active: string | null = null;
/** Текущее пространство (ставит авторизация) — для целей, которые шлёт слой API. */
export function setActiveTenant(id: string | number | null | undefined): void { active = id == null ? null : String(id); }
/** Цель воронки в текущем пространстве — для вызовов из API (приглашение, задача). */
export function funnelGoalActive(name: Exclude<Goal, 'registration_complete'>): void { funnelGoal(name, active); }

/** Цель воронки — один раз и только для пространства, зарегистрированного в этом браузере. */
export function funnelGoal(name: Exclude<Goal, 'registration_complete'>, tenantId: string | number | null | undefined): void {
  try {
    if (tenantId == null || localStorage.getItem(FRESH) !== String(tenantId)) return;
    const sent = JSON.parse(localStorage.getItem(SENT) ?? '{}') as Record<string, true>;
    const key = `${tenantId}:${name}`;
    if (sent[key]) return;
    // #5175 (11.12): счётчик не поднялся — цель не помечаем отправленной, иначе она терялась насовсем
    if (!goal(name)) return;
    sent[key] = true;
    localStorage.setItem(SENT, JSON.stringify(sent));
  } catch { /* ничего */ }
}
