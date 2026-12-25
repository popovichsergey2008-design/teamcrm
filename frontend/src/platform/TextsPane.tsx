import { useCallback, useEffect, useMemo, useState } from 'react';
import { fmtDate, pc, PcError } from './api';

type Kind = 'handbook' | 'qa' | 'tool' | 'setting';
interface Item {
  kind: Kind; name: string; title: string; versions: number; active: number | null; sandbox: number | null; ready: number | null;
  latest: { version: number; status: string; note: string | null; by: string | null; at: string } | null;
}
interface Ver { id: string; version: number; body: Record<string, unknown>; status: string; note: string | null; created_by: string | null; created_at: string }

const KINDS: [Kind, string][] = [['handbook', 'Разделы справки'], ['qa', 'Готовые ответы'], ['tool', 'Описания инструментов'], ['setting', 'Настройки']];
const PATH: Record<Kind, string> = { handbook: 'handbook', qa: 'qa', tool: 'tools', setting: 'settings' };
const id = (i: { kind: Kind; name: string }) => `${i.kind}:${i.name}`;
const errText = (e: unknown, fallback: string) => (e instanceof PcError ? e.message : fallback);

/** Текст версии так, как его прочтёт бот. */
function bodyText(kind: Kind, b: Record<string, unknown>): string {
  if (kind === 'handbook') return String(b.markdown ?? '');
  if (kind === 'setting') return String(b.value ?? '');
  if (kind === 'qa') {
    if (b.hidden === true) return 'Ответ скрыт: бот его не использует.';
    const aliases = Array.isArray(b.aliases) && b.aliases.length ? `\n\nДругие формулировки: ${b.aliases.join('; ')}` : '';
    return `${String(b.question ?? '')}\n\n${String(b.answer ?? '')}${aliases}`;
  }
  return `${String(b.description ?? '')}${b.params ? `\n\n${typeof b.params === 'string' ? b.params : JSON.stringify(b.params, null, 2)}` : ''}`;
}

/** #5619: справка, готовые ответы, инструменты и настройки — версии и «Включить для всех», можно сразу несколько. */
export default function TextsPane() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Item | null>(null);
  const [vers, setVers] = useState<Ver[]>([]);
  const [code, setCode] = useState<string | null>(null);
  const [picked, setPicked] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    try { setItems(await pc<Item[]>('GET', '/pc/agent/texts')); } catch (e) { setErr(errText(e, 'Не загрузилось')); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const show = useCallback(async (i: Item, version?: number) => {
    setOpen(i); setVers([]); setCode(null); setErr('');
    try {
      const v = (await pc<{ versions: Ver[] }>('GET', `/pc/agent/${PATH[i.kind]}/${encodeURIComponent(i.name)}/versions`)).versions;
      setVers(v);
      setPicked(version ?? i.ready ?? i.active ?? v[0]?.version ?? 0);
      if (i.kind === 'handbook') {
        const f = await pc<{ codeMarkdown: string | null }>('GET', `/pc/agent/handbook/${encodeURIComponent(i.name)}`).catch(() => null);
        setCode(f?.codeMarkdown ?? null);
      }
    } catch (e) { setErr(errText(e, 'Версии не загрузились')); }
  }, []);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setErr(''); setDone('');
    try {
      const said = await fn();
      await load();
      if (open) await show(open, picked);
      setDone(said);
    } catch (e) { setErr(errText(e, 'Не получилось')); } finally { setBusy(false); }
  };

  const activate = (list: { kind: Kind; name: string; version: number; title: string }[]) => {
    const names = list.map((i) => `• ${i.title} — v${i.version}`).join('\n');
    if (!window.confirm(`Включить для ВСЕХ компаний?\n\n${names}\n\nПонадобится код из приложения.`)) return;
    void run(async () => {
      const r = await pc<{ activated: { name: string }[] }>('POST', '/pc/agent/texts/activate', { items: list.map(({ kind, name, version }) => ({ kind, name, version })) });
      setMarked(new Set());
      return `Включено для всех: ${r.activated.length}. Бот отвечает по новому тексту примерно через минуту, поиск по справке обновится за несколько минут.`;
    });
  };
  const rollback = (i: Item) => {
    if (!window.confirm(`Откатить «${i.title}» для всех компаний на предыдущую версию? Если её нет, вернётся исходный текст.`)) return;
    void run(async () => {
      const r = await pc<{ to: number | string }>('POST', `/pc/agent/${PATH[i.kind]}/${encodeURIComponent(i.name)}/rollback`);
      return typeof r.to === 'number' ? `Откат выполнен: для всех снова версия ${r.to}.` : 'Откат выполнен: для всех снова исходный текст.';
    });
  };
  const sandbox = (i: Item, v: number) => void run(async () => {
    await pc('POST', `/pc/agent/${PATH[i.kind]}/${encodeURIComponent(i.name)}/versions/${v}/sandbox`);
    return `Версия ${v} включена в песочнице.`;
  });

  const chosen = useMemo(() => (items ?? []).filter((i) => marked.has(id(i)) && i.ready), [items, marked]);
  const waiting = (items ?? []).filter((i) => i.ready);
  const messages = <>{done && <p className="pc-up">{done}</p>}{err && <p className="pc-err">{err}</p>}</>;

  if (open) {
    const cur = (items ?? []).find((i) => id(i) === id(open)) ?? open;
    const v = vers.find((x) => x.version === picked) ?? null;
    return (
      <>
        <button type="button" className="pc-link" onClick={() => { setOpen(null); setDone(''); setErr(''); }}>← Справка и ответы</button>
        <h3 className="pc-h-flat">{cur.title} <span className="dim pc-mono">{cur.name}</span></h3>
        <p className="dim">Для всех: {cur.active ? `v${cur.active}` : 'исходный текст'}. В песочнице: {cur.sandbox ? `v${cur.sandbox}` : 'как у всех'}.</p>
        <div className="pc-row pc-wrap pc-gap">
          {vers.map((x) => (
            <button key={x.id} type="button" className="pc-tab" aria-pressed={picked === x.version} onClick={() => setPicked(x.version)}>
              v{x.version}{x.status === 'active' ? ' · для всех' : x.status === 'sandbox' ? ' · в песочнице' : x.status === 'draft' ? ' · черновик' : ''}
            </button>
          ))}
          {code !== null && <button type="button" className="pc-tab" aria-pressed={picked === 0} onClick={() => setPicked(0)}>Исходный текст</button>}
        </div>
        {v && <p className="dim">{v.created_by ?? '—'}, {fmtDate(v.created_at)}{v.note ? ` — ${v.note}` : ''}</p>}
        {(v || (picked === 0 && code !== null)) && (
          <textarea className="pc-prompt" rows={20} readOnly aria-label="Текст версии" value={v ? bodyText(cur.kind, v.body) : code ?? ''} />
        )}
        {!vers.length && code === null && !err && <p className="dim">Загрузка…</p>}
        <div className="pc-row pc-wrap pc-gap">
          <button type="button" className="pc-btn" disabled={busy || !v || v.status === 'active'} onClick={() => v && activate([{ kind: cur.kind, name: cur.name, version: v.version, title: cur.title }])}>Включить для всех</button>
          <button type="button" className="pc-btn pc-btn-ghost" disabled={busy || !v || v.status === 'sandbox' || v.status === 'active'} onClick={() => v && sandbox(cur, v.version)}>В песочницу</button>
          <button type="button" className="pc-btn pc-btn-ghost" disabled={busy || !cur.active} onClick={() => rollback(cur)}>Откатить</button>
        </div>
        {messages}
      </>
    );
  }
  if (!items) return err ? <p className="pc-err">{err}</p> : <p className="dim">Загрузка…</p>;
  return (
    <>
      <p className="dim">Тексты, по которым бот отвечает. Черновики готовит Claude, проверяются они в песочнице, а для всех компаний их включаете вы. Прочитайте текст по нажатию на название, отметьте нужные и включите одним кодом.</p>
      <div className="pc-row pc-wrap pc-gap">
        <button type="button" className="pc-btn" disabled={busy || !chosen.length} onClick={() => activate(chosen.map((i) => ({ kind: i.kind, name: i.name, title: i.title, version: i.ready! })))}>
          Включить для всех{chosen.length ? ` (${chosen.length})` : ''}
        </button>
        <span className="dim">{waiting.length ? `Ждут включения: ${waiting.length}` : 'Всё готовое уже включено'}</span>
      </div>
      {messages}
      {KINDS.map(([kind, title]) => {
        const rows = items.filter((i) => i.kind === kind).sort((a, b) => Number(!!b.ready) - Number(!!a.ready));
        return (
          <div key={kind} className="pc-table-wrap pc-gap">
            <h3 className="pc-h-flat">{title}</h3>
            {!rows.length ? <p className="dim">Правок нет — действуют исходные тексты.</p> : (
              <table className="pc-table">
                <thead><tr><th>Включить</th><th>Название</th><th>Для всех</th><th>В песочнице</th><th>Последняя версия</th></tr></thead>
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.name}>
                      <td>{i.ready ? (
                        <label className="pc-check"><input type="checkbox" checked={marked.has(id(i))} aria-label={`Отметить «${i.title}»`}
                          onChange={(e) => { const on = e.target.checked; setMarked((m) => { const n = new Set(m); if (on) n.add(id(i)); else n.delete(id(i)); return n; }); }} /> v{i.ready}</label>
                      ) : <span className="dim">—</span>}</td>
                      <td><button type="button" className="pc-link" onClick={() => { setDone(''); void show(i); }}><b>{i.title}</b></button><div className="dim pc-mono">{i.name}</div></td>
                      <td>{i.active ? `v${i.active}` : <span className="dim">исходный текст</span>}</td>
                      <td>{i.sandbox ? `v${i.sandbox}` : <span className="dim">как у всех</span>}</td>
                      <td className="dim">{i.latest ? <>v{i.latest.version}, {fmtDate(i.latest.at)}{i.latest.note && <div>{i.latest.note}</div>}</> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </>
  );
}
