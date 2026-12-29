import { emailTypo } from '../lib/email-typo';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { authNotice, useAuth } from '../state/auth';
import { Logo } from '../components/Logo';
import { ApiError } from '../lib/api';
import { SocialButtons } from '../components/SocialButtons';
import { lazyComponent } from '../lib/lazy';
import { PasswordInput } from '../components/auth/PasswordInput';
import { signupInviteCode, signupMode, signupReferralCode, signupReferrer, signupUtm } from '../lib/signup-intent';
import { clientId, markFreshEmail, registrationGoal, vkRegistration } from '../lib/metrika-signup';
import { dropPreRegister, takePreRegister } from '../lib/pre-register';
import { ConsentBanner } from '../components/auth/ConsentBanner';
import { EN_LEGAL, isRuBuild } from '../lib/region';

/** #5190: за рубежом (web.qevo.app) без галочек — согласие строкой под кнопкой, как на образце. */
const RU = isRuBuild();
const enDoc = (path: string, text: string) => <a href={`${EN_LEGAL}/${path}/`} target="_blank" rel="noopener">{text}</a>;

/** #5039: cookie сайта с кодом партнёра (qevo.one/?ref=КОД → qevo_partner, 90 дней). */
function partnerCookie(): string {
  const m = document.cookie.match(/(?:^|;\s*)qevo_partner=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}
/** Промокод из поля → ?ref= адреса регистрации → cookie сайта: первый непустой (п. 1-b ТЗ). */
function pickPartner(field: string): string | undefined {
  for (const v of [field, signupReferralCode() ?? '', partnerCookie()]) {
    const s = v.trim();
    if (/^[A-Za-z0-9_-]{1,80}$/.test(s)) return s;
  }
  return undefined;
}
// галочки согласий нужны только при регистрации — первый экран входа без них легче (#4680)
const PolicyCheck = lazyComponent(() => import('../components/legal/PolicyCheck').then((m) => m.PolicyCheck));
// «Забыли пароль?» и код второго фактора нужны редко — тоже лениво
const ForgotPasswordForm = lazyComponent(() => import('../components/auth/AuthSteps').then((m) => m.ForgotPasswordForm));
const MfaStep = lazyComponent(() => import('../components/auth/AuthSteps').then((m) => m.MfaStep));

export function LoginPage() {
  const { login, register, mfaPending } = useAuth();
  // #4779: кнопка «Регистрация» на сайте ведёт сразу в регистрацию, «Войти» — во вход
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(signupMode ?? 'login');
  // #5247: что успели ввести в лёгкой форме из index.html, пока грузилось приложение
  const [pre] = useState(() => (signupMode === 'register' ? takePreRegister() : (dropPreRegister(), null)));
  const [email, setEmail] = useState(pre?.email ?? '');
  const [typoFix, setTypoFix] = useState<string | null>(null);
  const [typoAsked, setTypoAsked] = useState(false);
  const typoTimer = useRef<number | null>(null);
  const [password, setPassword] = useState(pre?.password ?? '');
  const formRef = useRef<HTMLFormElement>(null);
  /** Поле-ловушка для ботов: скрыто от людей, бот заполняет его вместе со всеми. */
  const [website, setWebsite] = useState('');
  /** #4675: согласие с Политикой конфиденциальности — только для регистрации. */
  const [agreed, setAgreed] = useState(!RU || (!!pre?.terms && !!pre?.pd));
  const [error, setError] = useState(authNotice);
  /** #5627: вход не удался из-за почты или пароля — рядом с ошибкой предлагаем сброс. */
  const [offerReset, setOfferReset] = useState(false);
  const [busy, setBusy] = useState(false);
  /** #5707: нажали кнопку с незаполненным — под каждым таким полем написано, чего не хватает. */
  const [tried, setTried] = useState(false);
  const missEmail = !email.trim() ? (RU ? 'Укажите почту' : 'Enter your email')
    : !/^\S+@\S+\.\S+$/.test(email.trim()) ? (RU ? 'Проверьте почту: нужен адрес вида имя@почта.ru' : 'Check your email: it should look like name@company.com') : '';
  const missPass = !password ? (RU ? 'Придумайте пароль' : 'Enter a password')
    : password.length < 8 ? (RU ? 'Пароль короче 8 символов' : 'Your password needs at least 8 characters') : '';
  const miss = (text: string) => tried && mode === 'register' && text
    ? <div className="error-text" role="alert" style={{ margin: '4px 0 0' }}>{text}</div> : null;
  /** #4949: адрес, на который ушло письмо подтверждения; пока не подтвердят — внутрь не пускаем. */
  const [verifyFor, setVerifyFor] = useState<string | null>(null);
  const [verifyNote, setVerifyNote] = useState('');
  /** #5039: «Есть промокод партнёра?» — необязательное поле, раскрывается по ссылке. */
  const [promoOpen, setPromoOpen] = useState(false);
  const [promo, setPromo] = useState('');
  /** #5247: код партнёра из ссылки (?ref=) или cookie сайта — подставлен сам, искать его не нужно. */
  const [autoPromo] = useState(() => pickPartner(''));
  // нажали «Начать бесплатно» ещё в лёгкой форме — отправляем, как только страница готова
  useEffect(() => {
    if (pre?.submit && mode === 'register') formRef.current?.requestSubmit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // #5039, п. 2-c: у регистрации свой заголовок вкладки, а не «Фокус дня»
  useEffect(() => {
    const prev = document.title;
    document.title = mode === 'register' ? 'Регистрация · QEVO' : 'Вход · QEVO';
    return () => { document.title = prev; };
  }, [mode]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(''); setOfferReset(false);
    if (mode === 'register' && (missEmail || missPass || !agreed)) {
      setTried(true);
      formRef.current?.querySelector<HTMLElement>(missEmail ? 'input[type=email]' : missPass ? '[autocomplete=new-password]' : '.policy-check input:not(:checked)')?.focus();
      return;
    }
    // #5443 п. 5: «…@gmai.com» — сначала спросить «Вы имели в виду …?», письмо иначе уйдёт в никуда
    if (mode === 'register' && !typoAsked) {
      const fix = emailTypo(email);
      if (fix) { setTypoFix(fix); setTypoAsked(true); return; }
    }
    setBusy(true);
    try {
      const need = mode === 'login'
        ? await login(email, password)
        // #4779: имя и название пространства — после входа, здесь только почта и согласия
        : await register({
          email, password, acceptPrivacy: agreed, website, utm: signupUtm(), referrerHost: signupReferrer(), referralCode: signupInviteCode(),
          partnerCode: pickPartner(promo),
          // #5039 п. 1a: ClientID Метрики; аналитику отключили (qevo_consent=necessary) — пусто
          metrikaClientId: await clientId(),
        });
      if (mode === 'register') { registrationGoal(email); vkRegistration(); markFreshEmail(email); }
      if (need) { setVerifyFor(need); setVerifyNote(''); setMode('login'); }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Что-то пошло не так');
      setOfferReset(mode === 'login' && err instanceof ApiError && (err.code === 'UNAUTHORIZED' || err.code === 'RATE_LIMITED'));
    } finally {
      setBusy(false);
    }
  }

  const head = (sub: string) => (
    <>
      {/* Первое, что видит человек. Знак крупнее слова — его и запоминают. */}
      <div className="auth-logo">
        <Logo size={88} />
        <span className="logo-word">QEVO</span>
      </div>
      <p className="dim auth-sub">{sub}</p>
    </>
  );

  // #4949: «Я подтвердил» — тот же вход; не подтвердил — письмо уходит ещё раз (с лимитом)
  const recheck = async () => {
    setBusy(true); setVerifyNote('');
    try {
      const need = await login(email, password);
      // #5292: новое письмо не шлём на каждое нажатие — ссылка из уже отправленного работает
      if (need) setVerifyNote('Почта ещё не подтверждена. Откройте письмо «Подтвердите почту для QEVO» и нажмите кнопку в нём — подойдёт любое из писем. Нет письма — проверьте «Спам» и «Промоакции»; новое придёт, если нажать здесь через 5 минут.');
      else setVerifyFor(null);
    } catch (err) { setVerifyNote(err instanceof ApiError ? err.message : 'Что-то пошло не так'); }
    finally { setBusy(false); }
  };

  if (verifyFor && !mfaPending) {
    return (
      <div className="center-screen">
        <div className="card auth-card">
          {head('Подтвердите почту')}
          <p style={{ marginTop: 0 }}>
            Мы отправили письмо на <b>{verifyFor}</b>. Откройте его и перейдите по ссылке — после этого вы войдёте в QEVO.
          </p>
          <p className="dim" style={{ fontSize: 13 }}>Кнопка в письме сразу откроет QEVO — пароль вводить не нужно. Ссылка действует двое суток. Письма нет — проверьте «Спам» и «Промоакции».</p>
          {verifyNote && <div className="error-text" role="status">{verifyNote}</div>}
          <button type="button" className="ui-btn ui-btn-primary ui-btn-md auth-submit" disabled={busy} onClick={() => void recheck()}>
            {busy ? 'Проверяю…' : 'Я подтвердил — войти'}
          </button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" style={{ width: '100%', marginTop: 8 }} disabled={busy}
            onClick={() => { setVerifyFor(null); setVerifyNote(''); setMode('register'); setPassword(''); }}>
            Указать другую почту
          </button>
        </div>
      </div>
    );
  }

  if (mfaPending || mode === 'forgot') {
    return (
      <div className="center-screen">
        <div className="card auth-card">
          {head(mfaPending ? 'Подтвердите вход' : 'Смена пароля')}
          {mfaPending
            ? <MfaStep />
            : <ForgotPasswordForm initialEmail={email} onBack={() => { setMode('login'); setError(''); }} />}
        </div>
      </div>
    );
  }

  return (
    <div className="center-screen">
      <form ref={formRef} className="card auth-card" onSubmit={submit} noValidate={mode === 'register'}>
        {RU
          // #5707, #5713: под логотипом — что такое QEVO; те же слова в лёгкой форме index.html
          ? head(mode === 'login' ? 'Вход в систему' : 'Задачи, чат, видеосозвоны и ИИ-помощник для команды в одном месте')
          : head(mode === 'login' ? 'Log in to your workspace' : 'Team chat, tasks, video calls and an AI assistant in one app')}

        {mode === 'register' && (
          <input
            className="auth-trap" tabIndex={-1} autoComplete="off" aria-hidden="true"
            name="website" value={website} onChange={(e) => setWebsite(e.target.value)}
          />
        )}

        <div className="field">
          <label>Email</label>
          <input
            className="input" type="email" autoComplete="email" value={email} required
            onChange={(e) => {
              const v = e.target.value;
              setEmail(v); setTypoFix(null); setTypoAsked(false);
              // #5445: подсказка — сразу, как человек перестал печатать, а не только при отправке
              if (typoTimer.current) window.clearTimeout(typoTimer.current);
              if (mode === 'register') typoTimer.current = window.setTimeout(() => { const f = emailTypo(v); if (f) { setTypoFix(f); setTypoAsked(true); } }, 700);
            }}
            onBlur={() => { if (mode === 'register') { const f = emailTypo(email); if (f) { setTypoFix(f); setTypoAsked(true); } } }}
          />
          {miss(missEmail)}
          {typoFix && (
            <div className="dim" role="alert" style={{ fontSize: 14, marginTop: 6 }}>
              Возможно, вы имели в виду{' '}
              <button type="button" className="link-btn" style={{ minHeight: 32 }} onClick={() => { setEmail(typoFix); setTypoFix(null); }}><b>{typoFix}</b></button>?
              {' '}Если адрес верный — просто продолжайте.
            </div>
          )}
        </div>
        <div className="field">
          <label>Пароль</label>
          <PasswordInput
            className="input"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
          />
          {miss(missPass)}
          {mode === 'register' && (
            <span className="dim" style={{ fontSize: 12 }}>Не короче 8 символов. Лучше фраза из нескольких слов, чем «Qwerty1!».</span>
          )}
        </div>

        {/* #5190: «Забыли пароль?» за рубежом — ссылкой под паролем, справа */}
        {!RU && mode === 'login' && (
          <div style={{ textAlign: 'right', margin: '-4px 0 10px' }}>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" style={{ color: 'var(--accent)', padding: '0 2px' }}
              onClick={() => { setMode('forgot'); setError(''); }}>Forgot password?</button>
          </div>
        )}

        {RU && mode === 'register' && <PolicyCheck checked={agreed} onChange={setAgreed} initial={pre ?? undefined} missing={tried} />}

        <div className="error-text" role="alert">{error}</div>
        {error && offerReset && mode === 'login' && (
          <div style={{ fontSize: 14, margin: '0 0 12px' }}>
            Проверьте почту и раскладку клавиатуры. Не помните пароль?{' '}
            <button type="button" className="link-btn" style={{ minHeight: 32 }} onClick={() => { setMode('forgot'); setError(''); }}><b>Сбросить пароль</b></button>
          </div>
        )}

        {/* #5707, #5713 — дословно: до нажатия видно, что карта не нужна и что придёт письмо */}
        {mode === 'register' && (
          <p style={{ fontSize: 14, lineHeight: 1.45, margin: '0 0 8px' }}>
            <b>{RU ? '14 дней бесплатно, без карты' : '14 days free. No card required.'}</b><br />
            {RU ? 'Мы пришлём письмо на вашу почту. Откройте его и нажмите ссылку, чтобы войти.' : "We'll email you a link. Open it to confirm your address and log in."}
          </p>
        )}

        <button className="ui-btn ui-btn-primary ui-btn-md auth-submit" disabled={busy} type="submit">
          {busy ? '...' : RU ? (mode === 'login' ? 'Войти' : 'Начать бесплатно') : (mode === 'login' ? 'Log in' : 'Create account')}
        </button>

        {/* Кнопки провайдеров появятся, только когда на сервере будут ключи. */}
        <SocialButtons acceptPrivacy={agreed} onAcceptPrivacy={RU ? setAgreed : undefined} />

        {!RU && mode === 'register' && (
          <p className="dim" style={{ fontSize: 13, lineHeight: 1.45, margin: '10px 0 0' }}>
            By creating an account, you agree to the {enDoc('terms', 'Terms of Service')},{' '}
            {enDoc('subscription-agreement', 'Subscription Agreement')} and {enDoc('license', 'License Agreement')} and confirm
            you have read the {enDoc('privacy', 'Privacy Policy')}. You must be 18 or older.
          </p>
        )}

        {RU && mode === 'login' && (
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm auth-toggle" onClick={() => { setMode('forgot'); setError(''); }}>
            Забыли пароль?
          </button>
        )}

        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm auth-toggle"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError(''); setTried(false);
          }}
        >
          {RU
            ? (mode === 'login' ? 'Зарегистрироваться' : 'У меня уже есть аккаунт')
            : (mode === 'login' ? 'Create an account' : 'I already have an account')}
        </button>

        {/* #5039, п. 1-a: под «У меня уже есть аккаунт» — необязательный промокод партнёра */}
        {/* #5247: код из ссылки партнёра подставлен сам; без него ссылка мелкая — не уводить человека искать промокод */}
        {mode === 'register' && (!promoOpen ? (autoPromo ? (
          <p className="dim" style={{ fontSize: 12, textAlign: 'center', margin: '10px 0 0' }}>
            Промокод партнёра {autoPromo} применён.{' '}
            <button type="button" className="link-btn" style={{ fontSize: 12 }} onClick={() => { setPromo(autoPromo); setPromoOpen(true); }}>Изменить</button>
          </p>
        ) : (
          <button type="button" className="link-btn dim" style={{ display: 'block', margin: '10px auto 0', fontSize: 12 }} onClick={() => setPromoOpen(true)}>
            Есть промокод партнёра?
          </button>
        )) : (
          <div className="field" style={{ marginTop: 8 }}>
            <label htmlFor="partner-promo">Промокод</label>
            <input id="partner-promo" className="input" value={promo} maxLength={80} autoComplete="off"
              onChange={(e) => setPromo(e.target.value)} placeholder="Необязательно" />
            <span className="dim" style={{ fontSize: 12 }}>Скидка 5 % на подписку в течение 12 месяцев с первой оплаты.</span>
          </div>
        ))}

        {!RU && mode === 'login' && (
          <p className="dim" style={{ fontSize: 13, textAlign: 'center', margin: '14px 0 0' }}>
            {enDoc('terms', 'Terms of Service')} · {enDoc('privacy', 'Privacy Policy')}
          </p>
        )}
      </form>
      <ConsentBanner />
    </div>
  );
}
