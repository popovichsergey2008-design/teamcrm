import { TimeField } from '../../components/TimeField';
import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Dialog } from '../../components/ui/dialog';
import { api, ApiError } from '../../lib/api';
import { connectGoogle, useGoogleReady } from '../../lib/google';
import { toastSaved } from '../../lib/notifications';
import { clock, isRuBuild } from '../../lib/region';

const RU = isRuBuild();
import { tzHuman } from '../../lib/timezones';
import { calApi, CalPrefs, WeekAssistant } from './cal-api';

/** #5494 п. 3: названия — из общего списка, чтобы «Бишкек» писался везде одинаково. */
const ZONES: [string, string][] = ['Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk',
  'Asia/Novosibirsk', 'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok',
  'Asia/Magadan', 'Asia/Kamchatka', 'Europe/Minsk', 'Asia/Almaty', 'Asia/Tashkent',
  'Asia/Bishkek', 'Europe/Kyiv'].map((z) => [z, tzHuman(z)]);
/** #5341 п. 2 / #5347: за рубежом — мировые пояса, а не российские; смещение считаем на сегодня. */
const EN_ZONE_IDS = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage',
  'Pacific/Honolulu', 'America/Toronto', 'America/Sao_Paulo', 'Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Europe/Berlin',
  'Europe/Paris', 'Europe/Madrid', 'Europe/Amsterdam', 'Europe/Warsaw', 'Europe/Kyiv', 'Europe/Istanbul', 'Asia/Dubai', 'Asia/Kolkata',
  'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney'];
function offsetOf(tz: string): string {
  try {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName');
    return (p?.value ?? 'GMT').replace('GMT', 'UTC') || 'UTC';
  } catch { return 'UTC'; }
}
const EN_ZONES: [string, string][] = EN_ZONE_IDS.map((z) => [z, `${z.split('/').pop()!.replace(/_/g, ' ')} (${offsetOf(z)})`]);
const zoneList = (): [string, string][] => (RU ? ZONES : EN_ZONES);
const zoneName = (tz: string) => zoneList().find(([z]) => z === tz)?.[1] ?? (RU ? tzHuman(tz) : `${tz.split('/').pop()!.replace(/_/g, ' ')} (${offsetOf(tz)})`);

/** Рабочие часы, обед и пояс одной строкой — «изменить» раскрывает поля на месте. */
export function HoursLine({ prefs, onSaved }: { prefs: CalPrefs; onSaved: (p: CalPrefs) => void }) {
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ workStart: prefs.workStart, workEnd: prefs.workEnd, lunchStart: prefs.lunchStart ?? '', lunchEnd: prefs.lunchEnd ?? '', timeZone: prefs.timeZone });
  const [err, setErr] = useState('');
  const save = async () => {
    setErr('');
    try {
      onSaved(await calApi.savePrefs({ workStart: f.workStart, workEnd: f.workEnd, lunchStart: f.lunchStart || null, lunchEnd: f.lunchEnd || null, timeZone: f.timeZone }));
      setEdit(false);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); }
  };
  if (!edit) {
    return (
      <div className="cal-hours-line dim">
        Рабочие часы: <b>{clock(prefs.workStart)}–{clock(prefs.workEnd)}</b>{prefs.lunchStart && prefs.lunchEnd ? <>, обед <b>{clock(prefs.lunchStart)}–{clock(prefs.lunchEnd)}</b></> : ', обед не указан'}
        {' · '}<button type="button" className="cal-link" onClick={() => setEdit(true)}>изменить</button>{' · '}часовой пояс {zoneName(prefs.timeZone)}
      </div>
    );
  }
  const t = (k: keyof typeof f) => (
    <TimeField value={f[k]} onChange={(v) => setF({ ...f, [k]: v })} ariaLabel={k} />
  );
  return (
    <div className="cal-hours-edit">
      <span>Работаю {t('workStart')}–{t('workEnd')}</span>
      <span>обед {t('lunchStart')}–{t('lunchEnd')}</span>
      <select className="ui-input" value={f.timeZone} onChange={(e) => setF({ ...f, timeZone: e.target.value })} aria-label="Часовой пояс">
        {(zoneList().some(([z]) => z === f.timeZone) ? zoneList() : [[f.timeZone, zoneName(f.timeZone)] as [string, string], ...zoneList()]).map(([z, n]) => <option key={z} value={z}>{n}</option>)}
      </select>
      <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => void save()}>Сохранить</button>
      <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setEdit(false)}>Отмена</button>
      {err && <span className="cal-phrase-err">{err}</span>}
    </div>
  );
}

/** Яндекс по CalDAV: логин и пароль приложения. */
function YandexDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await calApi.connectYandex(login.trim(), password.trim());
      toastSaved('Яндекс Календарь подключён', r.calendar ?? '');
      onDone();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось подключить'); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="md" title="Яндекс Календарь"
      description="Встречи QEVO появятся в Яндексе, события Яндекса — в QEVO. При отключении всё, что положил QEVO, удалится.">
      <ol className="cal-steps">
        <li>Откройте <a href="https://id.yandex.ru/security/app-passwords" target="_blank" rel="noreferrer">id.yandex.ru → Безопасность → Пароли приложений</a>.</li>
        <li>Создайте пароль для «Календарь CalDAV» и скопируйте его.</li>
        <li>Вставьте сюда логин Яндекса и этот пароль.</li>
      </ol>
      <input className="ui-input" placeholder="логин или почта Яндекса" value={login} onChange={(e) => setLogin(e.target.value)} aria-label="Логин Яндекса" />
      <input className="ui-input" type="password" placeholder="пароль приложения" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Пароль приложения" />
      {err && <div className="tv2-callout tv2-callout-danger" role="alert">{err}</div>}
      <div className="cal-dialog-actions">
        <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy || !login || !password} onClick={() => void go()}>{busy ? 'Подключаю…' : 'Подключить'}</button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose}>Отмена</button>
      </div>
    </Dialog>
  );
}

/** Outlook: наш календарь — подпиской в Outlook, их календарь — опубликованной ссылкой ICS. */
function OutlookDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [feed, setFeed] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { api.calendarExportLink().then((l) => setFeed(l.url)).catch(() => setFeed(null)); }, []);
  const add = async () => {
    setBusy(true); setErr('');
    try { await api.calendarAddImport(url.trim(), 'Outlook'); toastSaved('Outlook подключён', 'события Outlook видны в QEVO'); onDone(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось подключить'); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="md" title="Outlook"
      description="Две ссылки: встречи QEVO — в Outlook, события Outlook — в QEVO. Отключение — удалить ссылку, служебных событий не остаётся.">
      <div className="cal-tt-label">1. Встречи QEVO → Outlook</div>
      {feed ? (
        <a className="ui-btn ui-btn-outline ui-btn-sm" target="_blank" rel="noreferrer"
          href={`https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(feed)}&name=${encodeURIComponent('QEVO')}`}>
          <Icon name="link" size={14} /> Добавить календарь QEVO в Outlook
        </a>
      ) : <div className="dim cal-small">Готовлю ссылку…</div>}
      <div className="cal-tt-label">2. События Outlook → QEVO</div>
      <div className="dim cal-small">Outlook → Параметры → Календарь → Общие календари → Опубликовать календарь → скопируйте ссылку ICS.</div>
      <input className="ui-input" placeholder="https://outlook.office365.com/owa/calendar/…/calendar.ics" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Ссылка ICS из Outlook" />
      {err && <div className="tv2-callout tv2-callout-danger" role="alert">{err}</div>}
      <div className="cal-dialog-actions">
        <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy || !/^https?:\/\//.test(url.trim())} onClick={() => void add()}>{busy ? 'Подключаю…' : 'Подключить'}</button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose}>Готово</button>
      </div>
    </Dialog>
  );
}

export type Provider = 'google' | 'yandex' | 'outlook';

/** Кнопки подключения и их окна — общие для первого входа и строки в шапке недели. */
export function useConnect(onConnected: () => void) {
  const [open, setOpen] = useState<Provider | null>(null);
  const start = (p: Provider) => {
    if (p === 'google') {
      void connectGoogle('calendar', '/calendar?connected=google')
        .catch((e) => toastSaved('Google не открылся', e instanceof ApiError ? e.message : 'Попробуйте ещё раз'));
      return;
    }
    setOpen(p);
  };
  const done = () => { setOpen(null); onConnected(); };
  const dialogs = open === 'yandex' ? <YandexDialog onClose={() => setOpen(null)} onDone={done} />
    : open === 'outlook' ? <OutlookDialog onClose={() => setOpen(null)} onDone={done} /> : null;
  return { start, dialogs };
}

/**
 * Первый вход (#4892, п. 1): «Подключите календарь — Qevo покажет, куда уходит ваше
 * время». Google, Яндекс, Outlook, «Пропустить»; рабочие часы и обед — одной строкой.
 * После подключения — карточка недели: часы встреч, накладки, встречи подряд, окна
 * для фокуса; «Исправить за 1 минуту» ведёт к подсказкам ассистента.
 */
export function FirstRun({ prefs, week, onPrefs, onSkip, onConnected, onFix }: {
  prefs: CalPrefs; week: WeekAssistant | null;
  onPrefs: (p: CalPrefs) => void; onSkip: () => void; onConnected: () => void; onFix: () => void;
}) {
  const { start, dialogs } = useConnect(onConnected);
  const googleOn = useGoogleReady();
  const showInsight = prefs.connected.any && week;
  return (
    <section className="cal-first">
      <div className="cal-first-main">
        <div className="cal-first-kicker">Календарь · первый вход</div>
        <h2 className="cal-first-title">Подключите календарь — Qevo покажет, куда уходит ваше время</h2>
        <div className="cal-first-btns">
          {googleOn && <button type="button" className={`ui-btn ui-btn-sm ${prefs.connected.google ? 'ui-btn-outline' : 'ui-btn-primary'}`} onClick={() => start('google')}>
            {prefs.connected.google ? '✓ ' : ''}Google Календарь
          </button>}
          {/* #5259 п. 3: за рубежом — Google и Outlook, Яндекс последним и не выделенным */}
          {!RU && <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => start('outlook')}>Outlook</button>}
          {/* #5347: за рубежом Яндекса нет — только если уже подключён */}
          {(RU || prefs.connected.yandex) && (
          <button type="button" className={`ui-btn ui-btn-sm ${prefs.connected.yandex || !RU ? 'ui-btn-outline' : 'ui-btn-primary'}`} onClick={() => start('yandex')}>
            {prefs.connected.yandex ? '✓ ' : ''}Яндекс Календарь
          </button>
          )}
          {RU && <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => start('outlook')}>Outlook</button>}
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onSkip}>{prefs.connected.any ? 'Готово' : 'Пропустить'}</button>
        </div>
        <HoursLine prefs={prefs} onSaved={onPrefs} />
      </div>
      {showInsight && <InsightCard week={week!} onFix={onFix} />}
      {dialogs}
    </section>
  );
}

export function InsightCard({ week, onFix }: { week: WeekAssistant; onFix: () => void }) {
  return (
    <div className="cal-insight">
      <div className="cal-first-kicker ok">Ваша неделя</div>
      <div className="cal-insight-head">Ваша неделя: {week.insight.meetingText}</div>
      <div className="cal-insight-row"><span>Накладки</span><b className={week.insight.overlaps ? 'bad' : ''}>{week.insight.overlaps}</b></div>
      <div className="cal-insight-row"><span>Встречи подряд без перерыва</span><b className={week.insight.backToBack ? 'warn' : ''}>{week.insight.backToBack} {week.insight.backToBack % 10 >= 2 && week.insight.backToBack % 10 <= 4 ? 'раза' : 'раз'}</b></div>
      <div className="cal-insight-row"><span>Окна для фокуса 2 ч+</span><b className="ok">{week.insight.focusWindows}</b></div>
      <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={onFix}>Исправить за 1 минуту</button>
    </div>
  );
}
