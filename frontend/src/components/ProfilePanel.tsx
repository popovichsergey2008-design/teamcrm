import { openAiKeys } from '../lib/ai-keys';
import { en, IS_EN } from '../lib/locale';
import { TimezonePicker } from './TimezonePicker';

const isPhone = () => window.matchMedia('(max-width: 720px)').matches;
import { useEffect, useRef, useMemo, useState } from 'react';
import { askOnConflict, dmPushOn, enableDmPush, setAskOnConflict, setDmPush } from '../lib/device-prefs';
import { EmptyState } from './EmptyState';
import { ClientsPanel } from './ClientsPanel';
import { previewSound, setSoundPref, soundPrefs } from '../lib/sound';
import { effectSoundOn, effectsPrefs, feedback, setEffectSound, setEffectsPrefs, type EffectsPrefs } from '../lib/feedback';
import { Icon } from './Icon';
import { api, ApiError, type SessionInfo } from '../lib/api';
import { SessionsList } from './SessionsList';
import { isNativeShell } from '../platform';
import { LOCK_POLICIES, LockPolicy, readLockPolicy, writeLockPolicy } from '../lib/app-lock';
import { Avatar } from './Avatar';
import { AuthedMedia } from './AuthedMedia';
import { ThemeSwitch } from './ThemeSwitch';
import { FontSizeSwitch } from './FontSizeSwitch';
import { DatePicker } from './DatePicker';
import { useAuth } from '../state/auth';
import { OptionSelect } from './ui/option-select';
import { confirmAction } from './ui/dialog';
import { initialsOf } from '../lib/initials';
import qrcode from 'qrcode-generator';
import { lazyComponent } from '../lib/lazy';

import { InboxPrefs } from './InboxPrefs';
import { LoopsPrefs } from './LoopsPrefs';
import { NotifyChannels } from './NotifyChannels';
import { DateInput } from './DateInput';
import { LANG_OPTIONS } from '../lib/lang';
// второй фактор открывают редко — его код (и генератор QR) грузится по первому показу
const MfaSettings = lazyComponent(() => import('./auth/MfaSettings').then((m) => m.default));
const ReviewForm = lazyComponent(() => import('./feedback/ReviewForm').then((m) => m.ReviewForm));

type Tab = 'profile' | 'security' | 'availability' | 'notify' | 'prompts' | 'clients' | 'review';


/** Ключ настройки «дублировать в Telegram» — тот же, что в API уведомлений. */
const TG_MIRROR = 'telegram.mirror';
/** Ключ «личка и упоминания в Telegram» — тоже свойство канала, не повод для письма. */
const TG_DIRECT = 'chat.direct';
/** «Фокус дня» в 09:30 в Telegram (#4619) — только у руководителей, API отдаёт его им одним. */
const TG_FOCUS = 'telegram.focus';
/** Поводы, которые живут в разделе Telegram, а не в списке писем. */
const TG_KEYS: readonly string[] = [TG_MIRROR, TG_DIRECT, TG_FOCUS];

export function ProfilePanel({ onClose, onAvatar, initialTab }: { onClose: () => void; onAvatar: (url: string | null) => void; initialTab?: 'notify' }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'profile');
  const [sound, setSound] = useState(soundPrefs);
  const toggleSound = (kind: 'messages' | 'calls') => {
    const next = { ...sound, [kind]: !sound[kind] };
    setSoundPref(kind, next[kind]);
    setSound(next);
  };
  // эффекты действий (ТЗ-23): звук — на устройстве, остальное — в аккаунте
  const [fxSound, setFxSound] = useState(effectSoundOn);
  // #5023 / #5021: настройки этого браузера
  const [dmPush, setDmPushState] = useState(dmPushOn);
  const [askConflict, setAskConflictState] = useState(askOnConflict);
  const [pushNote, setPushNote] = useState('');
  const toggleDmPush = async () => {
    setPushNote('');
    if (dmPush) { setDmPush(false); setDmPushState(false); return; }
    const yes = await confirmAction({
      title: 'Включить уведомления о личных сообщениях?',
      description: 'Когда вам напишут в личку, а QEVO открыт в другой вкладке или свёрнут, браузер покажет уведомление. Сообщения в группах и каналах — без уведомлений, чтобы не было спама. Браузер спросит разрешение.',
      confirmLabel: 'Да, включить', cancelLabel: 'Нет',
    });
    if (!yes) return;
    const ok = await enableDmPush();
    setDmPushState(ok);
    if (!ok) setPushNote('Браузер запретил уведомления для QEVO. Разрешите их в настройках сайта (значок замка в адресной строке → Уведомления) и включите здесь ещё раз.');
  };
  const [fx, setFx] = useState(effectsPrefs);
  const toggleFx = (k: keyof EffectsPrefs) => {
    const next = { ...fx, [k]: !fx[k] };
    setFx(next);
    setEffectsPrefs(next);
    void api.saveUiPrefs({ effects: next }).catch(() => undefined);
  };
  const [me, setMe] = useState<any>(null);
  /*
    Название пространства правит только его создатель — здесь, в профиле.

    Раньше переименовать организацию было негде вовсе: имя задавалось при регистрации
    и оставалось навсегда. Поле показываем владельцу — им становится тот, кто создал
    пространство; остальные видят название в панели и менять его не должны.
  */
  const { user, organizations, renameOrg, setOrgLogo, reloadUser } = useAuth();
  const isOwner = user?.role === 'owner';
  const currentOrgName = organizations.find((o) => o.tenantId === user?.tenantId)?.name ?? '';
  const [orgName, setOrgName] = useState('');
  // #4875: логотип компании — в шапке слева вместо буквы; раньше загрузить его можно было только в онбординге
  const orgLogo = organizations.find((o) => o.tenantId === user?.tenantId)?.logoFileId ?? null;
  const logoInput = useRef<HTMLInputElement>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const pickLogo = async (f: File | undefined) => {
    if (!f) return;
    setLogoBusy(true);
    try { setOrgLogo((await api.uploadLogo(f)).logoFileId); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Логотип не загрузился'); }
    finally { setLogoBusy(false); }
  };
  const dropLogo = async () => {
    setLogoBusy(true);
    try { await api.clearLogo(); setOrgLogo(null); } catch { /* останется прежний */ } finally { setLogoBusy(false); }
  };
  useEffect(() => { setOrgName(currentOrgName); }, [currentOrgName]);
  const saveOrgName = async () => {
    const next = orgName.trim();
    if (next.length < 2) return flash('Название слишком короткое');
    if (next === currentOrgName) return;
    try { await renameOrg(next); flash('Пространство переименовано'); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  const [msg, setMsg] = useState('');
  const [tgCode, setTgCode] = useState<string | null>(null);
  const [mailPrefs, setMailPrefs] = useState<{ eventKey: string; title: string; enabled: boolean }[]>([]);
  const [tgLinked, setTgLinked] = useState<boolean | null>(null);
  const [tgBotUrl, setTgBotUrl] = useState<string | null>(null);
  /** Ссылка t.me/бот?start=КОД: Telegram сам передаст код боту — привязка без переписывания. */
  const [tgStartUrl, setTgStartUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Список строится один раз: перебор четырёхсот поясов с форматированием заметен,
  // если делать его на каждый ввод символа в соседнем поле.

  const linkTelegram = async () => {
    try {
      const r = await api.telegramLinkCode();
      setTgCode(r.code);
      setTgStartUrl(r.startUrl ?? null);
      // имя бота приходит и с кодом: ссылка «Открыть бота» не должна зависеть от отдельного запроса
      if (r.botUrl) setTgBotUrl(r.botUrl);
    } catch (e) { setTgCode(e instanceof ApiError ? e.message : 'ошибка'); }
  };

  const setMailPref = async (eventKey: string, enabled: boolean) => {
    setMailPrefs((prev) => prev.map((x) => (x.eventKey === eventKey ? { ...x, enabled } : x)));
    try { await api.setNotificationPref(eventKey, enabled); }
    catch { setMailPrefs((prev) => prev.map((x) => (x.eventKey === eventKey ? { ...x, enabled: !enabled } : x))); }
  };

  const unlinkTelegram = async () => {
    try { await api.telegramUnlink(); setTgLinked(false); setTgCode(''); flash('Telegram отвязан'); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };
  const loadMe = () => api.me().then((m) => { setMe(m); onAvatar(m.avatarUrl); });
  // #5166: язык человека и перевод переписки — отдельная настройка, применяется сразу
  const saveLang = async (patch: { lang?: string; translateChats?: boolean }) => {
    try {
      const r = await api.saveUiPrefs(patch as Record<string, unknown>);
      setMe((cur: any) => ({ ...cur, uiPrefs: r.uiPrefs }));
      await reloadUser();
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Не сохранилось'); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadMe(); }, []);
  useEffect(() => { api.notificationPrefs().then(setMailPrefs).catch(() => undefined); }, []);
  useEffect(() => {
    api.telegramStatus()
      .then((r) => { setTgLinked(r.linked); setTgBotUrl(r.botUrl); })
      .catch(() => undefined);
  }, [tgCode]);

  // profile
  /* #4975: после «Сохранить» кнопка выглядела так, будто на неё не нажимали. Теперь видно:
     «Сохраняю…» (бледная, неактивная), затем «Сохранено» на пару секунд. */
  const [profileSave, setProfileSave] = useState<'idle' | 'saving' | 'saved'>('idle');
  const saveProfile = async () => {
    if (profileSave === 'saving') return;
    setProfileSave('saving');
    try {
      await api.updateProfile({
        fullName: me.fullName,
        phone: me.phone ?? '',
        timezone: me.timezone,
        // пустое поле — «как по умолчанию», а не ноль: ноль означал бы «считать зависшим сразу»
        radarStuckHours: me.radarStuckHours === '' || me.radarStuckHours === null || me.radarStuckHours === undefined
          ? null : Number(me.radarStuckHours),
        calendarBlockOverlap: me.calendarBlockOverlap !== false,
        // пустое поле — «убрать дату»: сервер отличает пустую строку от «не менять»
        birthDate: me.birthDate ?? '',
      });
      flash('Профиль сохранён'); loadMe();
      // #5419: новый пояс — сразу во всём приложении, без перезахода
      if (me.timezone !== user?.timezone) void reloadUser();
      setProfileSave('saved');
      window.setTimeout(() => setProfileSave((v) => (v === 'saved' ? 'idle' : v)), 2500);
    } catch (e) { setProfileSave('idle'); flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  const onAvatarPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; if (!f) return;
    try { await api.uploadAvatar(f); flash('Аватар обновлён'); loadMe(); }
    catch (err) { flash(err instanceof ApiError ? err.message : 'Ошибка'); }
  };

  // security
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  /** Блокировка биометрией — только в оболочке (ТЗ-9): в браузере запирать нечем. */
  const [lockPolicy, setLockPolicy] = useState<LockPolicy>(() => readLockPolicy());
  const loadSessions = () => api.listSessions().then(setSessions).catch(() => undefined);
  useEffect(() => { if (tab === 'security') loadSessions(); }, [tab]);
  // #5507 п. 10: новая вкладка открывается с начала, а не там, где пролистали прежнюю
  const firstTab = useRef(true);
  useEffect(() => {
    if (firstTab.current) { firstTab.current = false; return; }
    for (let el = document.querySelector<HTMLElement>('.profile-page'); el; el = el.parentElement) if (el.scrollTop) el.scrollTop = 0;
  }, [tab]);
  // #5431 п. 6: на телефоне лента вкладок прокручивается к активной
  useEffect(() => { document.querySelector('.profile-nav button.active')?.scrollIntoView({ inline: 'center', block: 'nearest' }); }, [tab]);
  const changePw = async () => {
    if (pw.newPassword.length < 8) return flash('Пароль не короче 8 символов');
    try { await api.changePassword(pw); setPw({ currentPassword: '', newPassword: '' }); flash('Пароль изменён, прочие сессии завершены'); loadSessions(); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  // availability
  const [av, setAv] = useState<any[]>([]);
  const [newAv, setNewAv] = useState({ kind: 'vacation', fromDate: '', toDate: '' });
  const loadAv = () => api.myAvailability().then(setAv).catch(() => undefined);
  useEffect(() => { if (tab === 'availability') loadAv(); }, [tab]);
  const addAv = async () => {
    if (!newAv.fromDate || !newAv.toDate) return flash('Укажите даты');
    try { await api.addMyAvailability(newAv); setNewAv({ kind: 'vacation', fromDate: '', toDate: '' }); loadAv(); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  // notify
  const toggleNotify = async (key: string) => {
    const next = { ...(me.notifyPrefs ?? {}), [key]: !me.notifyPrefs?.[key] };
    try { await api.setNotifications(next); setMe({ ...me, notifyPrefs: next }); } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  const phone = isPhone();
  if (!me) return null;
  const NOTIFY_KEYS: [string, string][] = [
    ['taskAssigned', 'Назначена задача'],
    ['taskBlocked', 'Задача заблокирована'],
    ['mentions', 'Упоминания в комментариях'],
    ['dailyDigest', 'Ежедневная сводка'],
  ];

  return (
    <div className="page profile-page">
      <div className="page-head">
        {/* «Назад» ведёт туда, откуда сюда приходят — на главную личного кабинета.
            Раньше кнопка называлась «К доскам» и выбрасывала в «Фокус дня»: человек
            правил профиль, нажимал назад и оказывался в другом разделе. */}
        <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose}><Icon name="arrow-left" size={14} /> Назад</button>
        <h2>Профиль</h2>
      </div>
      <div className="profile-layout">
        <nav className="profile-nav">
          <button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>Профиль</button>
          <button className={tab === 'security' ? 'active' : ''} onClick={() => setTab('security')}>Безопасность</button>
          <button className={tab === 'availability' ? 'active' : ''} onClick={() => setTab('availability')}>Доступность</button>
          <button className={tab === 'notify' ? 'active' : ''} onClick={() => setTab('notify')}>Уведомления</button>
          <button className={tab === 'prompts' ? 'active' : ''} onClick={() => setTab('prompts')}><Icon name="robot" size={14} /> Мои промпты</button>
          {/* Клиентская база — дело владельца компании, а не каждого приглашённого */}
          {me.isFounder && (
            <button className={tab === 'clients' ? 'active' : ''} onClick={() => setTab('clients')}>
              <Icon name="handshake" size={14} /> Клиенты и сделки
            </button>
          )}
          {/* ТЗ 10.11: отзыв для сайта — прямо из профиля */}
          <button className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}><Icon name="star" size={14} /> Оставить отзыв</button>
        </nav>
        <div className="profile-content">
          {msg && <div className="dim">{msg}</div>}

          {tab === 'prompts' && <PromptsLibrary />}
          {tab === 'clients' && me.isFounder && <ClientsPanel embedded />}
          {tab === 'review' && <ReviewForm />}

        {tab === 'profile' && (
          <>
            <div className="avatar-row">
              <Avatar path={me.avatarUrl} fallback={initialsOf(me.fullName)} className="avatar-lg" />
              <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => fileRef.current?.click()}>Загрузить фото</button>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={onAvatarPick} />
            </div>
            {/* Тема — настройка внешнего вида, и место ей в кабинете. В меню под
                аватаром она тоже есть, но туда заходят за другим и находят её случайно. */}
            <div className="field">
              <label>Оформление</label>
              <ThemeSwitch labels />
              <span className="dim" style={{ fontSize: 12 }}>
                {phone
                  ? '«Как в системе» — тема меняется вместе с настройкой телефона: светлая днём, тёмная вечером, если так настроено там.'
                  : '«Как в системе» — тема меняется вместе с настройкой компьютера: светлая днём, тёмная вечером, если так настроено там.'}
              </span>
            </div>
            {/* Размер шрифта — сразу под темой: обе настройки про внешний вид, и
                искать их человек будет в одном месте. */}
            <div className="field">
              <label>Размер шрифта</label>
              <FontSizeSwitch />
              <span className="dim" style={{ fontSize: 12 }}>
                {phone
                  ? 'Крупнее — всему приложению сразу. Настройка своя на каждом устройстве: на компьютере размер не изменится.'
                  : 'Крупнее — всему приложению сразу. Настройка своя на каждом устройстве: на большом мониторе можно оставить обычный размер.'}
              </span>
            </div>
            {isOwner && (
              <div className="field">
                <label>Название пространства</label>
                <div className="profile-org-row">
                  <input
                    className="input"
                    value={orgName}
                    maxLength={160}
                    onChange={(e) => setOrgName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveOrgName(); } }}
                  />
                  <button
                    className="ui-btn ui-btn-outline ui-btn-sm"
                    disabled={orgName.trim().length < 2 || orgName.trim() === currentOrgName}
                    onClick={() => void saveOrgName()}
                  >
                    Переименовать
                  </button>
                </div>
                <span className="dim" style={{ fontSize: 12 }}>
                  Это название видят все участники — в панели слева и в письмах. Менять его может только создатель пространства.
                </span>
              </div>
            )}
            {isOwner && (
              <div className="field">
                <label>Логотип компании</label>
                <div className="profile-org-row" style={{ alignItems: 'center' }}>
                  {orgLogo
                    ? <AuthedMedia bare fileId={orgLogo} name="Логотип компании" mime="image/png" className="nav-ws-logo is-img" />
                    : <span className="nav-ws-logo" aria-hidden="true">{(currentOrgName.trim().charAt(0) || 'Q').toUpperCase()}</span>}
                  <button className="ui-btn ui-btn-outline ui-btn-sm" disabled={logoBusy} onClick={() => logoInput.current?.click()}>
                    <Icon name="upload" size={14} /> {orgLogo ? 'Заменить' : 'Загрузить'}
                  </button>
                  {orgLogo && <button className="ui-btn ui-btn-ghost ui-btn-sm" disabled={logoBusy} onClick={() => void dropLogo()}>Убрать</button>}
                  <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={(e) => { void pickLogo(e.target.files?.[0]); e.currentTarget.value = ''; }} />
                </div>
                <span className="dim" style={{ fontSize: 12 }}>
                  Стоит в панели слева рядом с названием и на страницах для гостей. Не загружен — показываем первую букву названия.
                </span>
              </div>
            )}
            <div className="field"><label>Имя</label><input className="input" value={me.fullName ?? ''} onChange={(e) => setMe({ ...me, fullName: e.target.value })} /></div>
            <div className="field"><label>Email</label><input className="input" value={me.email} disabled /></div>
            <div className="field"><label>Должность</label><input className="input" value={me.positionName ?? '—'} disabled /></div>
            <div className="field"><label>Телефон</label><input className="input" value={me.phone ?? ''} onChange={(e) => setMe({ ...me, phone: e.target.value })} /></div>
            {/* День рождения. Нужен одному месту — блоку «Дни рождения» в новостях,
                и показывается там только день и месяц: год никого не касается.
                Поле необязательное: не заполнил — в списке тебя нет. */}
            <div className="field">
              <label>День рождения</label>
              <DateInput
                className="input"
                type="date"
                value={me.birthDate ?? ''}
                onChange={(e) => setMe({ ...me, birthDate: e.target.value })}
                title="Показывается коллегам в разделе «Новости» — днём и месяцем, без года"
              />
            </div>
            {/* #5166: сообщения коллег на другом языке — переводом, оригинал по нажатию */}
            <div className="field">
              <label>Мой язык</label>
              <OptionSelect className="input" value={String(me.uiPrefs?.lang ?? 'ru')} onChange={(e) => void saveLang({ lang: e.target.value })}>
                {LANG_OPTIONS.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </OptionSelect>
              <label className="notify-row" style={{ cursor: 'pointer', marginTop: 6 }}>
                <input type="checkbox" checked={!!me.uiPrefs?.translateChats} onChange={(e) => void saveLang({ translateChats: e.target.checked })} />
                <span>
                  Переводить сообщения коллег на мой язык
                  <span className="dim" style={{ display: 'block', fontSize: 12 }}>
                    Сообщения на другом языке покажутся переводом, оригинал — по нажатию. {en('Нужна нейросеть компании:', 'Your company needs an AI connection:')} {/* #5431 п. 4: прямая ссылка, а не путь словами */}{/* #5494 п. 4: раздел открыт только владельцу — остальным говорим, к кому идти */}{me.role === 'owner' ? <button type="button" className="link-btn" onClick={openAiKeys}>Настройки → Интеграции</button> : 'её подключает владелец компании'}.
                  </span>
                </span>
              </label>
            </div>
            <div className="field">
              <label>Часовой пояс</label>
              {/* Выбор из списка, а не свободный ввод: опечатка в «Europe/Moskow» тихо
                  ломала бы сроки и напоминания, и человек не понял бы почему. */}
              {/* #5431 п. 2: поиск по городу, «Определить автоматически», пояса России и СНГ сверху */}
              <TimezonePicker value={me.timezone ?? ''} onChange={(tz) => setMe({ ...me, timezone: tz })} />
            </div>
            {/* Порог «зависшего» — настройка того, кто смотрит «Пульс команды».
                Рядовому сотруднику этот экран не показывается, поэтому и поле ему не нужно. */}
            {(me.role === 'owner' || me.role === 'manager') && (
              <div className="field">
                <label>Через сколько часов считать задачу зависшей на проверке</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={168}
                  placeholder="24 — по умолчанию"
                  value={me.radarStuckHours ?? ''}
                  onChange={(e) => setMe({ ...me, radarStuckHours: e.target.value === '' ? null : Number(e.target.value) })}
                />
                <span className="dim" style={{ fontSize: 12 }}>
                  Столько задача может простоять на проверке, прежде чем попадёт в «Узкие места»
                  на «Пульсе команды». Пусто — сутки.
                </span>
              </div>
            )}

            <label className="notify-row" title="Если время уже занято, коллега не сможет назначить вам встречу на него">
              <input
                type="checkbox"
                checked={me.calendarBlockOverlap !== false}
                onChange={() => setMe({ ...me, calendarBlockOverlap: me.calendarBlockOverlap === false })}
              />
              Не ставить мне встречи на занятое время
            </label>

            {/* #5431 п. 8: на телефоне «Сохранить» закреплена внизу экрана (pnl-save-sticky в mobile.css) */}
            <button className="ui-btn ui-btn-primary ui-btn-md pnl-save-sticky" style={{ width: '100%', opacity: profileSave === 'saving' ? 0.6 : undefined }}
              onClick={saveProfile} disabled={profileSave === 'saving'} aria-busy={profileSave === 'saving'}>
              {profileSave === 'saving' ? 'Сохраняю…' : profileSave === 'saved' ? <><Icon name="check" size={15} /> Сохранено</> : 'Сохранить'}
            </button>

            <div className="drawer-section">
              <div className="drawer-section-title">Письма на почту</div>
              <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>
                Приходят на {me.email ?? 'вашу почту'} — по задачам, где вы исполнитель или постановщик.
                О собственных действиях писем нет.
              </div>
              {mailPrefs.filter((p) => !TG_KEYS.includes(p.eventKey)).map((p) => (
                <label key={p.eventKey} className="notify-row" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={(e) => setMailPref(p.eventKey, e.target.checked)}
                  />
                  <span>{p.title}</span>
                </label>
              ))}
            </div>

            {/* #5413 п. 2: в EN Telegram не предлагаем */}
            {!IS_EN && <div className="drawer-section">
              <div className="drawer-section-title">
                Telegram {tgLinked === true && <span className="ui-badge ui-badge-neutral pnl-good">привязан</span>}
              </div>
              <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>
                {tgLinked
                  ? 'Бот пишет вам в личный чат: те же уведомления, что и на почту, плюс задачи из пересланных сообщений и голосовых и ежедневные отчёты (/daily). Переписку видите только вы.'
                  : 'Привяжите Telegram, чтобы ставить задачи пересылкой и голосом, сдавать ежедневный отчёт боту и получать уведомления в чат, не дожидаясь письма.'}
              </div>
              {/* #4779, п. 3.3 */}

              {/* Дубль уведомлений и личные сообщения — свойство канала, поэтому переключатели
                  стоят здесь, рядом с привязкой, а не в списке поводов для письма.
                  Писем о переписке нет вовсе: это был бы спам на каждое «ок». */}
              {tgLinked && mailPrefs.filter((p) => TG_KEYS.includes(p.eventKey)).map((p) => (
                <label key={p.eventKey} className="notify-row" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={(e) => setMailPref(p.eventKey, e.target.checked)}
                  />
                  <span>{p.title}</span>
                </label>
              ))}

              <div className="tg-actions">
                {!tgLinked && <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={linkTelegram}>Получить код привязки</button>}
                {/* Ссылка на сам чат: с кодом на руках человек иначе ищет бота поиском
                    по имени и натыкается на чужих похожих. */}
                {tgBotUrl && (
                  <a className="ui-btn ui-btn-outline ui-btn-sm" href={(!tgLinked && tgStartUrl) || tgBotUrl} target="_blank" rel="noreferrer">
                    <Icon name="link" size={14} /> {tgLinked ? 'Открыть чат с ботом' : tgStartUrl ? 'Открыть бота и привязать' : 'Открыть бота'}
                  </a>
                )}
                {tgLinked && <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={unlinkTelegram}>Отвязать Telegram</button>}
              </div>
              {tgCode && !tgLinked && (
                <div className="dim" style={{ marginTop: 6 }}>
                  {tgStartUrl
                    ? <>Нажмите «Открыть бота и привязать», в Telegram — «Запустить»: код <b>{tgCode}</b> передастся сам. Или отправьте этот код боту сообщением.</>
                    : <>Код: <b>{tgCode}</b> — откройте бота и отправьте ему этот код сообщением.</>}
                </div>
              )}
            </div>}
            {!isNativeShell() && <AppQr />}
          </>
        )}

        {tab === 'security' && (
          <>
            <div className="drawer-section-title">Смена пароля</div>
            <div className="field"><label>Текущий пароль</label><input className="input" type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></div>
            <div className="field"><label>Новый пароль</label><input className="input" type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></div>
            <button className="ui-btn ui-btn-primary ui-btn-md" style={{ width: '100%' }} onClick={changePw}>Сменить пароль</button>

            <MfaSettings />

            {isNativeShell() && (
              <>
                <div className="drawer-section-title" style={{ marginTop: 18 }}>Блокировка приложения</div>
                <div className="field">
                  <label>Просить Face ID / отпечаток</label>
                  <OptionSelect
                    className="input"
                    value={lockPolicy}
                    onChange={(e) => { const v = e.target.value as LockPolicy; setLockPolicy(v); writeLockPolicy(v); }}
                  >
                    {LOCK_POLICIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                  </OptionSelect>
                  <span className="dim" style={{ fontSize: 12 }}>
                    Свернули приложение и вернулись позже — оно попросит подтвердить, что это вы. Содержимое в переключателе
                    приложений скрыто всегда.
                  </span>
                </div>
              </>
            )}

            <div className="drawer-section-title" style={{ marginTop: 18 }}>Устройства и сессии</div>
            <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={async () => { await api.revokeOtherSessions(); loadSessions(); }}>Выйти на других устройствах</button>
            <SessionsList sessions={sessions} onRevoke={async (id) => { await api.revokeSession(id); loadSessions(); }} />
          </>
        )}

        {tab === 'availability' && (
          <>
            <div className="drawer-grid2">
              <OptionSelect className="input" value={newAv.kind} onChange={(e) => setNewAv({ ...newAv, kind: e.target.value })}>
                <option value="vacation">отпуск</option><option value="sick">больничный</option><option value="other">другое</option>
              </OptionSelect>
              <div />
              <DatePicker value={newAv.fromDate} onChange={(v) => setNewAv({ ...newAv, fromDate: v })} placeholder={en('с какого числа', 'start date')} />
              <DatePicker value={newAv.toDate} onChange={(v) => setNewAv({ ...newAv, toDate: v })} placeholder={en('по какое число', 'end date')} />
            </div>
            <button className="ui-btn ui-btn-primary ui-btn-sm" style={{ width: '100%', marginTop: 8 }} onClick={addAv}>Добавить</button>
            {av.map((a) => (
              <div key={a.id} className="team-row team-head">
                <span>{a.kind}: {a.from_date?.slice(0, 10)} — {a.to_date?.slice(0, 10)}</span>
                <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={async () => { await api.removeMyAvailability(a.id); loadAv(); }} title="Убрать"><Icon name="close" size={13} /></button>
              </div>
            ))}
            <div className="dim" style={{ marginTop: 10 }}>Недельная ёмкость: {me.weeklyCapacityHours} ч</div>
          </>
        )}

        {tab === 'notify' && (
          <>
            {/* #4807 §6.5, п. 6 */}
            <NotifyChannels />
            <InboxPrefs />
            {/* #5176 п. 22 */}
            <LoopsPrefs />
            <div className="drawer-section-title">Письма</div>
            {NOTIFY_KEYS.map(([k, label]) => (
              <label key={k} className="notify-row">
                <input type="checkbox" checked={!!me.notifyPrefs?.[k]} onChange={() => toggleNotify(k)} />
                {label}
              </label>
            ))}

            {!isNativeShell() && (
              <>
                <div className="drawer-section-title" style={{ marginTop: 18 }}>Уведомления в этом браузере</div>
                <label className="notify-row">
                  <input type="checkbox" checked={dmPush} onChange={() => void toggleDmPush()} />
                  Уведомление о личном сообщении, когда QEVO открыт в другой вкладке
                </label>
                {pushNote && <div className="error-text" style={{ fontSize: 12 }}>{pushNote}</div>}
              </>
            )}
            <label className="notify-row">
              <input type="checkbox" checked={askConflict} onChange={() => { setAskOnConflict(!askConflict); setAskConflictState(!askConflict); }} />
              Спрашивать, какой вариант оставить, если задачу одновременно изменил кто-то ещё
            </label>
            <div className="dim" style={{ fontSize: 12 }}>
              Выключено — сохраняется ваш вариант, без окна «Задачу уже изменили».
            </div>

            {/* Звук — свойство места, а не человека: в опенспейсе его выключают,
                дома на том же аккаунте оставляют. Поэтому настройка на устройстве. */}
            <div className="drawer-section-title" style={{ marginTop: 18 }}>Звук на этом устройстве</div>
            <label className="notify-row">
              <input type="checkbox" checked={sound.messages} onChange={() => toggleSound('messages')} />
              Сигнал о новом сообщении
              <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={(e) => { e.preventDefault(); previewSound('messages'); }}>
                Послушать
              </button>
            </label>
            <label className="notify-row">
              <input type="checkbox" checked={sound.calls} onChange={() => toggleSound('calls')} />
              Звонок при входящем вызове
              <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={(e) => { e.preventDefault(); previewSound('calls'); }}>
                Послушать
              </button>
            </label>
            <label className="notify-row">
              <input type="checkbox" checked={fxSound} onChange={() => { setEffectSound(!fxSound); setFxSound(!fxSound); }} />
              Звуки действий: задача завершена, итоги готовы, фокус окончен
              <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={(e) => { e.preventDefault(); feedback('task.completed', { el: e.currentTarget }); }}>
                Послушать
              </button>
            </label>
            <div className="dim" style={{ fontSize: 12 }}>
              Пока включён режим «Не беспокоить», звуков нет вовсе — ни сигналов, ни звонка.
            </div>

            {/* Остальные эффекты — свойство человека, а не места: одинаковы на всех его устройствах */}
            <div className="drawer-section-title" style={{ marginTop: 18 }}>Эффекты интерфейса</div>
            <label className="notify-row">
              <input type="checkbox" checked={fx.minimal} onChange={() => toggleFx('minimal')} />
              Минимальные эффекты — без звуков, вибрации, свечения и праздничных анимаций
            </label>
            <label className="notify-row">
              <input type="checkbox" checked={fx.haptics} disabled={fx.minimal} onChange={() => toggleFx('haptics')} />
              Вибрация на телефоне
            </label>
            <label className="notify-row">
              <input type="checkbox" checked={fx.ai} disabled={fx.minimal} onChange={() => toggleFx('ai')} />
              Подсветка, когда ИИ закончил работу
            </label>
            <label className="notify-row">
              <input type="checkbox" checked={fx.celebration} disabled={fx.minimal} onChange={() => toggleFx('celebration')} />
              Праздничные эффекты: «спасибо», вехи, закрытый день
            </label>
          </>
        )}
        </div>
      </div>
    </div>
  );
}

const EMPTY_FORM = { name: '', instruction: '', model: '', isShared: false };

/** Библиотека промптов агента: свои + общие командные; создать/редактировать/удалить; наработка со счётчиком. */
function PromptsLibrary() {
  const [list, setList] = useState<any[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [editId, setEditId] = useState<string | null>(null); // null = не редактируем/создаём новый
  const [open, setOpen] = useState(false); // форма создания раскрыта
  const [form, setForm] = useState<{ name: string; instruction: string; model: string; isShared: boolean }>(EMPTY_FORM);
  const [msg, setMsg] = useState('');
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 3000); };

  const reload = () => api.agentPrompts().then(setList).catch(() => undefined);
  useEffect(() => { reload(); api.agentModels().then(setModels).catch(() => undefined); }, []);

  const startNew = () => { setEditId(null); setForm(EMPTY_FORM); setOpen(true); };
  const startEdit = (p: any) => { setEditId(p.id); setForm({ name: p.name, instruction: p.instruction, model: p.model ?? '', isShared: !!p.is_shared }); setOpen(true); };
  const cancel = () => { setOpen(false); setEditId(null); setForm(EMPTY_FORM); };

  const save = async () => {
    if (!form.name.trim() || !form.instruction.trim()) return flash('Заполните название и текст промпта');
    const body = { name: form.name.trim(), instruction: form.instruction.trim(), model: form.model || undefined, isShared: form.isShared };
    try {
      if (editId) await api.agentPromptUpdate(editId, body);
      else await api.agentPromptCreate(body);
      flash(editId ? 'Сохранено' : 'Промпт создан'); cancel(); reload();
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  const duplicate = (p: any) => { setEditId(null); setForm({ name: `${p.name} (копия)`, instruction: p.instruction, model: p.model ?? '', isShared: false }); setOpen(true); };
  const del = async (p: any) => {
    if (!(await confirmAction({ title: `Удалить промпт «${p.name}»?`, danger: true }))) return;
    try { await api.agentPromptDelete(p.id); reload(); } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  return (
    <>
      <div className="dim" style={{ fontSize: 12 }}>
        Свои промпты для ИИ-агента (роль/стиль/структура) под разные задачи. Применяются в карточке задачи при «Выполнить». Личные — только ваши; общие — видны всей команде.
      </div>
      <div className="panel-toolbar">
        <div className="drawer-section-title" style={{ margin: 0 }}>Промпты ({list.length})</div>
        {!open && <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={startNew}>＋ Новый промпт</button>}
      </div>
      {msg && <div className="dim">{msg}</div>}

      {open && (
        <div className="add-area">
          <div className="drawer-section-title" style={{ marginTop: 2 }}>{editId ? 'Редактирование' : 'Новый промпт'}</div>
          <input className="input" placeholder="Название (напр. «Копирайтер: КП»)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <textarea className="input" rows={5} style={{ marginTop: 6 }} placeholder="Инструкция агенту: роль, тон, структура, что учесть…&#10;Напр.: Пиши дружелюбно и по делу. Структура: заголовок → оффер → выгоды → цена → призыв." value={form.instruction} onChange={(e) => setForm({ ...form, instruction: e.target.value })} />
          <div className="drawer-grid2" style={{ marginTop: 6 }}>
            <OptionSelect className="input" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} title="Модель ИИ">
              <option value="">Модель по умолчанию</option>
              {models.map((m) => <option key={m} value={m}>{m}{m.endsWith(':free') ? ' — бесплатно' : ''}</option>)}
            </OptionSelect>
            <label className="notify-row" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={form.isShared} onChange={(e) => setForm({ ...form, isShared: e.target.checked })} />
              <span>Общий (для всей команды)</span>
            </label>
          </div>
          <div className="team-rate" style={{ marginTop: 8 }}>
            <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={save}>{editId ? 'Сохранить' : 'Создать'}</button>
            <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={cancel}>Отмена</button>
          </div>
        </div>
      )}

      {list.length === 0 && !open && (
        <EmptyState compact icon="sparkles" title="Пока нет промптов"
          hint="Промпт — это заготовка задания для ИИ: «напиши коммерческое предложение», «разбери претензию клиента». Создайте первый — и он появится в карточке задачи при запуске агента." />
      )}
      {list.map((p) => (
        <div key={p.id} className="team-row" style={{ marginBottom: 8 }}>
          <div className="team-head">
            <span>
              <b>{p.name}</b>{' '}
              <span className={`ui-badge ${p.is_shared ? 'ui-badge-info' : 'ui-badge-neutral'}`}>{p.is_shared ? 'общий' : 'личный'}</span>{' '}
              {p.model && <span className="ui-badge ui-badge-neutral" title="Модель">{p.model.length > 22 ? p.model.slice(0, 22) + '…' : p.model}</span>}{' '}
              {p.usage_count > 0 && <span className="ui-badge ui-badge-neutral" title="Использований"><Icon name="refresh" size={11} /> {p.usage_count}</span>}
              {!p.mine && <span className="dim" style={{ fontSize: 11 }}> · автор: {p.author_name}</span>}
            </span>
          </div>
          <div className="dim" style={{ fontSize: 12, whiteSpace: 'pre-wrap', maxHeight: 60, overflow: 'auto', margin: '4px 0', opacity: 0.8 }}>{p.instruction.slice(0, 240)}</div>
          <div className="team-rate">
            {p.mine && <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => startEdit(p)}>Изменить</button>}
            <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => duplicate(p)}>Дублировать</button>
            {p.mine && <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => del(p)}>Удалить</button>}
          </div>
        </div>
      ))}
    </>
  );
}

/**
 * #4937: приложение на телефон — QR-код в профиле. Камерой телефона навёл — открылась
 * страница /get: на Android там файл приложения, на iPhone — как добавить QEVO на экран «Домой».
 */
function AppQr() {
  const url = `${window.location.origin}/get`;
  // #5495 п. 3: про файл для Android пишем, только если он и правда есть на странице установки
  const [apk, setApk] = useState(false);
  useEffect(() => { api.mobileRelease().then((r) => setApk(!!r.android)).catch(() => undefined); }, []);
  const svg = useMemo(() => { const q = qrcode(0, 'M'); q.addData(url); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }, [url]);
  return (
    <div className="drawer-section">
      <div className="drawer-section-title">Приложение на телефон</div>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ width: 132, height: 132, background: '#fff', borderRadius: 8, padding: 4, flex: 'none' }} role="img" aria-label="QR-код для скачивания приложения QEVO" dangerouslySetInnerHTML={{ __html: svg }} />
        <div style={{ flex: 1, minWidth: 180 }}>
          <div>{isPhone() ? 'Нажмите ссылку ниже — откроется страница скачивания. Код — чтобы показать приложение коллеге.' : 'Наведите камеру телефона на код — откроется страница скачивания.'}</div>
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{apk ? 'Android — файл приложения с нашего сервера, iPhone — QEVO на экран «Домой».' : 'QEVO открывается в браузере телефона и ставится на экран «Домой».'} Или откройте ссылку: <a href={url} target="_blank" rel="noopener noreferrer">{url.replace(/^https?:\/\//, '')}</a></div>
        </div>
      </div>
    </div>
  );
}
