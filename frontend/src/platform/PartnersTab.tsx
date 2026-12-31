import { FormEvent, useEffect, useState } from 'react';
import { fmtDate, pc, PcError } from './api';
import { RepeatMark, Repeats } from './RepeatMark';

/** #5301: регистрация по шагам (без почты — почты только в выгрузке «не дошли»). */
type Funnel = {
  id: string; tenantId: string; at: string; source: string | null; campaign: string | null; content: string | null;
  test: boolean; device: string; mails: number; stop: string;
  steps: { mailSent: boolean; verified: boolean; loggedIn: boolean; named: boolean; firstTask: boolean };
  letters?: { name: string; at: string; status: string; error: string | null; replied?: boolean }[];
  /** #5497: отметка «Ответил» / «Не писать»; autoLetters — письма А, Б и В идут сами. */
  lettersStop?: 'replied' | 'no_write' | null; autoLetters?: boolean;
  /** #5467: когда подключил Telegram-бот; номер WhatsApp или ник, оставленный для связи. */
  telegramAt?: string | null; telegramNick?: string | null; telegramName?: string | null; telegramStop?: string | null; whatsapp?: string | null;
};

interface Partner {
  code: string; name: string; active: boolean; test: boolean; createdAt: string;
  signups: number; paidCompanies: number; firstPaidAt: string | null;
}

/** Сохранить CSV из ответа сервера файлом (выгрузки идут JSON-ом: { name, csv }). */
async function download(kind: string, q: Record<string, string> = {}) {
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
  const r = await pc<{ name: string; csv: string }>('GET', `/pc/owner/exports/${kind}${qs ? `?${qs}` : ''}`);
  const url = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = r.name; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

interface Source { source: string; campaign: string | null; go: string | null; signups: number; teams: number; paid: number }

/** Неделя назад и сегодня — для отчёта по регистрациям по умолчанию. */
const iso = (d: Date) => d.toISOString().slice(0, 10);
const weekAgo = () => { const d = new Date(); d.setDate(d.getDate() - 7); return iso(d); };

/**
 * #5039 (ТЗ сайта, п. 9 и 22): партнёрские коды, расчёт с партнёрами, отчёт по
 * регистрациям и офлайн-конверсии Метрики. В выгрузках нет имён, почты и телефонов.
 */
export default function PartnersTab({ canManage }: { canManage: boolean }) {
  const [rows, setRows] = useState<Partner[] | null>(null);
  const [err, setErr] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [from, setFrom] = useState(weekAgo);
  const [to, setTo] = useState(() => iso(new Date()));
  const [busy, setBusy] = useState('');
  const fail = (e: unknown) => setErr(e instanceof PcError ? e.message : 'Не получилось');
  useEffect(() => {
    pc<Partner[]>('GET', '/pc/owner/partners').then(setRows).catch((e) => setErr(e instanceof PcError ? e.message : 'Не загрузилось'));
  }, []);

  // #5175: регистрации по источникам — за тот же период, что и выгрузки
  const [sources, setSources] = useState<Source[] | null>(null);
  useEffect(() => {
    let live = true;
    pc<Source[]>('GET', `/pc/owner/signup-sources?from=${from}&to=${to}`)
      .then((r) => { if (live) setSources(r); })
      .catch((e) => { if (live) setErr(e instanceof PcError ? e.message : 'Не загрузилось'); });
    return () => { live = false; };
  }, [from, to]);

  // #5301: путь каждой регистрации по шагам и где человек остановился
  const [funnel, setFunnel] = useState<Funnel[] | null>(null);
  const [repeats, setRepeats] = useState<Repeats>({});
  useEffect(() => { pc<Repeats>('GET', '/pc/owner/repeats').then(setRepeats).catch(() => undefined); }, []);
  useEffect(() => {
    let live = true;
    pc<Funnel[]>('GET', `/pc/owner/funnel?from=${from}&to=${to}`)
      .then((r) => { if (live) setFunnel(r); })
      .catch(() => { if (live) setFunnel([]); });
    return () => { live = false; };
  }, [from, to]);

  // #5497: «Ответил» / «Не писать» — письма А, Б и В этому человеку больше не идут
  const mark = async (f: Funnel, stop: 'replied' | 'no_write' | null) => {
    setErr('');
    try {
      await pc('POST', `/pc/owner/funnel/${f.id}/letters`, { stop });
      setFunnel((list) => list?.map((x) => (x.id === f.id ? { ...x, lettersStop: stop } : x)) ?? null);
    } catch (e) { fail(e); }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    try { setRows(await pc<Partner[]>('POST', '/pc/owner/partners', { code: code.trim(), name: name.trim() })); setCode(''); setName(''); } catch (x) { fail(x); }
  };
  const toggle = async (p: Partner) => {
    try { setRows(await pc<Partner[]>('POST', `/pc/owner/partners/${encodeURIComponent(p.code)}/active`, { active: !p.active })); } catch (x) { fail(x); }
  };
  const get = async (kind: string, q?: Record<string, string>) => {
    setBusy(kind); setErr('');
    try { await download(kind, q); } catch (x) { fail(x); } finally { setBusy(''); }
  };

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {err && <p className="pc-err" role="alert">{err}</p>}

      <h3>Партнёрские коды</h3>
      <p className="dim">Код приходит при регистрации: поле «Промокод» → ?ref= в адресе → cookie qevo_partner сайта. Клиенту партнёра — скидка 5 % на подписку 12 месяцев с первой оплаты. Партнёру — 20 % с оплат приведённых компаний в течение года; 30 % — только блогеру или каналу, который бесплатно размещает рекламу QEVO.</p>
      {!rows ? <p className="dim">Загрузка…</p> : (
        <div className="pc-table-wrap"><table className="pc-table">
          <thead><tr><th>Код</th><th>Партнёр</th><th>Регистраций</th><th>Оплатили</th><th>Первая оплата</th><th>Выдан</th><th /></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.code} className={p.active ? '' : 'dim'}>
                <td><code>{p.code}</code>{p.test ? ' · тест' : ''}</td>
                <td>{p.name}</td>
                <td>{p.signups}</td>
                <td>{p.paidCompanies}</td>
                <td>{p.firstPaidAt ? fmtDate(p.firstPaidAt) : '—'}</td>
                <td>{fmtDate(p.createdAt)}</td>
                <td>{canManage && <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void toggle(p)}>{p.active ? 'Отключить' : 'Включить'}</button>}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="dim">Кодов пока нет.</td></tr>}
          </tbody>
        </table></div>
      )}
      {canManage && (
        <form className="pc-row" style={{ flexWrap: "wrap" }} onSubmit={(e) => void add(e)}>
          <input className="pc-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="КОД (латиница, цифры, _ -)" maxLength={80} required aria-label="Код партнёра" />
          <input className="pc-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Партнёр" maxLength={160} required aria-label="Партнёр" />
          <button type="submit" className="pc-btn">Добавить код</button>
        </form>
      )}

      <h3>Регистрации и выгрузки</h3>
      <div className="pc-row" style={{ flexWrap: "wrap" }}>
        <label>с <input className="pc-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>по <input className="pc-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {!sources ? <p className="dim">Загрузка…</p> : (
        <div className="pc-table-wrap"><table className="pc-table">
          <thead><tr><th>utm_source</th><th>utm_campaign</th><th>qv_go</th><th>Регистраций</th><th>Назвали пространство</th><th>Оплатили</th></tr></thead>
          <tbody>
            {sources.map((s) => (
              <tr key={`${s.source}|${s.campaign}|${s.go}`}><td>{s.source}</td><td>{s.campaign ?? '—'}</td><td>{s.go ?? '—'}</td><td>{s.signups}</td><td>{s.teams}</td><td>{s.paid}</td></tr>
            ))}
            {!sources.length && <tr><td colSpan={6} className="dim">За период регистраций нет.</td></tr>}
          </tbody>
        </table></div>
      )}
      <h3>Путь регистраций: где остановились</h3>
      <TgInvite canManage={canManage} />
      <CompanyReferral canManage={canManage} />
      {!funnel ? <p className="dim">Загрузка…</p> : (
        <div className="pc-table-wrap"><table className="pc-table">
          <thead><tr><th>ID</th><th>Простр.</th><th>Дата</th><th>Источник</th><th>Устройство</th><th>Письмо</th><th>Письма</th><th>Почта подтв.</th><th>Вошёл</th><th>Пространство</th><th>Первая задача</th><th>Telegram</th><th>WhatsApp</th><th>Остановился</th></tr></thead>
          <tbody>
            {funnel.map((f) => {
              const m = (b: boolean) => (b ? '✓' : '—');
              return (
                <tr key={f.id} style={f.test ? { opacity: 0.55 } : undefined} title={f.test ? 'Тестовая регистрация' : undefined}>
                  <td>{f.id}</td><td>#{f.tenantId}{repeats[f.tenantId] && <div title="Что совпало — во вкладке «Компании»"><RepeatMark list={repeats[f.tenantId]} /></div>}</td><td>{f.at}</td>
                  <td>{[f.source, f.campaign].filter(Boolean).join(' / ') || '—'}</td><td>{f.device}</td>
                  <td>{f.steps.mailSent ? `✓${f.mails > 1 ? ` ×${f.mails}` : ''}` : '—'}</td>
                  {/* #5443 п. 6: какие письма ушли, когда, ошибка отправки */}
                  <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{(f.letters ?? []).length ? (f.letters ?? []).map((l, i) => (
                    <div key={i} title={l.error ?? undefined} style={l.status === 'error' ? { color: 'var(--danger)' } : undefined}>
                      {l.name}{l.status === 'missing' ? <span className="dim"> · не ушло: {l.error}</span> : ` · ${l.at}`}{l.status === 'error' ? ' · ошибка' : l.status === 'pending' || l.status === 'sending' ? ' · в очереди' : ''}{l.replied ? ' · ответил' : ''}
                    </div>)) : '—'}
                    {f.lettersStop ? (
                      <div className="pc-row" style={{ gap: 6 }}><b>{f.lettersStop === 'replied' ? 'Ответил' : 'Не писать'}</b>
                        <button type="button" className="pc-btn pc-btn-ghost" disabled={!canManage} onClick={() => void mark(f, null)}>Снять</button></div>
                    ) : (
                      <div className="pc-row" style={{ gap: 6 }}>
                        <button type="button" className="pc-btn pc-btn-ghost" title="Человек ответил: письма А, Б и В больше не придут" disabled={!canManage} onClick={() => void mark(f, 'replied')}>Ответил</button>
                        <button type="button" className="pc-btn pc-btn-ghost" title="Письма А, Б и В больше не придут" disabled={!canManage} onClick={() => void mark(f, 'no_write')}>Не писать</button></div>
                    )}
                    {f.autoLetters === false && !f.lettersStop && <div className="dim">пишем вручную</div>}</td>
                  <td>{m(f.steps.verified)}</td><td>{m(f.steps.loggedIn)}</td>
                  <td>{m(f.steps.named)}</td><td>{m(f.steps.firstTask)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{f.telegramAt ? `✓ ${f.telegramAt}` : '—'}
                    {f.telegramAt && f.telegramNick && <div><a href={`https://t.me/${f.telegramNick}`} target="_blank" rel="noreferrer">@{f.telegramNick}</a>{f.telegramName && <span className="dim"> {f.telegramName}</span>}</div>}
                    {f.telegramAt && f.telegramNick === null && <div className="dim">ника нет{f.telegramName ? `, ${f.telegramName}` : ''}</div>}{f.telegramStop && <div className="dim">{f.telegramStop}</div>}</td>
                  <td>{f.whatsapp ?? '—'}</td>
                  <td><b>{f.stop}</b></td>
                </tr>
              );
            })}
            {!funnel.length && <tr><td colSpan={14} className="dim">За период регистраций нет.</td></tr>}
          </tbody>
        </table></div>
      )}
      <div className="pc-row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="pc-btn pc-btn-ghost" disabled={!!busy} onClick={() => void get('stuck', { from, to })}>Не дошли до пространства (CSV для Excel, с почтами)</button>
        <button type="button" className="pc-btn pc-btn-ghost" disabled={!!busy} onClick={() => void get('signups', { from, to })}>Регистрации за период (CSV)</button>
        <button type="button" className="pc-btn pc-btn-ghost" disabled={!!busy} onClick={() => void get('sources', { from, to })}>По источникам (CSV)</button>
        <button type="button" className="pc-btn pc-btn-ghost" disabled={!!busy} onClick={() => void get('partner-payments', { from, to })}>Оплаты клиентов партнёров (CSV)</button>
        <button type="button" className="pc-btn pc-btn-ghost" disabled={!!busy} onClick={() => void get('partners')}>Итоги по партнёрам (CSV)</button>
        <button type="button" className="pc-btn pc-btn-ghost" disabled={!!busy} onClick={() => void get('offline-conversions', { days: '1' })}>Офлайн-конверсии Метрики за сутки (CSV)</button>
      </div>
      <p className="dim">Регистрации: ID, дата, UTM, домен источника, код партнёра, создано ли пространство, сколько приглашений, есть ли первая задача. Офлайн-конверсии за сутки — ClientId, Target (registration_complete), DateTime: регистрации, где дали согласие на Метрику; без ClientID в файл не попадают. По yclid регистрации уходят в Метрику 113818325 сами раз в час, когда в «Ключах» задан токен Метрики.</p>
    </section>
  );
}

/** #5740: приглашение в Telegram-бота — письмо на второй день и окно тем, кто без первой задачи. */
function TgInvite({ canManage }: { canManage: boolean }) {
  const [s, setS] = useState<{ on: boolean; waiting: number } | null>(null);
  useEffect(() => { pc<{ on: boolean; waiting: number }>('GET', '/pc/owner/tg-invite').then(setS).catch(() => undefined); }, []);
  if (!s) return null;
  const flip = async () => {
    if (!s.on && !window.confirm(`Включить? Письмо «Подключите Telegram» получат и те, кто уже зарегистрирован и не подключил бота: ${s.waiting}.`)) return;
    setS(await pc<{ on: boolean; waiting: number }>('POST', '/pc/owner/tg-invite', { on: !s.on }).catch(() => s));
  };
  return (
    <div className="pc-row" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <span>Приглашение подключить Telegram: <b>{s.on ? 'включено' : 'выключено'}</b>. Ещё не звали: {s.waiting}.</span>
      {canManage && <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void flip()}>{s.on ? 'Выключить' : 'Включить'}</button>}
    </div>
  );
}

/** #5755: «Приведите другую компанию — +1 месяц» вместо «6 коллег». Запуск — здесь, в один день с сайтом. */
function CompanyReferral({ canManage }: { canManage: boolean }) {
  const [s, setS] = useState<{ on: boolean; at: string | null; granted: number } | null>(null);
  useEffect(() => { pc<{ on: boolean; at: string | null; granted: number }>('GET', '/pc/owner/company-referral').then(setS).catch(() => undefined); }, []);
  if (!s) return null;
  const flip = async () => {
    const ask = s.on
      ? 'Выключить? Вернётся блок «Пригласите 6 коллег», новые месяцы за компании начисляться не будут. Ответы в «Базе знаний для всех» верните кнопкой отката.'
      : 'Запустить? У всех владельцев и руководителей блок про 6 коллег сменится на «Приведите другую компанию», ответы бота и справка поменяются сразу, новых месяцев за 6 коллег не будет. Страница акции на сайте должна поменяться в тот же день.';
    if (!window.confirm(ask)) return;
    setS(await pc<{ on: boolean; at: string | null; granted: number }>('POST', '/pc/owner/company-referral', { on: !s.on }).catch(() => s));
  };
  return (
    <div className="pc-row" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <span>Акция «Приведите другую компанию — +1 месяц»: <b>{s.on ? `запущена${s.at ? ` с ${new Date(s.at).toLocaleDateString('ru-RU')}` : ''}` : 'не запущена, видна только в тестовых пространствах'}</b>. Начислено месяцев: {s.granted}.</span>
      {canManage && <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void flip()}>{s.on ? 'Выключить' : 'Запустить'}</button>}
    </div>
  );
}
