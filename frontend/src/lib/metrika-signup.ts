import { allowedHost, consent, ensureMetrika, FRESH, goal, METRIKA_ID, metrikaUrl, REG_PENDING, secretAddress, SENT, writeCookie } from './metrika';

/*
  Часть Метрики, нужная только на экранах входа и регистрации: уведомление о cookie, пиксель VK,
  ClientID и цель регистрации. Отдельно от metrika.ts, который грузится с первым экраном:
  там каждый килобайт на счету (порог bundle-budget).
*/
/** «Понятно» нажато здесь или на сайте — cookie общая, второй раз уведомление не показываем. */
const NOTICE = 'qevo_cookie_notice';
/** Пиксель VK Рекламы (#5080) и его событие. */
const VK_PIXEL = '3826972';

/** Показывать ли уведомление о cookie: там, где счётчик работает, и пока не нажали «Понятно». */
export const noticeNeeded = (): boolean => allowedHost() && consent() !== 'necessary' && !/(?:^|;\s*)qevo_cookie_notice=seen/.test(document.cookie);
export const noticeSeen = (): void => writeCookie(NOTICE, 'seen');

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

/**
 * Аккаунт зарегистрировали здесь. Пространство узнаем после первого входа (почту ещё
 * подтверждают) — тогда `claimFresh` привяжет воронку к нему.
 */
export function markFreshEmail(email: string): void {
  try { localStorage.setItem(FRESH, `email:${email.trim().toLowerCase()}`); } catch { /* без хранилища — без воронки */ }
}
