import { useCallback, useEffect, useState } from 'react';
import { fmtDate, fmtNum, pc, PcError } from './api';

/**
 * #5127: «Обучение агента» — владелец и его Claude Code учат QEVO-бота для всей CRM.
 * Промпты здесь глобальные (для всех компаний); проверка — в песочнице (пространство
 * платформы); включить для всех и откатить — только человек, с кодом из приложения.
 */
type Pane = 'overview' | 'prompts' | 'sandbox' | 'log' | 'keys' | 'help';
const PANES: [Pane, string][] = [
  ['overview', 'Обзор'], ['prompts', 'Промпты'], ['sandbox', 'Песочница'], ['log', 'Журнал'], ['keys', 'Ключи для Claude'], ['help', 'Справка'],
];

interface PromptRow { key: string; title: string; description: string | null; activeVersion: number | null; updatedAt: string | null; isBot: boolean; overrides: number; sandboxVersion: number | null }
interface Ver { id: string; version: number; body: string; status: string; note: string | null; createdAt: string }
interface PromptView { key: string; title: string; description: string | null; versions: Ver[]; overrides: number; sandbox: { version: number; body: string; note: string | null } | null; rollbackTo: number | null }
interface Trace { path: string; ms: number; fast: string | null; skill: string | null; prompts: { key: string; version: number | null }[]; plan: { calls: { tool: string }[]; actions: { tool: string }[]; byRules: boolean } | null; tools: { tool: string; ms: number; chars: number; error?: boolean; params: Record<string, unknown> }[] }
interface TraceItem { id: string; at: string; user: string | null; question: string | null; answer: string; trace: Trace | null; vote: number | null; reason: string | null; comment: string | null }
interface TokenRow { id: string; account_name: string | null; name: string; token_hint: string; created_at: string; expires_at: string | null; last_used_at: string | null; revoked_at: string | null }

const sec = (ms: number | null | undefined) => (ms == null ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} с` : `${ms} мс`);
const errText = (e: unknown, fallback: string) => (e instanceof PcError ? e.message : fallback);

export default function AgentTab() {
  const [pane, setPane] = useState<Pane>('overview');
  const [sandboxSeed, setSandboxSeed] = useState<{ key: string; body: string } | null>(null);
  return (
    <section>
      <nav className="pc-tabs pc-gap" aria-label="Обучение агента">
        {PANES.map(([k, l]) => <button key={k} type="button" className="pc-tab" aria-pressed={pane === k} onClick={() => setPane(k)}>{l}</button>)}
      </nav>
      {pane === 'overview' && <OverviewPane />}
      {pane === 'prompts' && <PromptsPane onTry={(key, body) => { setSandboxSeed({ key, body }); setPane('sandbox'); }} />}
      {pane === 'sandbox' && <SandboxPane seed={sandboxSeed} />}
      {pane === 'log' && <LogPane />}
      {pane === 'keys' && <KeysPane />}
      {pane === 'help' && <HelpPane />}
    </section>
  );
}

// ── Обзор ──
function OverviewPane() {
  const [v, setV] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => { pc<any>('GET', '/pc/agent/overview').then(setV).catch((e) => setErr(errText(e, 'Не загрузилось'))); }, []);
  if (err) return <p className="pc-err">{err}</p>;
  if (!v) return <p className="dim">Загрузка…</p>;
  return (
    <>
      <div className="pc-kpis">
        <div className="pc-kpi"><div className="pc-kpi-label">Ответов бота за 7 дней</div><div className="pc-kpi-value">{fmtNum(v.week.answers)}</div><div className="dim">в {v.week.tenants} компаниях</div></div>
        <div className="pc-kpi"><div className="pc-kpi-label">Среднее время ответа</div><div className="pc-kpi-value">{sec(v.week.avgMs)}</div><div className="dim">с нейросетью: {fmtNum(v.week.byPath.model ?? 0)}, правилами: {fmtNum(v.week.byPath.rules ?? 0)}</div></div>
        <div className="pc-kpi"><div className="pc-kpi-label">Оценок «не так»</div><div className={`pc-kpi-value ${v.week.votesDown ? 'pc-down' : ''}`}>{fmtNum(v.week.votesDown)}</div></div>
        <div className="pc-kpi"><div className="pc-kpi-label">Промптов</div><div className="pc-kpi-value">{v.prompts.total}</div><div className="dim">из них бота: {v.prompts.bot}</div></div>
        <div className="pc-kpi"><div className="pc-kpi-label">Живых ключей Claude</div><div className="pc-kpi-value">{v.tokens}</div></div>
      </div>
      <div className="pc-card pc-gap">
        <h3 className="pc-h-flat">Как это работает</h3>
        <ol className="pc-steps">
          <li>В «Журнале» видно, как бот думал над вопросами в песочнице (пространство платформы: {v.sandbox ? `id ${v.sandbox.tenantId}` : 'не назначено'}).</li>
          <li>В «Промптах» правите инструкцию: сохраняете черновик, включаете его в песочнице и проверяете вопросами.</li>
          <li>Когда ответы устраивают — «Включить для всех»: нужен код из приложения; откат — одной кнопкой.</li>
          <li>Claude Code делает шаги 1–2 сам по ключу из «Ключей для Claude»; шаг 3 — только человек.</li>
        </ol>
      </div>
      <div className="pc-table-wrap pc-gap">
        <table className="pc-table">
          <thead><tr><th>Что</th><th>Где живёт</th></tr></thead>
          <tbody>{v.where.map((w: { what: string; where: string }) => <tr key={w.what}><td>{w.what}</td><td className="dim">{w.where}</td></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}

// ── Промпты ──
function PromptsPane({ onTry }: { onTry: (key: string, body: string) => void }) {
  const [rows, setRows] = useState<PromptRow[]>([]);
  const [key, setKey] = useState<string | null>(null);
  const [view, setView] = useState<PromptView | null>(null);
  const [body, setBody] = useState('');
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(() => pc<PromptRow[]>('GET', '/pc/agent/prompts').then(setRows).catch((e) => setErr(errText(e, 'Не загрузилось'))), []);
  useEffect(() => { void load(); }, [load]);
  const open = useCallback(async (k: string) => {
    setKey(k); setErr(''); setDone('');
    try {
      const v = await pc<PromptView>('GET', `/pc/agent/prompts/${encodeURIComponent(k)}`);
      setView(v);
      const active = v.versions.find((x) => x.status === 'active') ?? null;
      setPicked(active?.version ?? null); setBody(active?.body ?? ''); setNote('');
    } catch (e) { setErr(errText(e, 'Промпт не загрузился')); }
  }, []);

  const active = view?.versions.find((x) => x.status === 'active') ?? null;
  const pickedVer = view?.versions.find((x) => x.version === picked) ?? null;
  const changed = !!pickedVer && body.trim() !== pickedVer.body.trim();

  const run = async (label: string, fn: () => Promise<unknown>) => {
    if (!key) return;
    setBusy(true); setErr(''); setDone('');
    try { const r: any = await fn(); setDone(typeof r === 'string' ? r : label); await open(key); await load(); }
    catch (e) { setErr(errText(e, 'Не получилось')); }
    finally { setBusy(false); }
  };
  const draft = () => run('', async () => {
    const v = await pc<Ver>('POST', `/pc/agent/prompts/${encodeURIComponent(key!)}/versions`, { body: body.trim(), note: note.trim() || undefined });
    setPicked(v.version);
    return `Черновик сохранён как версия ${v.version}. Теперь — «В песочницу» и проверка вопросами.`;
  });
  const sandbox = () => run('', async () => {
    const r = await pc<{ sandboxVersion: number }>('POST', `/pc/agent/prompts/${encodeURIComponent(key!)}/versions/${picked}/sandbox`);
    return `Версия ${picked} включена в песочнице (у пространства платформы — копия ${r.sandboxVersion}). Проверьте в «Песочнице».`;
  });
  const activate = () => {
    if (!window.confirm(`Включить версию ${picked} для ВСЕХ компаний? Компании со своей копией промпта не затронутся. Понадобится код из приложения.`)) return;
    void run('', async () => {
      const r = await pc<{ from: number | null; to: number; affectedTenants: number }>('POST', `/pc/agent/prompts/${encodeURIComponent(key!)}/versions/${picked}/activate`);
      return `Включена версия ${r.to} (была ${r.from ?? '—'}). Затронуто компаний: ${r.affectedTenants}.`;
    });
  };
  const rollback = () => {
    if (!view?.rollbackTo || !window.confirm(`Откатить на версию ${view.rollbackTo} для всех компаний?`)) return;
    void run('', async () => {
      const r = await pc<{ to: number; affectedTenants: number }>('POST', `/pc/agent/prompts/${encodeURIComponent(key!)}/rollback`);
      return `Откат выполнен: версия ${r.to}, затронуто компаний: ${r.affectedTenants}.`;
    });
  };

  if (!key) {
    const groups: [string, PromptRow[]][] = [
      ['QEVO-бот', rows.filter((r) => r.isBot)],
      ['Разбор фраз, встречи, сводки и остальное', rows.filter((r) => !r.isBot)],
    ];
    return (
      <>
        {err && <p className="pc-err">{err}</p>}
        {groups.map(([title, items]) => items.length > 0 && (
          <div key={title} className="pc-table-wrap pc-gap">
            <h3 className="pc-h-flat">{title}</h3>
            <table className="pc-table">
              <thead><tr><th>Промпт</th><th>Для всех</th><th>В песочнице</th><th>Своих копий у компаний</th><th>Изменён</th></tr></thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.key}>
                    <td><button type="button" className="pc-link" onClick={() => void open(r.key)}><b>{r.title}</b></button><div className="dim">{r.key}{r.description ? ` — ${r.description}` : ''}</div></td>
                    <td>v{r.activeVersion ?? '—'}</td>
                    <td>{r.sandboxVersion ? `копия v${r.sandboxVersion}` : <span className="dim">как у всех</span>}</td>
                    <td>{r.overrides}</td>
                    <td className="dim">{fmtDate(r.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </>
    );
  }
  return (
    <>
      <button type="button" className="pc-link" onClick={() => { setKey(null); setView(null); }}>← Все промпты</button>
      {view && (
        <>
          <h3 className="pc-h-flat">{view.title} <span className="dim pc-mono">{view.key}</span></h3>
          {view.description && <p className="dim">{view.description}</p>}
          <div className="pc-row pc-wrap pc-gap">
            <span>Версия:</span>
            {view.versions.map((v) => (
              <button key={v.id} type="button" className="pc-tab" aria-pressed={picked === v.version} onClick={() => { setPicked(v.version); setBody(v.body); setDone(''); }}>
                v{v.version}{v.status === 'active' ? ' · для всех' : v.status === 'draft' ? ' · черновик' : ''}{view.sandbox?.version && view.sandbox.body === v.body ? ' · в песочнице' : ''}
              </button>
            ))}
          </div>
          {pickedVer?.note && <p className="dim">Заметка к версии: {pickedVer.note}</p>}
          <textarea className="pc-prompt" rows={18} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
          <input className="pc-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Что изменили и зачем (останется в истории)" maxLength={500} />
          <div className="pc-row pc-wrap pc-gap">
            <button type="button" className="pc-btn" disabled={busy || !changed || body.trim().length < 20} onClick={() => void draft()}>Сохранить черновик</button>
            <button type="button" className="pc-btn" disabled={busy || !picked || changed} onClick={() => void sandbox()} title="Включить эту версию только в пространстве платформы">В песочницу</button>
            <button type="button" className="pc-btn pc-btn-ghost" disabled={busy || !picked} onClick={() => onTry(view.key, body)}>Проверить вопросом</button>
            <button type="button" className="pc-btn" disabled={busy || !picked || changed || picked === active?.version} onClick={activate}>Включить для всех</button>
            <button type="button" className="pc-btn pc-btn-ghost" disabled={busy || !view.rollbackTo} onClick={rollback}>Откатить{view.rollbackTo ? ` на v${view.rollbackTo}` : ''}</button>
          </div>
          <p className="dim pc-meta">Для всех — версия v{active?.version ?? '—'}; своих копий у компаний: {view.overrides} (их это не затронет). Слова в двойных фигурных скобках подставляет система.</p>
          {done && <p className="pc-up">{done}</p>}
          {err && <p className="pc-err">{err}</p>}
        </>
      )}
    </>
  );
}

// ── Песочница ──
function SandboxPane({ seed }: { seed: { key: string; body: string } | null }) {
  const [q, setQ] = useState('');
  const [useSeed, setUseSeed] = useState(!!seed);
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ask = async () => {
    setBusy(true); setErr(''); setRes(null);
    try {
      const overrides = seed && useSeed ? { [seed.key]: seed.body } : undefined;
      setRes(await pc('POST', '/pc/agent/sandbox/ask', { question: q.trim(), ...(overrides ? { overrides } : {}) }));
    } catch (e) { setErr(errText(e, 'Бот не ответил')); }
    finally { setBusy(false); }
  };
  return (
    <>
      <p className="dim">Вопрос уходит боту в пространстве платформы от вашего имени — как обычный разговор. Ответ и след сохраняются там же.</p>
      <textarea className="pc-prompt" rows={3} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Например: что у меня горит на этой неделе?" />
      {seed && (
        <label className="pc-check"><input type="checkbox" checked={useSeed} onChange={(e) => setUseSeed(e.target.checked)} /> подставить текст промпта «{seed.key}» из редактора только в этот вопрос</label>
      )}
      <div className="pc-row pc-gap"><button type="button" className="pc-btn" disabled={busy || q.trim().length < 2} onClick={() => void ask()}>{busy ? 'Думает…' : 'Спросить'}</button></div>
      {err && <p className="pc-err">{err}</p>}
      {res && (
        <div className="pc-card pc-gap">
          {res.error && <p className="pc-err">{res.error}</p>}
          <pre className="pc-answer">{res.answer || '—'}</pre>
          {res.overridesUsed?.length > 0 && <p className="dim">С подстановкой: {res.overridesUsed.join(', ')}</p>}
          {res.trace && <TraceView t={res.trace} />}
        </div>
      )}
    </>
  );
}

function TraceView({ t }: { t: Trace }) {
  return (
    <div className="pc-trace">
      <div><b>{t.path === 'rules' ? 'Без нейросети' : 'С нейросетью'}</b> · {sec(t.ms)}{t.fast ? ` · команда: ${t.fast}` : ''}{t.skill ? ` · навык «${t.skill}»` : ''}</div>
      {t.plan && <div>План{t.plan.byRules ? ' (правилами)' : ''}: {[...t.plan.calls.map((c) => c.tool), ...t.plan.actions.map((a) => `действие ${a.tool}`)].join(', ') || 'без инструментов'}</div>}
      {t.tools.length > 0 && (
        <ul>
          {t.tools.map((x, i) => <li key={i} className={x.error ? 'pc-err' : undefined}>{x.tool} {Object.keys(x.params ?? {}).length ? <span className="dim">({Object.entries(x.params).map(([k, v]) => `${k}: ${String(v)}`).join(', ')})</span> : null} · {x.error ? 'ошибка' : x.chars ? `${x.chars} зн.` : 'пусто'} · {sec(x.ms)}</li>)}
        </ul>
      )}
      {t.prompts.length > 0 && <div>Промпты: {t.prompts.map((p) => `${p.key}${p.version ? ` v${p.version}` : ' (подстановка)'}`).join(', ')}</div>}
    </div>
  );
}

// ── Журнал ──
function LogPane() {
  const [items, setItems] = useState<TraceItem[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    pc<{ items: TraceItem[] }>('GET', '/pc/agent/traces?limit=50').then((r) => setItems(r.items)).catch((e) => setErr(errText(e, 'Не загрузилось')));
    pc<any>('GET', '/pc/agent/stats?days=7').then(setStats).catch(() => undefined);
  }, []);
  return (
    <>
      {err && <p className="pc-err">{err}</p>}
      {stats && (
        <div className="pc-card pc-gap">
          <h3 className="pc-h-flat">По всем компаниям за 7 дней — только числа</h3>
          <div className="pc-row pc-wrap">
            <span>Ответов: <b>{fmtNum(stats.answers)}</b></span><span>Компаний: <b>{stats.tenants}</b></span><span>Среднее: <b>{sec(stats.avgMs)}</b></span>
            <span>Оценок «не так»: <b>{stats.votes.filter((v: any) => v.vote < 0).reduce((s: number, v: any) => s + v.n, 0)}</b></span>
          </div>
          {stats.tools.length > 0 && <p className="dim pc-meta">Инструменты: {stats.tools.slice(0, 8).map((t: any) => `${t.tool} ×${t.calls}${t.empty ? ` (пусто ${t.empty})` : ''}`).join(' · ')}</p>}
          {stats.votes.some((v: any) => v.vote < 0) && <p className="dim pc-meta">Причины «не так»: {stats.votes.filter((v: any) => v.vote < 0).map((v: any) => `${v.reason ?? 'без причины'} ×${v.n}`).join(' · ')}</p>}
        </div>
      )}
      <h3 className="pc-h-flat">Песочница: последние ответы с разбором</h3>
      {!items.length && <p className="dim">Пока пусто — задайте боту вопрос в песочнице или в QEVO TEAM.</p>}
      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead><tr><th>Когда</th><th>Кто</th><th>Вопрос</th><th>Путь</th><th>Время</th><th>Оценка</th></tr></thead>
          <tbody>
            {items.map((it) => (
              <>
                <tr key={it.id} className="pc-clickable" onClick={() => setOpen(open === it.id ? null : it.id)}>
                  <td className="dim">{fmtDate(it.at)}</td><td>{it.user ?? '—'}</td><td>{it.question ?? '—'}</td>
                  <td>{it.trace?.path === 'rules' ? 'правила' : 'нейросеть'}{it.trace?.tools?.length ? ` · ${it.trace.tools.length} инстр.` : ''}</td>
                  <td>{sec(it.trace?.ms)}</td>
                  <td>{it.vote == null ? '—' : it.vote > 0 ? '👍' : `👎 ${it.reason ?? ''}`}</td>
                </tr>
                {open === it.id && (
                  <tr key={`${it.id}-x`}><td colSpan={6}>
                    <pre className="pc-answer">{it.answer}</pre>
                    {it.comment && <p className="dim">Комментарий: {it.comment}</p>}
                    {it.trace && <TraceView t={it.trace} />}
                  </td></tr>
                )}
              </>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ── Ключи ──
function KeysPane() {
  const [rows, setRows] = useState<TokenRow[]>([]);
  const [name, setName] = useState('');
  const [days, setDays] = useState('');
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => pc<TokenRow[]>('GET', '/pc/agent/tokens').then(setRows).catch((e) => setErr(errText(e, 'Не загрузилось'))), []);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    setErr('');
    try {
      const r = await pc<{ name: string; token: string }>('POST', '/pc/agent/tokens', { name: name.trim(), ...(days ? { days: Number(days) } : {}) });
      setFresh(r); setName(''); setDays(''); await load();
    } catch (e) { setErr(errText(e, 'Ключ не выдан')); }
  };
  const revoke = async (id: string) => {
    if (!window.confirm('Отозвать ключ? Claude Code, который им пользуется, сразу потеряет доступ.')) return;
    try { await pc('DELETE', `/pc/agent/tokens/${id}`); await load(); } catch (e) { setErr(errText(e, 'Не отозван')); }
  };
  return (
    <>
      <p className="dim">Ключ отдаёте своему Claude Code. Ему можно: читать всё здесь, сохранять черновики промптов, включать их в песочнице и задавать боту вопросы. Нельзя: включать для всех, откатывать, выдавать ключи. Ключ показывается один раз.</p>
      <div className="pc-row pc-wrap pc-gap">
        <input className="pc-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Название, например: Claude Code Бориса" maxLength={120} />
        <input className="pc-input pc-short" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} placeholder="дней (пусто — бессрочно)" />
        <button type="button" className="pc-btn" disabled={name.trim().length < 2} onClick={() => void create()}>Выдать ключ</button>
      </div>
      {err && <p className="pc-err">{err}</p>}
      {fresh && (
        <div className="pc-card pc-gap">
          <b>Ключ «{fresh.name}» — скопируйте сейчас:</b>
          <pre className="pc-secret">{fresh.token}</pre>
          <p className="dim pc-meta">Для Claude Code: адрес https://owner.qevo.one/api/pc/agent, заголовок Authorization: Bearer &lt;ключ&gt;. Первым запросом — GET /docs: там весь порядок работы.</p>
        </div>
      )}
      <div className="pc-table-wrap pc-gap">
        <table className="pc-table">
          <thead><tr><th>Ключ</th><th>Выдал</th><th>Выдан</th><th>Использован</th><th>Срок</th><th /></tr></thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id} className={t.revoked_at ? 'dim' : undefined}>
                <td><b>{t.name}</b> <span className="pc-mono dim">…{t.token_hint}</span>{t.revoked_at ? ' · отозван' : ''}</td>
                <td>{t.account_name ?? '—'}</td><td>{fmtDate(t.created_at)}</td><td>{fmtDate(t.last_used_at)}</td><td>{t.expires_at ? fmtDate(t.expires_at) : 'бессрочно'}</td>
                <td className="pc-actions">{!t.revoked_at && <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void revoke(t.id)}>Отозвать</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ── Справка ──
function HelpPane() {
  const [docs, setDocs] = useState('');
  const [tools, setTools] = useState<{ name: string; kind: string; description: string; direct: boolean }[]>([]);
  const [hb, setHb] = useState<{ file: string; title: string; chars: number }[]>([]);
  useEffect(() => {
    pc<{ markdown: string }>('GET', '/pc/agent/docs').then((d) => setDocs(d.markdown)).catch(() => undefined);
    pc<any[]>('GET', '/pc/agent/tools').then(setTools).catch(() => undefined);
    pc<any[]>('GET', '/pc/agent/handbook').then(setHb).catch(() => undefined);
  }, []);
  return (
    <>
      <div className="pc-card"><pre className="pc-answer">{docs || 'Загрузка…'}</pre></div>
      <h3 className="pc-h-flat pc-gap">Инструменты бота ({tools.length}) — описания читает модель; правятся в коде</h3>
      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead><tr><th>Инструмент</th><th>Вид</th><th>Описание для модели</th></tr></thead>
          <tbody>{tools.map((t) => <tr key={t.name}><td className="pc-mono">{t.name}</td><td>{t.kind}{t.direct ? ' · без модели' : ''}</td><td className="dim">{t.description}</td></tr>)}</tbody>
        </table>
      </div>
      <h3 className="pc-h-flat pc-gap">Справка, которую читает бот ({hb.length} разделов)</h3>
      <p className="dim">{hb.map((h) => h.title).join(' · ')}</p>
    </>
  );
}
