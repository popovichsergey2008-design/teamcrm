import { FormEvent, useCallback, useEffect, useState } from 'react';
import { fmtDate, fmtNum, pc, PcError } from './api';

type Purpose = 'bot' | 'loops' | 'meetings' | 'checks' | 'other';
interface Provider {
  id: string; title: string; perDayUsd: number; daysLeft: number | null; priced: boolean; auto: boolean;
  balance: { usd: number; source: 'provider' | 'manual'; at: string; stale: boolean } | null;
}
interface View {
  checks: { limitUsd: number; spentUsd: number };
  providers: Provider[];
  days: { day: string; providers: { id: string; title: string; usd: number; calls: number; tokens: number; by: Record<Purpose, number> }[] }[];
  alerts: { title: string; kind: 'low' | 'empty' | 'unknown'; created_at: string; closed_at: string | null; recipients: string[] }[];
}
const COLS: [Purpose, string][] = [['bot', 'Ответы бота'], ['loops', 'Фоновый помощник'], ['meetings', 'Созвоны'], ['checks', 'Проверки'], ['other', 'Остальное']];
const ALERT = { low: 'Осталось меньше чем на два дня', empty: 'Деньги кончились', unknown: 'Не удаётся узнать остаток' };
const usd = (v: number) => (v > 0 && v < 0.01 ? '< $0.01' : `$${v.toFixed(2)}`);
const dayRu = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
const errText = (e: unknown, fallback: string) => (e instanceof PcError ? e.message : fallback);

/** #5618: деньги у поставщиков ИИ — остаток, расход за день и на что, предел проверок, предупреждения. */
export default function SpendPane({ canManage }: { canManage: boolean }) {
  const [v, setV] = useState<View | null>(null);
  const [day, setDay] = useState('');
  const [limit, setLimit] = useState('');
  const [left, setLeft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(() => pc<View>('GET', '/pc/owner/ai/spend').then((x) => {
    setV(x); setLimit(String(x.checks.limitUsd)); setLeft({});
    setDay((d) => (x.days.some((i) => i.day === d) ? d : x.days[0]?.day ?? ''));
  }).catch((e) => setErr(errText(e, 'Расход не загрузился'))), []);
  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setErr(''); setDone('');
    try { setDone(await fn()); } catch (e) { setErr(errText(e, 'Не получилось')); } finally { setBusy(false); }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const balances = Object.fromEntries(Object.entries(left).filter(([, s]) => s.trim() !== '').map(([k, s]) => [k, Number(s)]));
      await pc('POST', '/pc/owner/ai/spend', { ...(limit.trim() === '' ? {} : { checksDailyUsd: Number(limit) }), ...(Object.keys(balances).length ? { balances } : {}) });
      await load();
      return 'Сохранено и записано в журнал.';
    });
  };
  const test = () => void run(async () => {
    const r = await pc<{ sent: number }>('POST', '/pc/owner/ai/spend/test-alert');
    return r.sent ? `Проверочное предупреждение отправлено владельцам: ${r.sent}.` : 'Отправить некому: активных владельцев нет.';
  });

  if (!v) return err ? <p className="pc-err">{err}</p> : <p className="dim">Загрузка…</p>;
  const cur = v.days.find((d) => d.day === day);
  const empty = new Set(v.alerts.filter((a) => a.kind === 'empty' && !a.closed_at).map((a) => a.title));
  const stopped = v.checks.spentUsd >= v.checks.limitUsd;
  return (
    <>
      <h3>Деньги у поставщиков ИИ</h3>
      <div className="pc-kpis">
        {v.providers.map((p) => {
          const bad = empty.has(p.title) || (p.balance !== null && p.balance.usd <= 0);
          return (
            <div key={p.id} className="pc-kpi">
              <div className="pc-kpi-label">{p.title}</div>
              <div className={`pc-kpi-value ${bad || (p.daysLeft !== null && p.daysLeft < 2) ? 'pc-down' : ''}`}>
                {bad ? 'деньги кончились' : p.balance ? usd(p.balance.usd) : p.auto ? 'остаток не получен' : 'остаток не указан'}
              </div>
              <div className="pc-kpi-delta dim">
                {p.priced ? `в день около ${usd(p.perDayUsd)}` : 'цены в прайсе нет — считаем только токены'}
                {!bad && p.daysLeft !== null && ` · хватит на ${p.daysLeft < 1 ? 'неполный день' : `${Math.floor(p.daysLeft)} дн.`}`}
              </div>
              {p.balance && <div className="pc-kpi-delta dim">{p.balance.stale ? `обновить не удалось, последняя сумма от ${fmtDate(p.balance.at)}`
                : p.balance.source === 'provider' ? `остаток от поставщика, ${fmtDate(p.balance.at)}` : `по расчёту от ${fmtDate(p.balance.at)}`}</div>}
            </div>
          );
        })}
        <div className="pc-kpi">
          <div className="pc-kpi-label">Проверки сегодня</div>
          <div className={`pc-kpi-value ${stopped ? 'pc-down' : ''}`}>{usd(v.checks.spentUsd)}</div>
          <div className="pc-kpi-delta dim">предел {`$${v.checks.limitUsd.toFixed(2)}`} в день{stopped ? ' — проверки остановлены' : ''}</div>
        </div>
      </div>

      <div className="pc-row pc-wrap pc-gap">
        <label className="pc-check">Расход за день
          <select value={day} onChange={(e) => setDay(e.target.value)}>{v.days.map((d) => <option key={d.day} value={d.day}>{dayRu(d.day)}</option>)}</select>
        </label>
      </div>
      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead><tr><th>Поставщик</th><th>Всего</th>{COLS.map(([k, l]) => <th key={k}>{l}</th>)}<th>Запросов</th><th>Токенов</th></tr></thead>
          <tbody>
            {!cur && <tr><td colSpan={9} className="dim">За две недели ИИ не вызывали.</td></tr>}
            {cur?.providers.map((p) => (
              <tr key={p.id}><td>{p.title}</td><td><b>{usd(p.usd)}</b></td>{COLS.map(([k]) => <td key={k}>{p.by[k] ? usd(p.by[k]) : <span className="dim">—</span>}</td>)}<td>{fmtNum(p.calls)}</td><td>{fmtNum(p.tokens)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="dim pc-meta">Оценка по прайсу, день по Москве, только наши счета: компании со своими ключами сюда не входят. До 25 декабря 2026 вопросы боту из «Обучения агента» попадали в «Ответы бота», а токены считались по длине текста, поэтому прошлые дни занижены.</p>

      {canManage && (
        <form className="pc-card pc-form pc-gap" onSubmit={save}>
          <h3 className="pc-h-flat">Предел проверок и остаток на счетах</h3>
          <label>Предел проверок «Обучения агента» в день, USD
            <input type="number" min={0} step="0.01" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <p className="dim pc-hint">Дошли до предела — останавливаются только проверки в «Обучении агента». У людей бот работает.</p>
          {v.providers.filter((p) => p.priced && !p.auto).map((p) => (
            <label key={p.id}>{`Остаток на счёте ${p.title} сейчас, USD`}
              <input type="number" step="0.01" value={left[p.id] ?? ''} placeholder={p.balance ? p.balance.usd.toFixed(2) : ''} onChange={(e) => setLeft({ ...left, [p.id]: e.target.value })} />
            </label>
          ))}
          <p className="dim pc-hint">Kimi сообщает остаток сам; если связь пропала, видна последняя сумма, а через час владельцам придёт предупреждение. OpenAI — нет: после каждого пополнения впишите сумму из кабинета, дальше она уменьшается по расходу. Без неё придёт только второе предупреждение — когда деньги закончились.</p>
          <div className="pc-row pc-wrap">
            <button className="pc-btn" disabled={busy}>Сохранить</button>
            <button type="button" className="pc-btn pc-btn-ghost" disabled={busy} onClick={test}>Отправить проверочное предупреждение</button>
          </div>
        </form>
      )}
      {done && <p className="pc-up">{done}</p>}
      {err && <p className="pc-err">{err}</p>}

      {v.alerts.length > 0 && (
        <div className="pc-table-wrap pc-gap">
          <h3 className="pc-h-flat">Предупреждения о деньгах</h3>
          <table className="pc-table">
            <thead><tr><th>Когда</th><th>Поставщик</th><th>Что</th><th>Кому</th><th>Снято</th></tr></thead>
            <tbody>
              {v.alerts.map((a) => (
                <tr key={`${a.title}${a.kind}${a.created_at}`}><td>{fmtDate(a.created_at)}</td><td>{a.title}</td><td>{ALERT[a.kind]}</td><td>{a.recipients.join(', ') || '—'}</td><td>{fmtDate(a.closed_at)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
