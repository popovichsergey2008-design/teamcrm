import { forgetMe, keepMe, readMe } from '../lib/saved-me';
import { claimFresh, setActiveTenant, funnelGoal } from '../lib/metrika';
import { createContext, Fragment, useContext, useEffect, useState, ReactNode } from 'react';
import { api, ApiError, SIGNED_OUT_EVENT, tokens } from '../lib/api';
import { disconnectSocket, reconnectSocket } from '../lib/socket';
import { forgetRegisteredDevice, registeredDeviceId } from '../hooks/useDeviceRegistration';
import { setAppTimeZone } from '../lib/app-tz';
import { isMfaChallenge, isVerifyRequired, type AuthResult, type LoginResponse, type OrgRef, type User } from '../types';

interface AuthState {
  user: User | null;
  organizations: OrgRef[];
  loading: boolean;
  login: (email: string, password: string) => Promise<string | null>;
  register: (b: { tenantName?: string; email: string; password: string; fullName?: string; acceptPrivacy: boolean; website?: string; utm?: Record<string, string>; referrerHost?: string; referralCode?: string; partnerCode?: string; metrikaClientId?: string }) => Promise<string | null>;
  /** Перечитать себя с сервера — после знакомства (#4779) имя и настройки новые. */
  reloadUser: () => Promise<void>;
  /** Принять ответ входа: так заходят через Google и Telegram — пароля там нет. */
  applySession: (r: LoginResponse) => void;
  /** Пароль принят, ждём код второго фактора — экран входа показывает поле для кода. */
  mfaPending: boolean;
  completeMfa: (code: string) => Promise<void>;
  cancelMfa: () => void;
  logout: () => Promise<void>;
  switchOrg: (tenantId: string) => Promise<void>;
  createOrg: (name: string) => Promise<void>;
  /** Переименовать текущее пространство (только создатель): панель обновится сразу. */
  renameOrg: (name: string) => Promise<void>;
  /** Логотип пространства поменялся (#4875) — шапка слева берёт его сразу, без перезахода. */
  setOrgLogo: (logoFileId: string | null) => void;
}

const Ctx = createContext<AuthState | null>(null);

/** #4619: почему не сработала ссылка входа из Telegram-бота — экран входа покажет. */
export let authNotice = '';

/** Список пространств с прошлого входа (#5428 п. 6). */
const ORGS_KEY = 'teamcrm.orgs';
/**
 * Профиль с прошлого открытия (#5435): приложение рисуется сразу, а сервер в это время отвечает,
 * кто вошёл, — раньше каждый экран ждал этот ответ. Права всё равно проверяет сервер у каждого
 * запроса; профиль берём, только если он от того же человека и пространства, что и ключ входа.
 */
function savedMe(): User | null {
  try {
    const t = tokens.access;
    if (!t || new URLSearchParams(location.search).get('tglogin')) return null;
    const p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string; tenantId?: string; role?: string; mfa?: string };
    const me = readMe<User>();
    return me && !p.mfa && String(me.id) === String(p.sub) && String(me.tenantId) === String(p.tenantId) && me.role === p.role ? me : null;
  } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(savedMe);
  useEffect(() => {
    if (user) keepMe(user);
  }, [user]);
  // #5039: цели Метрики привязываем к пространству, зарегистрированному в этом браузере
  const uTenant = user?.tenantId ?? null; const uEmail = user?.email ?? null;
  useEffect(() => { setActiveTenant(uTenant); claimFresh(uEmail, uTenant); }, [uTenant, uEmail]);
  /*
    #5175 (15.12): team_created — не только при сохранении «Давайте познакомимся». При каждой
    загрузке: владелец, пространство уже названо (окно сохранено), воронка этого браузера
    (qevo.metrika.fresh) и отметки «отправлено» нет — шлём; отметку funnelGoal ставит только
    после успешной отправки.
  */
  const uOwner = user?.role === 'owner'; const uNamed = !!user && user.uiPrefs?.setupNames !== true;
  useEffect(() => { if (uOwner && uNamed && uTenant != null) funnelGoal('team_created', uTenant); }, [uOwner, uNamed, uTenant]);
  // #5419: время во всём приложении — по поясу профиля; сменили пояс — всё перерисовывается сразу (key ниже)
  const uTz = user?.timezone ?? null;
  const [tzKey, setTzKey] = useState<string | null>(() => { if (uTz) setAppTimeZone(uTz); return uTz; });
  useEffect(() => { setAppTimeZone(uTz); setTzKey(uTz); }, [uTz]);
  /*
    #5428 п. 6: список пространств — сразу из прошлого входа, пока сервер не ответил. Раньше
    до ответа в шапке меню стояла заглушка «Моя организация» — выглядело как чужое пространство.
  */
  const [organizations, setOrganizations] = useState<OrgRef[]>(() => {
    try { return tokens.access ? JSON.parse(localStorage.getItem(ORGS_KEY) || '[]') as OrgRef[] : []; } catch { return []; }
  });
  useEffect(() => {
    try {
      if (organizations.length) localStorage.setItem(ORGS_KEY, JSON.stringify(organizations.map((x) => ({ tenantId: x.tenantId, name: x.name, role: x.role, logoFileId: x.logoFileId ?? null }))));
    } catch { /* приватный режим */ }
  }, [organizations]);
  const [loading, setLoading] = useState(!user);
  /** Токен второго шага: живёт только в памяти, пять минут — на ввод шести цифр. */
  const [mfaToken, setMfaToken] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      // вход из Telegram-бота: код одноразовый — сразу убираем его из адреса и истории
      const tg = new URLSearchParams(location.search).get('tglogin');
      if (tg) {
        history.replaceState(history.state, '', location.pathname);
        try {
          const r = await api.telegramCode(tg);
          if (isMfaChallenge(r)) setMfaToken(r.mfaToken);
          else if (!isVerifyRequired(r)) tokens.set(r.accessToken, r.refreshToken);
        } catch (e) { authNotice = (e as Error).message; }
      }
      if (tokens.access) {
        try {
          const saved = savedMe();
          const orgs = saved ? api.organizations().catch(() => null) : null;
          const me = await api.me();
          if (active) {
            // то же самое — не перерисовываем приложение заново
            setUser((was) => (was && JSON.stringify(was) === JSON.stringify(me) ? was : me));
            void (orgs ?? api.organizations().catch(() => null)).then((o) => { if (active && o) setOrganizations(o); });
          }
        } catch (e) {
          // нет сети — остаёмся в приложении с сохранённым профилем; отказ сервера — на экран входа
          const denied = e instanceof ApiError && ['UNAUTHORIZED', 'FORBIDDEN'].includes(e.code);
          if (denied || !savedMe()) {
            tokens.clear();
            if (active) { setUser(null); forgetMe(); }
          }
        }
      }
      if (active) setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  // #5687: номер браузера — раз в день на человека
  useEffect(() => {
    if (!user?.id) return;
    try {
      const mark = `${user.id}:${new Date().toISOString().slice(0, 10)}`;
      if (localStorage.getItem('qevo.bid.sent') === mark) return;
      let id = localStorage.getItem('qevo.bid');
      if (!id) localStorage.setItem('qevo.bid', (id = crypto.randomUUID()));
      void api.rememberBrowser(id).then(() => localStorage.setItem('qevo.bid.sent', mark)).catch(() => undefined);
    } catch { /* приватный режим */ }
  }, [user?.id]);

  /**
   * Сессия кончилась во время работы.
   *
   * Раньше в этот момент человек видел поверх интерфейса английскую «Invalid or expired
   * token» и оставался в приложении, где ничего не грузится. Возвращаем на экран входа:
   * это единственное, что он может сделать.
   */
  useEffect(() => {
    const onSignedOut = () => { setUser(null); setOrganizations([]); forgetMe(); };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  /*
    #4696: в ответе входа нет личных настроек (ui_prefs) — а в них записано, какое
    обучение пройдено. Без них вход в новой вкладке показывал обучение заново.
    Поэтому после входа сразу берём полный профиль, как при открытии страницы.
  */
  const take = async (r: AuthResult) => {
    setMfaToken(null);
    tokens.set(r.accessToken, r.refreshToken);
    reconnectSocket();
    const full = await api.me().catch(() => null);
    setUser(full ?? r.user);
    setOrganizations(r.organizations ?? []);
  };

  const applySession = (r: LoginResponse) => {
    if (isMfaChallenge(r)) setMfaToken(r.mfaToken);
    else if (!isVerifyRequired(r)) void take(r);
  };

  /** #4949: вернёт адрес, если почта ещё не подтверждена, — тогда сессии нет, экран просит открыть письмо. */
  const login = async (email: string, password: string): Promise<string | null> => {
    const r = await api.login({ email, password });
    if (isVerifyRequired(r)) return r.email;
    if (isMfaChallenge(r)) setMfaToken(r.mfaToken);
    else await take(r);
    return null;
  };

  const completeMfa = async (code: string) => {
    if (!mfaToken) throw new Error('Войдите заново');
    await take(await api.loginMfa(mfaToken, code));
  };

  const register = async (b: { tenantName?: string; email: string; password: string; fullName?: string; acceptPrivacy: boolean; website?: string; utm?: Record<string, string>; referrerHost?: string; referralCode?: string; partnerCode?: string; metrikaClientId?: string }) => {
    const r = await api.register(b);
    if (isVerifyRequired(r)) return r.email; // #4949: сначала ссылка из письма
    tokens.set(r.accessToken, r.refreshToken);
    reconnectSocket();
    // настройки (знакомство #4779, первый запуск) есть только в /me
    setUser((await api.me().catch(() => null)) ?? r.user);
    setOrganizations(r.organizations ?? []);
    return null;
  };

  const switchOrg = async (tenantId: string) => {
    const r = await api.switchOrg(tenantId);
    tokens.set(r.accessToken, r.refreshToken);
    disconnectSocket(); // переподключим сокет под новый токен/организацию
    // настройки (и пройденное обучение) у каждого членства свои — берём их сразу (#4696)
    setUser((await api.me().catch(() => null)) ?? r.user);
  };

  const createOrg = async (name: string) => {
    const r = await api.createOrg(name);
    tokens.set(r.accessToken, r.refreshToken);
    disconnectSocket();
    setUser(r.user);
    api.organizations().then(setOrganizations).catch(() => undefined);
  };

  const renameOrg = async (name: string) => {
    const r = await api.renameOrg(name);
    setOrganizations((list) => list.map((o) => (o.tenantId === r.tenantId ? { ...o, name: r.name } : o)));
  };

  const setOrgLogo = (logoFileId: string | null) => {
    setOrganizations((list) => list.map((o) => (o.tenantId === user?.tenantId ? { ...o, logoFileId } : o)));
  };

  const logout = async () => {
    // Телефон снимается с учёта до выхода: после выхода токена уже нет (ТЗ-9)
    const device = registeredDeviceId();
    if (device) { await api.unregisterDevice(device).catch(() => undefined); forgetRegisteredDevice(); }
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    tokens.clear();
    disconnectSocket();
    setUser(null);
    setOrganizations([]);
    try { localStorage.removeItem(ORGS_KEY); } catch { /* приватный режим */ }
    forgetMe();
  };

  return (
    <Ctx.Provider value={{
      user, organizations, loading, login, register, applySession,
      reloadUser: async () => { const me = await api.me().catch(() => null); if (me) setUser(me); }, logout, switchOrg, createOrg, renameOrg, setOrgLogo,
      mfaPending: !!mfaToken, completeMfa, cancelMfa: () => setMfaToken(null),
    }}>
      <Fragment key={tzKey ?? 'device'}>{children}</Fragment>
    </Ctx.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
