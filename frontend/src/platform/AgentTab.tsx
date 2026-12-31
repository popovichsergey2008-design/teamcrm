import TextsPane from './TextsPane';
import { useCallback, useEffect, useState } from 'react';
import { fmtDate, fmtNum, pc, PcError } from './api';

/**
 * #5127: «Обучение агента» — владелец и его Claude Code учат QEVO-бота для всей CRM.
 * Промпты здесь глобальные (для всех компаний); проверка — в песочнице (пространство
 * платформы); включить для всех и откатить — только человек, с кодом из приложения.
 */
type Pane = 'overview' | 'kb' | 'catcher' | 'hub' | 'prompts' | 'texts' | 'sandbox' | 'log' | 'loops' | 'keys' | 'help';
const PANES: [Pane, string][] = [
  ['overview', 'Обзор'], ['kb', 'База знаний для всех'], ['catcher', 'Ловец: качество'], ['hub', 'Обход Инфоцентра'], ['prompts', 'Промпты'], ['texts', 'Справка и ответы'], ['sandbox', 'Песочница'], ['log', 'Журнал'], ['loops', 'Фоновый помощник'], ['keys', 'Ключи для Claude'], ['help', 'Описание для Claude'],
];

interface PromptRow { key: string; title: string; description: string | null; activeVersion: number | null; updatedAt: string | null; isBot: boolean; overrides: number; sandboxVersion: number | null }
interface Ver { id: string; version: number; body: string; status: string; note: string | null; createdAt: string; chosenBy?: string | null; chosenAt?: string | null }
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
      {pane === 'kb' && <KbPane />}
      {pane === 'catcher' && <CatcherPane />}
      {pane === 'hub' && <HubRunsPane />}
      {pane === 'prompts' && <PromptsPane onTry={(key, body) => { setSandboxSeed({ key, body }); setPane('sandbox'); }} />}
      {pane === 'texts' && <TextsPane />}
      {pane === 'sandbox' && <SandboxPane seed={sandboxSeed} />}
      {pane === 'log' && <LogPane />}
      {pane === 'loops' && <LoopsPane />}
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
          {pickedVer?.chosenAt && <p className="dim">Для всех включал человек: {pickedVer.chosenBy ?? '—'}, {new Date(pickedVer.chosenAt).toLocaleString('ru-RU')}. Обновление приложения её не заменит.</p>}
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

// ── #5176: фоновый помощник ──
type LoopMode = 'off' | 'shadow' | 'single' | 'team' | 'all';
interface LoopsView {
  sandbox: { tenantId: string } | null;
  tenant: { mode: LoopMode; singleUserId: string | null; updatedAt: string; updatedBy: string | null } | null;
  global: { mode: LoopMode; updatedAt: string; updatedBy: string | null } | null;
  effective: LoopMode;
  people: { id: string; name: string; role: string }[];
  stats: { runs: number; sent: number; silent: number; errors: number; avgMs: number | null; p95Ms: number | null; tokens: number; feedback: Record<string, number> } | null;
  /** #5697: exact — в расчёте учтена скидка поставщика за повтор инструкции */
  days?: { day: string; usd: number; calls: number; sent: number; exact: boolean }[];
}
interface LoopRun {
  id: string; created_at: string; source: string; event_type: string | null; event_where: string | null; event_text: string | null; author_name: string | null;
  input: unknown; output_raw: string | null; output: any; action: string | null; loop: string | null; loop_key: string | null; confidence: string | null;
  why_silent: string | null; recipients: { id?: string; name: string; why: string }[] | null; delivered: string; error: string | null; reason?: string | null; mode: string | null; ms: number | null;
  model: string | null; prompt_version: number | null; tokens_in: number | null; tokens_out: number | null;
  messages: { id: string; user: string; kind: string; where: string; sentAt: string | null; scheduledAt: string | null; reaction: string | null }[] | null;
}
const MODE_RU: Record<LoopMode, string> = { off: 'выключен', shadow: 'тень (журнал без отправки)', single: 'только одному человеку', team: 'команде пространства', all: 'для всех компаний' };
/** #5191 п. 4: код причины недоставки → подпись (те же, что agent-loops-rules.SKIP_REASONS). */
const REASON_RU: Record<string, string> = {
  limit_day: 'лимит сообщений в день', quiet_hours: 'тихие часы или нерабочее время', duplicate_loop: 'по этой петле уже писали',
  no_yes_button: 'кнопка без «Да»', not_participant: 'получатель не участник чата', bad_recipient: 'получатель не найден — заменено кодом на «Кому поручить?»',
  rejected_by_check: 'отклонено проверкой кода', loop_closed: 'петля закрыта или тема отключена', user_off: 'помощник выключен у человека',
  already_said: 'об этом уже сказано, ничего не изменилось', nothing_new: 'в задаче ничего нового', wait_hour: 'свежий вопрос — ждём ответа час', dm_private: 'личный чат детектору не отдаётся', multiple: 'модель вернула несколько ответов — взят первый',
};
const reasonRu = (code?: string | null) => {
  if (!code) return null;
  const [k, sub] = code.split(':');
  return `${REASON_RU[k] ?? k}${sub ? `: ${sub}` : ''}`;
};
const DELIVERED_RU: Record<string, string> = { sent: 'отправлено', queued: 'отложено', digest: 'в сводку', shadow: 'тень', blocked: 'не доставлено', error: 'ошибка', none: '—' };
const SAMPLE_EVENT = JSON.stringify({
  event: { type: 'сообщение', text: 'сейчас я тебе скину файл, ты не ищи', author: 'Руководитель', author_role: 'Руководитель', where: 'личный чат', chat_kind: 'личный', time: new Date().toISOString(), timezone: 'Europe/Moscow' },
  context: { messages: [{ author: 'Разработчик', text: 'где лежит ТЗ по боту?', time: new Date(Date.now() - 120000).toISOString(), chat_kind: 'личный' }], participants: ['Руководитель', 'Разработчик'], tasks: [], defaults: { default_assignee: null, owner: 'Руководитель' } },
  history: { bot_messages: [], open_loops: [] }, now: new Date().toISOString(), work_hours: { start: '10:00', end: '19:00', weekend_days: [0, 6] },
}, null, 2);

function LoopsPane() {
  const [view, setView] = useState<LoopsView | null>(null);
  const [runs, setRuns] = useState<LoopRun[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [showJson, setShowJson] = useState<string | null>(null);
  const [action, setAction] = useState('');
  const [user, setUser] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [single, setSingle] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState(SAMPLE_EVENT);
  const [res, setRes] = useState<any>(null);

  const load = useCallback(() => {
    pc<LoopsView>('GET', '/pc/agent/loops').then((v) => { setView(v); if (v.tenant?.singleUserId) setSingle(v.tenant.singleUserId); }).catch((e) => setErr(errText(e, 'Не загрузилось')));
  }, []);
  const loadRuns = useCallback(() => {
    const q = new URLSearchParams({ source: 'loops', limit: '100' });
    if (action) q.set('action', action);
    if (user) q.set('user', user);
    if (from) q.set('from', new Date(from).toISOString());
    if (to) q.set('to', new Date(to).toISOString());
    pc<{ items: LoopRun[] }>('GET', `/pc/agent/traces?${q}`).then((r) => setRuns(r.items)).catch((e) => setErr(errText(e, 'Журнал не загрузился')));
  }, [action, user, from, to]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadRuns(); }, [loadRuns]);

  const setMode = async (mode: 'off' | 'shadow' | 'single' | 'team') => {
    setBusy(true); setErr('');
    try { const r = await pc<Partial<LoopsView>>('PUT', '/pc/agent/loops/mode', { mode, singleUserId: mode === 'single' ? single || null : null }); setView((v) => ({ ...(v as LoopsView), ...r })); }
    catch (e) { setErr(errText(e, 'Режим не сменился')); }
    finally { setBusy(false); }
  };
  const global = async (on: boolean) => {
    if (!window.confirm(on ? 'Включить фонового помощника для всех компаний? Нужен код из приложения.' : 'Выключить фонового помощника для всех компаний?')) return;
    setBusy(true); setErr('');
    try { await pc('POST', on ? '/pc/agent/loops/activate' : '/pc/agent/loops/deactivate', {}); load(); }
    catch (e) { setErr(errText(e, 'Не получилось')); }
    finally { setBusy(false); }
  };
  const run = async () => {
    setBusy(true); setErr(''); setRes(null);
    try {
      const parsed = JSON.parse(input);
      setRes(await pc('POST', '/pc/agent/sandbox/loops', { input: parsed }));
      loadRuns();
    } catch (e) { setErr(e instanceof SyntaxError ? 'JSON события не разбирается' : errText(e, 'Детектор не ответил')); }
    finally { setBusy(false); }
  };

  const st = view?.stats;
  return (
    <>
      {err && <p className="pc-err">{err}</p>}
      <div className="pc-card pc-gap">
        <h3 className="pc-h-flat">agent.loops · режим: <b>{MODE_RU[view?.effective ?? 'off']}</b></h3>
        <p className="dim pc-meta">
          Порядок запуска: тень (три рабочих дня, только журнал) → только одному человеку (неделя) → команда QEVO TEAM → «Включить для всех» владельцем.
          Песочница — пространство платформы{view?.sandbox ? ` #${view.sandbox.tenantId}` : ' (не назначено)'}.
          {view?.global?.mode === 'all' && ' Глобально включено для всех компаний.'}
        </p>
        <div className="pc-row pc-wrap pc-gap">
          {(['off', 'shadow', 'single', 'team'] as const).map((m) => (
            <button key={m} type="button" className={view?.tenant?.mode === m ? 'pc-btn' : 'pc-btn-ghost'} disabled={busy || !view?.sandbox} onClick={() => void setMode(m)}>{MODE_RU[m]}</button>
          ))}
          <select className="pc-input" value={single} onChange={(e) => setSingle(e.target.value)} disabled={busy}>
            <option value="">— кому одному —</option>
            {view?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="pc-row pc-wrap pc-gap">
          {view?.global?.mode === 'all'
            ? <button type="button" className="pc-btn-ghost" disabled={busy} onClick={() => void global(false)}>Выключить для всех</button>
            : <button type="button" className="pc-btn" disabled={busy} onClick={() => void global(true)}>Включить для всех (код)</button>}
          {view?.tenant && <span className="dim pc-meta">Режим песочницы менял: {view.tenant.updatedBy ?? '—'}, {fmtDate(view.tenant.updatedAt)}</span>}
        </div>
        {st && (
          <div className="pc-row pc-wrap pc-meta">
            <span>Прогонов за 7 дней: <b>{fmtNum(st.runs)}</b></span><span>Отправлено: <b>{st.sent}</b></span><span>Молча: <b>{st.silent}</b></span><span>Ошибок: <b>{st.errors}</b></span>
            <span>Среднее: <b>{sec(st.avgMs)}</b></span><span>p95: <b>{sec(st.p95Ms)}</b></span><span>Токенов: <b>{fmtNum(st.tokens)}</b></span>
            {Object.keys(st.feedback).length > 0 && <span>Реакции: {Object.entries(st.feedback).map(([k, n]) => `${k} ×${n}`).join(' · ')}</span>}
          </div>
        )}
      </div>

      {!!view?.days?.length && (
        <div className="pc-card pc-gap">
          <h3 className="pc-h-flat">Расход по дням</h3>
          <div className="pc-table-wrap">
            <table className="pc-table">
              <thead><tr><th>День</th><th>Сумма</th><th>Платных обращений</th><th>Цена обращения</th><th>Дошло сообщений</th></tr></thead>
              <tbody>
                {view.days.map((d) => (
                  <tr key={d.day}>
                    <td>{d.day.split('-').reverse().join('.')}</td>
                    <td>{d.exact || !d.calls ? '' : 'до '}{d.usd.toFixed(2).replace('.', ',')} $</td>
                    <td>{fmtNum(d.calls)}</td>
                    <td>{d.calls ? `${d.exact ? '' : 'до '}${((d.usd / d.calls) * 100).toFixed(1).replace('.', ',')} цента` : '—'}</td>
                    <td>{fmtNum(d.sent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="dim pc-meta">Дни по московскому времени. «До» — день до 30.12.2026: скидку поставщика за повтор инструкции тогда не записывали, на деле вышло меньше.</p>
        </div>
      )}

      <div className="pc-card pc-gap">
        <h3 className="pc-h-flat">Проверить событие (POST /sandbox/loops) — ничего не отправляется</h3>
        <textarea className="pc-prompt pc-mono" rows={10} value={input} onChange={(e) => setInput(e.target.value)} />
        <div className="pc-row pc-gap"><button type="button" className="pc-btn" disabled={busy} onClick={() => void run()}>{busy ? 'Думает…' : 'Прогнать детектор'}</button>
          <button type="button" className="pc-btn-ghost" disabled={busy} onClick={() => setInput(SAMPLE_EVENT)}>Пример</button></div>
        {res && (
          <div className="pc-gap">
            <p className={res.ok ? 'dim' : 'pc-err'}>{res.ok ? 'Код принял бы этот ответ' : `Код отклонил бы: ${(res.checks ?? []).join('; ')}`} · {sec(res.ms)} · {res.model} · токены {res.tokens?.in}/{res.tokens?.out}{res.promptVersion ? ` · промпт v${res.promptVersion}` : ''}{res.degraded ? ' · БЕЗ КЛЮЧА ИИ (заглушка)' : ''}</p>
            {(res.notes ?? []).length > 0 && <p className="dim pc-meta">Код поправит сам: {(res.notes as string[]).join('; ')}</p>}
            <pre className="pc-answer">{res.raw}</pre>
          </div>
        )}
      </div>

      <h3 className="pc-h-flat pc-gap">Журнал агента (GET /traces?source=loops)</h3>
      <div className="pc-row pc-wrap pc-gap">
        <select className="pc-input" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">все действия</option><option value="send">send</option><option value="remind">remind</option><option value="ask_owner">ask_owner</option>
          <option value="close">close</option><option value="none">none</option><option value="error">ошибки</option>
        </select>
        <select className="pc-input" value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">все люди</option>
          {view?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <input className="pc-input" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input className="pc-input" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
        <button type="button" className="pc-btn-ghost" onClick={() => loadRuns()}>Обновить</button>
      </div>
      {!runs.length && <p className="dim">Пока пусто: включите режим «тень» и напишите что-нибудь в чате QEVO TEAM или прогоните событие выше.</p>}
      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead><tr><th>Когда</th><th>Событие</th><th>Решение</th><th>Кому</th><th>Доставка</th><th>Реакция</th><th>Время</th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <>
                <tr key={r.id} className="pc-clickable" onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <td className="dim">{fmtDate(r.created_at)}{r.source !== 'live' ? <><br /><span className="pc-meta">{r.source}</span></> : null}</td>
                  <td><span className="pc-meta dim">{r.event_type} · {r.event_where}{r.author_name ? ` · ${r.author_name}` : ''}</span><br />{(r.event_text ?? '').slice(0, 140)}</td>
                  <td>{r.error ? <span className="pc-err">ошибка</span> : <>{r.action ?? '—'}{r.loop ? <><br /><span className="pc-meta dim">{r.loop}{r.confidence ? ` · ${Number(r.confidence).toFixed(2)}` : ''}</span></> : null}</>}</td>
                  <td>{(r.recipients ?? []).map((x) => x.name).join(', ') || '—'}</td>
                  <td>{DELIVERED_RU[r.delivered] ?? r.delivered}{r.reason ? <><br /><span className="pc-meta dim">Причина: {reasonRu(r.reason)}</span></> : null}</td>
                  <td>{(r.messages ?? []).map((m) => m.reaction).filter(Boolean).join(', ') || '—'}</td>
                  <td>{sec(r.ms)}</td>
                </tr>
                {open === r.id && (
                  <tr key={`${r.id}-x`}><td colSpan={7}>
                    {r.error && <p className="pc-err">{r.error}</p>}
                    {r.why_silent && <p className="dim">Почему молча: {r.why_silent}</p>}
                    {r.output?.text && <pre className="pc-answer">{r.output.text}{r.output.source?.quote ? `\n\n> «${r.output.source.quote}» — ${r.output.source.author ?? ''}` : ''}</pre>}
                    {(r.recipients ?? []).length > 0 && <p className="dim pc-meta">Кому и почему: {(r.recipients ?? []).map((x) => `${x.name} — ${x.why}`).join(' · ')}</p>}
                    {(r.output?.buttons ?? []).length > 0 && <p className="dim pc-meta">Кнопки: {r.output.buttons.map((b: any) => `${b.label} [${b.tool}${b.needs_confirm ? ', «Да»' : ''}]`).join(' · ')}</p>}
                    {(r.messages ?? []).length > 0 && <p className="dim pc-meta">Сообщения: {(r.messages ?? []).map((m) => `${m.user} · ${m.kind} · ${m.where} · ${m.sentAt ? fmtDate(m.sentAt) : m.scheduledAt ? `отложено до ${fmtDate(m.scheduledAt)}` : 'не отправлено'}${m.reaction ? ` · ${m.reaction}` : ''}`).join(' | ')}</p>}
                    <p className="dim pc-meta">{r.model ?? ''}{r.prompt_version ? ` · промпт v${r.prompt_version}` : ''}{r.tokens_in ? ` · токены ${r.tokens_in}/${r.tokens_out ?? 0}` : ''} · режим {r.mode ?? '—'}</p>
                    <div className="pc-row pc-gap">
                      <button type="button" className="pc-btn-ghost" onClick={() => setShowJson(showJson === `${r.id}:out` ? null : `${r.id}:out`)}>JSON ответа</button>
                      <button type="button" className="pc-btn-ghost" onClick={() => setShowJson(showJson === `${r.id}:in` ? null : `${r.id}:in`)}>JSON события</button>
                    </div>
                    {showJson === `${r.id}:out` && <pre className="pc-answer pc-mono">{r.output_raw ?? JSON.stringify(r.output, null, 2)}</pre>}
                    {showJson === `${r.id}:in` && <pre className="pc-answer pc-mono">{JSON.stringify(r.input, null, 2)}</pre>}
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

// ── #5228, Б8: качество Ловца договорённостей — отчёт для разработки ──
interface CatcherCost { calls: number; tokens: number; usd: number }
interface CatcherReport {
  days: number;
  cost?: { now: CatcherCost; before: CatcherCost };
  chat: { shown: number; yes: number; no: number; open: number; model_no: number; sticker: number; yesShare: number | null; noShare: number | null };
  meetings: { yes: number; no: number; open: number; yesShare: number | null };
  reasons: { reason: string | null; n: number }[];
  errors: { quote: string; title: string; reason: string | null; mode: string; hadDue: boolean; hadAssignee: boolean }[];
}
const REASON: Record<string, string> = { not_agreement: 'Это не договорённость', wrong_person: 'Не тот человек', wrong_due: 'Не тот срок', has_task: 'Уже есть задача', skip: 'Пропустить' };
/** #5339, п. 7: журнал утреннего обхода Инфоцентра — по всем пространствам. */
interface HubRun { id: string; tenant: string; project: string; trigger: string; status: string; started_at: string; finished_at: string | null; added: Record<string, number> | null; used_model: boolean; error: string | null; summary: boolean }
function HubRunsPane() {
  const [rows, setRows] = useState<HubRun[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { pc<HubRun[]>('GET', '/pc/agent/hub-runs?limit=150').then(setRows).catch((e) => setErr(errText(e, 'Не загрузилось'))); }, []);
  const total = (a: HubRun['added']) => (a ? Object.values(a).reduce((n, x) => n + (Number(x) || 0), 0) : 0);
  return (
    <>
      <p className="dim">Каждое утро (по умолчанию в 06:00 по поясу компании, у проекта можно поменять) библиотекарь обходит Инфоцентр каждого проекта, где за сутки что-то было: чаты, созвоны, задачи, вложения. Здесь — когда прошёл, сколько изучено, ошибки чтения и ушла ли сводка руководителю.</p>
      {err && <p className="pc-err">{err}</p>}
      {rows && (
        <div className="pc-table-wrap pc-gap">
          <table className="pc-table">
            <thead><tr><th>Когда</th><th>Компания · проект</th><th>Запуск</th><th>Итог</th><th>Изучено</th><th>Сводка</th><th>Ошибка</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDate(r.started_at)}</td>
                  <td>{r.tenant} · {r.project}</td>
                  <td>{r.trigger === 'auto' ? 'утро' : 'вручную'}{r.used_model ? ' · ИИ' : ''}</td>
                  <td>{r.status === 'done' ? 'готово' : r.status === 'failed' ? 'ошибка' : r.status}</td>
                  <td>{total(r.added)}{r.added ? ` (ссылок ${r.added.links ?? 0}, файлов ${r.added.files ?? 0}, заметок ${r.added.notes ?? 0})` : ''}</td>
                  <td>{r.summary ? 'отправлена' : '—'}</td>
                  <td className="dim">{r.error ?? ''}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="dim">Обходов ещё не было.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const costText = (c: CatcherCost) => `${fmtNum(c.calls)} проверок, ${fmtNum(c.tokens)} токенов, $${c.usd.toFixed(3)}`;

/** #5760: слова, по которым сообщение уходит на разбор ИИ. Сохранили — работает в чатах через полминуты. */
interface WordsVersion { version: number; status: string; created_by: string | null; created_at: string }
function CatcherWords() {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [versions, setVersions] = useState<WordsVersion[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    const [all, v] = await Promise.all([
      pc<{ key: string; value: unknown }[]>('GET', '/pc/agent/settings'),
      pc<{ versions: WordsVersion[] }>('GET', '/pc/agent/settings/catcher.words/versions'),
    ]);
    const cur = String(all.find((s) => s.key === 'catcher.words')?.value ?? '');
    setText(cur); setSaved(cur); setVersions(v.versions);
  }, []);
  useEffect(() => { load().catch((e) => setErr(errText(e, 'Не загрузилось'))); }, [load]);
  const act = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true); setErr(''); setMsg('');
    try { await f(); await load(); setMsg(done); } catch (e) { setErr(errText(e, 'Не сохранилось')); } finally { setBusy(false); }
  };
  const save = () => act(async () => {
    const v = await pc<{ version: number }>('PUT', '/pc/agent/settings/catcher.words', { value: text });
    await pc('POST', `/pc/agent/settings/catcher.words/versions/${v.version}/activate`);
  }, 'Сохранено. В чатах заработает через полминуты.');
  if (text === null) return err ? <p className="pc-err">{err}</p> : <p className="dim">Загружаю список слов…</p>;
  return (
    <details className="pc-gap">
      <summary><b>Слова для окна «Создать задачу»</b></summary>
      <p className="dim">Есть в сообщении слово из списка — его читает ИИ и решает, поручение ли это. Каждая группа с новой строки: «Группа: слово, слово». Формы слова подставлять не нужно: «исправить» находит и «исправь», и «исправил бы». Слова короче пяти букв ищутся точно как написаны.</p>
      <textarea className="pc-prompt" rows={18} aria-label="Список слов" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <div className="pc-row pc-gap">
        <button type="button" className="pc-btn" disabled={busy || text === saved} onClick={() => void save()}>{busy ? 'Сохраняю…' : 'Сохранить и включить'}</button>
        {versions.some((v) => v.status === 'active') && (
          <button type="button" className="pc-tab" disabled={busy} onClick={() => { if (window.confirm('Вернуть прежний список слов?')) void act(() => pc('POST', '/pc/agent/settings/catcher.words/rollback'), 'Вернули прежний список.'); }}>Вернуть прежний</button>
        )}
      </div>
      {msg && <p role="status">{msg}</p>}
      {err && <p className="pc-err">{err}</p>}
      {versions[0] && <p className="dim">Последняя правка: {fmtDate(versions[0].created_at)}{versions[0].created_by ? `, ${versions[0].created_by}` : ''}.</p>}
    </details>
  );
}

function CatcherPane() {
  const [days, setDays] = useState(7);
  const [r, setR] = useState<CatcherReport | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { setR(null); pc<CatcherReport>('GET', `/pc/agent/catcher?days=${days}`).then(setR).catch((e) => setErr(errText(e, 'Не загрузилось'))); }, [days]);
  return (
    <>
      <p className="dim">Плашки «Ловца договорённостей» по всем компаниям: сколько приняли и отклонили, почему, и 20 случайных ошибок для разбора. Обезличено: без компаний, имён, почты, телефонов и ссылок. Цель пилота — «Создать задачу» или «Взять себе» на 50 % плашек и больше.</p>
      <CatcherWords />
      <div className="pc-row pc-gap">
        {[7, 14, 30].map((d) => <button key={d} type="button" className="pc-tab" aria-pressed={days === d} onClick={() => setDays(d)}>{d} дней</button>)}
      </div>
      {err && <p className="pc-err">{err}</p>}
      {r && (
        <>
          <div className="pc-table-wrap pc-gap">
            <table className="pc-table">
              <thead><tr><th>Функция</th><th>Показано</th><th>«Да»</th><th>«Не то»</th><th>Ждут</th><th>Доля «Да»</th></tr></thead>
              <tbody>
                <tr><td>Плашки в чатах</td><td>{fmtNum(r.chat.shown)}</td><td>{fmtNum(r.chat.yes)}{r.chat.sticker ? ` (стикеров ${r.chat.sticker})` : ''}</td><td>{fmtNum(r.chat.no)}</td><td>{fmtNum(r.chat.open)}</td><td>{r.chat.yesShare == null ? '—' : `${r.chat.yesShare} %`}</td></tr>
                <tr><td>Договорённости из созвонов</td><td>{fmtNum(r.meetings.yes + r.meetings.no + r.meetings.open)}</td><td>{fmtNum(r.meetings.yes)}</td><td>{fmtNum(r.meetings.no)}</td><td>{fmtNum(r.meetings.open)}</td><td>{r.meetings.yesShare == null ? '—' : `${r.meetings.yesShare} %`}</td></tr>
              </tbody>
            </table>
          </div>
          {r.cost && (
            <p className="pc-meta">Расход ИИ на разбор сообщений: за {r.days} дней — {costText(r.cost.now)}; за {r.days} дней до этого — {costText(r.cost.before)}.</p>
          )}
          <b>«Не то» по причинам</b>
          <ul>{r.reasons.map((x) => <li key={x.reason ?? '-'}>{x.reason ? REASON[x.reason] ?? x.reason : 'без причины'} — {x.n}</li>)}{!r.reasons.length && <li className="dim">отказов нет</li>}</ul>
          <b>20 случайных ошибок</b>
          <div className="pc-table-wrap pc-gap">
            <table className="pc-table">
              <thead><tr><th>Фраза</th><th>Предложили</th><th>Причина</th></tr></thead>
              <tbody>
                {r.errors.map((e, i) => <tr key={i}><td>«{e.quote}»</td><td>{e.title}{e.mode === 'self' ? ' · себе' : e.mode === 'remind' ? ' · напоминание' : ''}{!e.hadAssignee ? ' · кому?' : ''}{!e.hadDue ? ' · срок?' : ''}</td><td>{e.reason ? REASON[e.reason] ?? e.reason : '—'}</td></tr>)}
                {!r.errors.length && <tr><td colSpan={3} className="dim">Ошибок за период нет.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

// ── #5239 п. 5: «База знаний для всех» ──
interface KbRow { slug: string; version: number; title: string; file_name: string; status: string; note: string | null; created_by_name: string | null; created_at: string; chars: number }
function KbPane() {
  const [rows, setRows] = useState<KbRow[]>([]);
  const [open, setOpen] = useState<{ slug: string; versions: KbRow[] } | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const load = useCallback(() => pc<KbRow[]>('GET', '/pc/agent/kb').then(setRows).catch((e) => setErr(errText(e, 'Не загрузилось'))), []);
  useEffect(() => { void load(); }, [load]);
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setErr(''); setDone('');
    const names: string[] = [];
    for (const f of Array.from(files)) {
      setBusy(`Загружаю ${f.name}…`);
      try {
        const r = await pc<{ version: number; unchanged: boolean }>('POST', '/pc/agent/kb', { fileName: f.name, text: await f.text() });
        names.push(r.unchanged ? `${f.name} — без изменений` : `${f.name} — версия ${r.version}`);
      } catch (e) { setErr(`${f.name}: ${errText(e, 'не загрузился')}`); break; }
    }
    setBusy(''); if (names.length) setDone(`Загружено: ${names.join(', ')}. Бот читает их во всех пространствах через пару минут, когда закончится индексация.`);
    await load();
  };
  const versions = async (slug: string) => {
    try { setOpen({ slug, versions: await pc<KbRow[]>('GET', `/pc/agent/kb/${encodeURIComponent(slug)}`) }); } catch (e) { setErr(errText(e, 'Не загрузилось')); }
  };
  const rollback = async (slug: string, version: number) => {
    if (!window.confirm(`Вернуть версию ${version}? Бот во всех пространствах будет читать её.`)) return;
    try { await pc('POST', `/pc/agent/kb/${encodeURIComponent(slug)}/rollback`, { version }); await load(); await versions(slug); } catch (e) { setErr(errText(e, 'Не вернулось')); }
  };
  const remove = async (slug: string) => {
    if (!window.confirm('Убрать файл? Бот перестанет его читать во всех пространствах. Вернуть можно из истории версий.')) return;
    try { await pc('DELETE', `/pc/agent/kb/${encodeURIComponent(slug)}`); setOpen(null); await load(); } catch (e) { setErr(errText(e, 'Не убрано')); }
  };
  const download = async (slug: string, version?: number) => {
    try {
      const f = await pc<{ file_name: string; body: string }>('GET', `/pc/agent/kb/${encodeURIComponent(slug)}/file${version ? `?version=${version}` : ''}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([f.body], { type: 'text/markdown' }));
      a.download = f.file_name; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { setErr(errText(e, 'Не скачалось')); }
  };
  return (
    <>
      <p className="dim">Файлы о QEVO (.md или .txt), которые QEVO-бот читает во всех пространствах вместе со своим справочником. Хранятся на нашем сервере, в публичный репозиторий не попадают. Файл с тем же именем заменяет прежний, прежний остаётся в истории — его можно вернуть. Менять может только человек, с кодом из приложения.</p>
      <label className="pc-btn">
        Загрузить файлы
        <input type="file" accept=".md,.txt,.markdown,text/markdown,text/plain" multiple hidden onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
      </label>
      {busy && <p className="dim">{busy}</p>}
      {done && <p>{done}</p>}
      {err && <p className="pc-err">{err}</p>}
      <div className="pc-table-wrap pc-gap">
        <table className="pc-table">
          <thead><tr><th>Файл</th><th>Заголовок</th><th>Знаков</th><th>Версия</th><th>Загрузил</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.slug}>
                <td className="pc-mono">{r.file_name}</td><td>{r.title}</td><td>{fmtNum(r.chars)}</td>
                <td>{r.version} · {fmtDate(r.created_at)}</td><td>{r.created_by_name ?? '—'}</td>
                <td className="pc-actions">
                  <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void download(r.slug)}>Скачать</button>
                  <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void versions(r.slug)}>История</button>
                  <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void remove(r.slug)}>Убрать</button>
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="dim">Файлов пока нет.</td></tr>}
          </tbody>
        </table>
      </div>
      {open && (
        <div className="pc-card pc-gap">
          <b>История: {open.slug}</b>
          <table className="pc-table">
            <tbody>
              {open.versions.map((v) => (
                <tr key={v.version}>
                  <td>Версия {v.version}</td><td>{v.status === 'active' ? 'действует' : v.status === 'removed' ? 'убрана' : 'прежняя'}</td>
                  <td>{fmtNum(v.chars)} зн.</td><td>{fmtDate(v.created_at)}</td><td>{v.created_by_name ?? '—'}</td>
                  <td className="pc-actions">
                    <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void download(open.slug, v.version)}>Скачать</button>
                    {v.status !== 'active' && <button type="button" className="pc-btn pc-btn-ghost" onClick={() => void rollback(open.slug, v.version)}>Вернуть</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
      <h3 className="pc-h-flat pc-gap">Инструменты бота ({tools.length}) — описания читает модель; версии — на вкладке «Справка и ответы»</h3>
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
