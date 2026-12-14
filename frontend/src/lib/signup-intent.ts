/**
 * С чем пришли с сайта (#4779, п. 1): кнопки сайта ведут на app.qevo.one/register
 * или /login, с UTM-метками и текстом задачи из демо (`?task=…`). Читаем адрес один
 * раз при загрузке — после входа он сменится на /focus — и держим до конца
 * регистрации: метки уходят с ней на сервер, задача создаётся после знакомства.
 */
const KEY = 'qevo.signup';
type Intent = { utm?: Record<string, string>; task?: string; ref?: string; code?: string; invite?: string; at: number };

/**
 * #5175: `?invite=` — два разных значения. Короткое — код знакомой команды (qevo.one/?invite=KGZZHFB),
 * длинное — одноразовый токен приглашения в пространство.
 */
export const isTeamCode = (v: string | null | undefined): v is string => /^[A-Za-z0-9]{5,16}$/.test(v ?? '');

function read(): Intent | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Intent | null;
    // #5247: 30 дней — человек мог уйти с рекламы и вернуться к регистрации не сразу
    return v && Date.now() - v.at < 30 * 86_400_000 ? v : null;
  } catch { return null; }
}

/** Какой экран открыть: кнопка «Регистрация» — регистрацию, «Войти» — вход. */
export const signupMode: 'register' | 'login' | null = (() => {
  if (typeof window === 'undefined') return null;
  const path = window.location.pathname.replace(/\/+$/, '');
  const q = new URLSearchParams(window.location.search);
  if (path === '/register' || path === '/signup' || q.get('signup') === '1' || (path === '' && isTeamCode(q.get('invite')))) return 'register';
  if (path === '/login' || path === '/signin') return 'login';
  return null;
})();

(() => {
  if (typeof window === 'undefined') return;
  const q = new URLSearchParams(window.location.search);
  // последнее касание — как есть, первое сайт передаёт с приставкой ft_ (#5175)
  const utm: Record<string, string> = {};
  q.forEach((v, k) => { if (/^(ft_)?(utm_[a-z_]{1,20}|yclid|qv_go)$/.test(k) && v.trim()) utm[k] = v.trim().slice(0, 200); });
  const task = (q.get('task') ?? q.get('demo_task') ?? '').trim().slice(0, 500);
  /*
    #4804: домен, откуда пришли. Сайт передаёт его в ?qevo_ref= (сам он видит
    исходный переход с Дзена или VK); без него — чужой referrer этой страницы.
    Только домен, путь чужой страницы не храним.
  */
  let ref = (q.get('qevo_ref') ?? '').trim().toLowerCase().slice(0, 253);
  if (!ref) {
    try {
      const h = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : '';
      if (h && !/(^|\.)qevo\.one$/.test(h)) ref = h;
    } catch { /* без источника */ }
  }
  // ?ref= — код партнёра (и код команды в старых ссылках), ?invite= — код знакомой команды
  const rawCode = (q.get('ref') ?? '').trim();
  const code = /^[A-Za-z0-9_-]{3,40}$/.test(rawCode) ? rawCode : '';
  const rawInvite = q.get('invite');
  const invite = isTeamCode(rawInvite) ? rawInvite : '';
  if (!Object.keys(utm).length && !task && !ref && !code && !invite) return;
  const prev = read();
  const next: Intent = { utm: Object.keys(utm).length ? utm : prev?.utm, task: task || prev?.task, ref: ref || prev?.ref, code: code || prev?.code, invite: invite || prev?.invite, at: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* без хранилища — без меток */ }
})();

export function signupUtm(): Record<string, string> | undefined { return read()?.utm; }
export function signupReferrer(): string | undefined { return read()?.ref; }
export function signupReferralCode(): string | undefined { return read()?.code; }
/** Кто позвал: ?invite= адреса → cookie сайта qevo_invite → старая ссылка ?ref=<код команды>. */
export function signupInviteCode(): string | undefined {
  const cookie = document.cookie.match(/(?:^|;\s*)qevo_invite=([A-Za-z0-9]{5,16})(?:;|$)/)?.[1];
  return read()?.invite ?? cookie ?? read()?.code;
}
export function signupTask(): string | null { return read()?.task ?? null; }
export function clearSignupTask(): void {
  const v = read();
  if (!v) return;
  try { localStorage.setItem(KEY, JSON.stringify({ ...v, task: undefined })); } catch { /* ничего */ }
}
/** Адрес входа/регистрации после входа больше не нужен — ведём в «Фокус дня». */
export function isAuthPath(): boolean {
  return /^\/(register|signup|login|signin)\/?$/.test(window.location.pathname);
}
