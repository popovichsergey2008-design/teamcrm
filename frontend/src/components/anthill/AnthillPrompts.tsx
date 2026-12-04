import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { api, ApiError } from '../../lib/api';
import { confirmAction } from '../ui/dialog';

interface Tpl { key: string; title: string; description: string | null; customized: boolean; activeVersion: number | null; updatedAt: string | null }
interface Ver { id: string; version: number; body: string; status: string; note: string | null; createdAt: string; createdBy: string | null }

const GROUPS: { title: string; test: (k: string) => boolean }[] = [
  { title: 'QEVO-бот', test: (k) => k.startsWith('anthill.') },
  { title: 'Постановка задач и встреч по фразе', test: (k) => k.startsWith('nl.') },
  { title: 'Остальные инструкции ИИ', test: () => true },
];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '');

/**
 * #5127: «Настройки бота → Промпты» — инструкции, по которым бот думает и отвечает, читаются
 * и правятся здесь, без программиста. Правка — новая версия, включается сразу; история
 * хранится, к любой версии можно вернуться; «исходный текст» — версия 1 (из кода).
 * Что именно участвовало в конкретном ответе, видно под ответом в «Как бот думал».
 */
export function AnthillPrompts({ initialKey }: { initialKey?: string | null }) {
  const [rows, setRows] = useState<Tpl[]>([]);
  const [key, setKey] = useState<string | null>(initialKey ?? null);
  const [versions, setVersions] = useState<Ver[]>([]);
  const [body, setBody] = useState('');
  const [note, setNote] = useState('');
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(() => { api.prompts().then((r) => setRows(r as Tpl[])).catch(() => undefined); }, []);
  useEffect(() => load(), [load]);

  const open = useCallback(async (k: string) => {
    setKey(k); setErr(''); setDone(''); setHistory(false); setNote('');
    try {
      const v = await api.promptVersions(k);
      const list: Ver[] = v.versions ?? [];
      setVersions(list);
      setBody(list.find((x) => x.status === 'active')?.body ?? '');
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Промпт не загрузился'); }
  }, []);
  useEffect(() => { if (initialKey) void open(initialKey); }, [initialKey, open]);

  const active = versions.find((v) => v.status === 'active') ?? null;
  const changed = !!active && body.trim() !== active.body.trim();
  const tpl = rows.find((r) => r.key === key) ?? null;

  const save = async () => {
    if (!key || !changed) return;
    setBusy(true); setErr(''); setDone('');
    try {
      const v = await api.promptCreateVersion(key, { body: body.trim(), note: note.trim() || undefined });
      await api.promptActivate(key, v.version);
      setDone(`Включена версия ${v.version}. Бот уже отвечает по ней — проверьте в чате.`);
      setNote('');
      await open(key); load();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); }
    finally { setBusy(false); }
  };
  const activate = async (v: number) => {
    if (!key) return;
    if (!(await confirmAction({ title: `Включить версию ${v}?`, description: 'Бот сразу начнёт отвечать по ней.', confirmLabel: 'Включить' }))) return;
    setBusy(true); setErr('');
    try { await api.promptActivate(key, v); setDone(`Включена версия ${v}.`); await open(key); load(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не включилось'); }
    finally { setBusy(false); }
  };

  if (!key) {
    return (
      <div className="bv-prompts">
        {GROUPS.map((g, gi) => {
          const items = rows.filter((r) => g.test(r.key) && !GROUPS.slice(0, gi).some((p) => p.test(r.key)));
          if (!items.length) return null;
          return (
            <div key={g.title} className="bv-group">
              <div className="bv-group-head">{g.title}</div>
              {items.map((r) => (
                <button key={r.key} type="button" className="bv-prompt" onClick={() => void open(r.key)}>
                  <span className="bv-prompt-title">{r.title}{r.customized && <span className="bv-badge">изменён</span>}</span>
                  {r.description && <span className="bv-prompt-desc">{r.description}</span>}
                  <span className="dim bv-prompt-meta">версия {r.activeVersion ?? '—'}{r.updatedAt ? ` · ${when(r.updatedAt)}` : ''}</span>
                </button>
              ))}
            </div>
          );
        })}
        {!rows.length && <div className="bv-empty">Промпты появятся после первого запуска бота.</div>}
      </div>
    );
  }

  return (
    <div className="bv-prompts">
      <button type="button" className="bv-more" onClick={() => { setKey(null); setDone(''); }}><Icon name="arrow-left" size={14} /> Все промпты</button>
      <h3 className="bv-prompt-h">{tpl?.title ?? key}</h3>
      {tpl?.description && <p className="bv-sub">{tpl.description}</p>}
      <p className="dim bv-prompt-hint">
        Пишите как человеку, который будет исполнять инструкцию: что делать, чего не делать, в каком виде ответ.
        Слова в фигурных скобках вида {'{{имя}}'} система подставляет сама — их лучше не трогать.
      </p>
      <textarea className="input bv-prompt-text" rows={16} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
      <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Что изменили и зачем (останется в истории)" maxLength={500} />
      <div className="bv-form-acts">
        <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy || !changed || body.trim().length < 20} onClick={() => void save()}>Сохранить и включить</button>
        {active && changed && <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setBody(active.body)}>Отменить правку</button>}
        {tpl?.customized && active && active.version !== 1 && (
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy} onClick={() => void activate(1)}>Вернуть исходный текст</button>
        )}
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setHistory((v) => !v)}>{history ? 'Скрыть историю' : `История (${versions.length})`}</button>
      </div>
      {done && <div className="bv-prompt-done">{done}</div>}
      {err && <div className="error-text">{err}</div>}
      {history && (
        <ul className="bv-prompt-history">
          {[...versions].sort((a, b) => b.version - a.version).map((v) => (
            <li key={v.id}>
              <b>Версия {v.version}</b>{v.status === 'active' ? ' — сейчас включена' : ''}
              <span className="dim"> · {when(v.createdAt)}{v.note ? ` · ${v.note}` : ''}</span>
              {v.status !== 'active' && (
                <>
                  {' '}<button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setBody(v.body)}>Показать текст</button>
                  <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy} onClick={() => void activate(v.version)}>Включить</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
