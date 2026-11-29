/**
 * Яндекс Метрика в приложении (#5039, ТЗ сайта п. 22).
 *
 * Счётчик 113818325 — тот же, что на qevo.one. Включается ТОЛЬКО при согласии на
 * аналитику: cookie qevo_consent=all на домене .qevo.one (её ставит баннер сайта или наш
 * баннер на экране входа). При qevo_consent=necessary счётчик не загружается вовсе.
 *
 * Цели — ровно registration_complete, team_created, invite_sent, first_task, без имён,
 * почты и телефонов в параметрах. Цели воронки шлём только для пространства, которое
 * зарегистрировали в этом браузере (`fresh`): иначе старые компании «создавали бы первую
 * задачу» каждый раз в новом браузере.
 */
export const METRIKA_ID = 113818325;
const CONSENT = 'qevo_consent';
const FRESH = 'qevo.metrika.fresh';
const SENT = 'qevo.metrika.sent';

type Ym = ((id: number, method: string, ...args: unknown[]) => void) & { a?: unknown[]; l?: number };
declare global { interface Window { ym?: Ym } }

export type Consent = 'all' | 'necessary' | null;
export type Goal = 'registration_complete' | 'team_created' | 'invite_sent' | 'first_task';

export function consent(): Consent {
  const m = typeof document !== 'undefined' ? document.cookie.match(/(?:^|;\s*)qevo_consent=([^;]+)/) : null;
  const v = m ? decodeURIComponent(m[1]) : '';
  return v === 'all' ? 'all' : v === 'necessary' ? 'necessary' : null;
}

/** Выбор в баннере: та же cookie, что у сайта, — на весь .qevo.one, на год. */
export function setConsent(v: 'all' | 'necessary'): void {
  const host = location.hostname;
  const domain = /(^|\.)qevo\.one$/.test(host) ? '; Domain=.qevo.one' : '';
  document.cookie = `${CONSENT}=${v}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}${domain}`;
  if (v === 'all') ensureMetrika();
}

/** Только на боевом домене: локальная разработка и APK статистику не портят. */
const allowedHost = () => typeof location !== 'undefined' && /(^|\.)qevo\.one$/.test(location.hostname) && location.protocol === 'https:';

let loaded = false;
/** Загрузить счётчик (с согласия). Параметры init — как на сайте. */
export function ensureMetrika(): boolean {
  if (loaded) return true;
  if (consent() !== 'all' || !allowedHost()) return false;
  loaded = true;
  const w = window;
  w.ym = w.ym || (function (...args: unknown[]) { (w.ym!.a = w.ym!.a || []).push(args); } as Ym);
  w.ym.l = Date.now();
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://mc.yandex.ru/metrika/tag.js?id=${METRIKA_ID}`;
  document.head.appendChild(s);
  w.ym(METRIKA_ID, 'init', { ssr: true, webvisor: true, clickmap: true, accurateTrackBounce: true, trackLinks: true });
  return true;
}

/** ClientID для офлайн-конверсий (этап 2): только после согласия; нет за 1,5 с — без него. */
export function clientId(): Promise<string | undefined> {
  if (!ensureMetrika() || !window.ym) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const t = window.setTimeout(() => resolve(undefined), 1500);
    try {
      window.ym!(METRIKA_ID, 'getClientID', (id: unknown) => { window.clearTimeout(t); resolve(/^\d{5,30}$/.test(String(id)) ? String(id) : undefined); });
    } catch { window.clearTimeout(t); resolve(undefined); }
  });
}

export function goal(name: Goal): void {
  if (!ensureMetrika() || !window.ym) return;
  try { window.ym(METRIKA_ID, 'reachGoal', name); } catch { /* статистика не важнее работы */ }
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
    if (consent() !== 'all') return; // без согласия не шлём и не помечаем — вдруг согласятся позже
    goal(name);
    sent[key] = true;
    localStorage.setItem(SENT, JSON.stringify(sent));
  } catch { /* ничего */ }
}
