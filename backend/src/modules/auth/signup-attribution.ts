/**
 * Источник регистрации (#4804): метки кампании и домен, откуда пришли.
 *
 * В отчёт по площадкам идут только агрегаты, поэтому здесь нет ничего личного —
 * значения кампании, приведённые к нижнему регистру (как в разборе логов сайта:
 * «Dzen» и «dzen» — одна площадка). Без меток — «direct», как просит ТЗ.
 */
export interface SignupAttribution {
  source: string;
  medium: string | null;
  campaign: string | null;
  content: string | null;
  term: string | null;
  referrerHost: string | null;
  /** #4863: код из ссылки «Пригласить команду» (qevo.one/?ref=<код>) — кто позвал. */
  referralCode: string | null;
  /** #5175: номер клика Директа и метка короткой ссылки qevo.one/go/<метка> — последнее касание. */
  yclid: string | null;
  qvGo: string | null;
  /** #5175: метки первого касания (сайт передаёт их с приставкой ft_), без приставки. */
  firstTouch: Record<string, string> | null;
  /** #5039 п. 1: ClientID Метрики (getClientID после согласия) — только цифры. */
  ymClientId?: string | null;
}

/** Код приглашения: буквы, цифры, «-» и «_», до 40 знаков; остальное не храним. */
export function referralCodeOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().slice(0, 40);
  return /^[A-Za-z0-9_-]{3,40}$/.test(s) ? s : null;
}

const val = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase().slice(0, 200);
  return s || null;
};

/** Только домен: путь и параметры чужой страницы могут нести личное — их не храним. */
export function referrerHostOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let host = raw.trim().toLowerCase();
  try { if (/^[a-z]+:\/\//.test(host)) host = new URL(host).hostname; } catch { return null; }
  host = host.replace(/^www\./, '').replace(/[:/].*$/, '');
  return /^[a-z0-9.-]{1,253}$/.test(host) && host.includes('.') ? host : null;
}

const yclidOf = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : null);
const qvGoOf = (v: unknown): string | null => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/i.test(v.trim()) ? v.trim().toLowerCase() : null);
const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

/** Первое касание: только известные метки, остальное из запроса не храним. */
export function firstTouchOf(raw: Record<string, unknown> | null | undefined): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const k of UTM) { const v = val(raw?.[`ft_${k}`]); if (v) out[k] = v; }
  const yclid = yclidOf(raw?.ft_yclid);
  const go = qvGoOf(raw?.ft_qv_go);
  if (yclid) out.yclid = yclid;
  if (go) out.qv_go = go;
  return Object.keys(out).length ? out : null;
}

/** `utm` — метки как пришли от приложения: utm_*, yclid, qv_go и те же с ft_ (первое касание). */
export function signupAttribution(utm: Record<string, unknown> | null | undefined, referrer?: unknown, referral?: unknown): SignupAttribution {
  return {
    source: val(utm?.utm_source) ?? 'direct',
    medium: val(utm?.utm_medium),
    campaign: val(utm?.utm_campaign),
    content: val(utm?.utm_content),
    term: val(utm?.utm_term),
    referrerHost: referrerHostOf(referrer),
    referralCode: referralCodeOf(referral),
    yclid: yclidOf(utm?.yclid),
    qvGo: qvGoOf(utm?.qv_go),
    firstTouch: firstTouchOf(utm),
  };
}

/**
 * #5247: тестовая регистрация по меткам — значение test_reg или test1 в любой метке
 * (и в первом касании). Такое пространство сразу помечается тестовым: в отчёты по
 * рекламе и в офлайн-конверсии Метрики оно не попадает.
 */
export function isTestSignup(utm: Record<string, unknown> | null | undefined): boolean {
  if (!utm) return false;
  return Object.entries(utm).some(([k, v]) => /^(ft_)?(utm_[a-z_]{1,20}|yclid|qv_go)$/.test(k) && typeof v === 'string' && /^(test_reg|test1)$/i.test(v.trim()));
}

/** Запись при первой регистрации: повтор для того же аккаунта ничего не меняет. */
export const SIGNUP_ATTRIBUTION_SQL = `
  INSERT INTO signup_attribution (account_id, tenant_id, user_id, signup_utm_source, signup_utm_medium,
                                  signup_utm_campaign, signup_utm_content, signup_referrer_host,
                                  signup_utm_term, referral_code, referrer_tenant_id,
                                  signup_yclid, signup_qv_go, signup_first_touch, signup_ym_client_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text,
          (SELECT t.id FROM tenants t WHERE $10::text IS NOT NULL AND upper(t.referral_code) = upper($10::text) AND t.id <> $2::bigint),
          $11, $12, $13::jsonb, $14)
  ON CONFLICT (account_id) DO NOTHING`;

export function attributionParams(accountId: unknown, tenantId: unknown, userId: unknown, a: SignupAttribution): unknown[] {
  return [accountId, tenantId, userId, a.source, a.medium, a.campaign, a.content, a.referrerHost, a.term, a.referralCode,
    a.yclid, a.qvGo, a.firstTouch ? JSON.stringify(a.firstTouch) : null, ymClientIdOf(a.ymClientId)];
}

/** ClientID Метрики — 5–30 цифр; иначе не храним. */
export function ymClientIdOf(v: unknown): string | null {
  return typeof v === 'string' && /^\d{5,30}$/.test(v.trim()) ? v.trim() : null;
}
