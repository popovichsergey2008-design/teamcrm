import { useEffect, useState } from 'react';
import { ApiError } from '../../lib/api';
import { learnApi, type HubDigest } from '../../lib/hub-api';
import { Button } from '../ui/button';
import OcrText from '../OcrText';
import { RuleRow } from './LearnedRules';

const FIRST = 5;

function FileRules({ f, open }: { f: HubDigest['files'][number]; open: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? f.rules : f.rules.slice(0, FIRST);
  return (
    <details className="learn-file" open={open}>
      <summary><b>{f.title}</b> <span className="learn-dim">· {f.project} · правил: {f.rules.length}</span></summary>
      <div className="learn-list">
        {f.summary && <p className="learn-dim">{f.summary}</p>}
        <ul>{shown.map((r) => <RuleRow key={r.id} rule={r} canEdit />)}</ul>
        {f.rules.length > FIRST && <button type="button" className="link-btn" onClick={() => setAll(!all)}>{all ? 'Свернуть' : `Показать все: ${f.rules.length}`}</button>}
      </div>
    </details>
  );
}

/**
 * «Что я выучил» под сообщением бота в «Заметках» (#5110): правила по файлам с кнопками, противоречия,
 * предложения навыков и файлы, которые прочитать не удалось.
 */
export default function LearnDigestCard({ id }: { id: string }) {
  const [d, setD] = useState<HubDigest | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const load = () => learnApi.digest(id).then(setD).catch((e) => setErr(e instanceof ApiError && e.message ? e.message : 'Сводка не загрузилась'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [id]);
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setErr('');
    try { await fn(); await load(); } catch (e) { setErr(e instanceof ApiError && e.message ? e.message : 'Не сохранилось — попробуйте ещё раз'); } finally { setBusy(''); }
  };
  if (!d) return err ? <p className="learn-err" role="alert">{err}</p> : null;
  return (
    <div className="learn-card">
      {d.conflicts.map((c) => (
        <section key={c.id} className="learn-conflict">
          <b>Файлы противоречат друг другу{c.topic ? `: ${c.topic}` : ''}</b>
          {([['a', c.a], ['b', c.b]] as const).map(([k, x]) => (
            <div key={k} className="learn-side">
              <span className="learn-text">{x.text}<span className="learn-dim"> · {x.title}</span></span>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void act(c.id, () => learnApi.resolve(c.id, k))}>Верно это</Button>
            </div>
          ))}
          <button type="button" className="link-btn" disabled={!!busy} onClick={() => void act(c.id, () => learnApi.resolve(c.id, 'none'))}>Это не противоречие</button>
        </section>
      ))}
      {d.files.map((f, i) => <FileRules key={f.itemId} f={f} open={i === 0} />)}
      {d.skills.map((s) => (
        <section key={s.id} className="learn-conflict">
          <b>Навык «{s.name}»</b>
          <span className="learn-dim">По документу «{s.title}». {s.when}</span>
          <ol>{s.steps.map((x, i) => <li key={i}>{x}</li>)}</ol>
          {s.status === 'created' ? <span className="learn-state">Навык создан — он у бота в «Навыках»</span> : (
            <span className="learn-acts">
              <Button size="sm" variant="primary" disabled={!!busy} onClick={() => void act(s.id, () => learnApi.skill(s.id, 'create'))}>Создать навык</Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act(s.id, () => learnApi.skill(s.id, 'dismiss'))}>Не нужно</Button>
            </span>
          )}
        </section>
      ))}
      {d.unread.some((u) => u.fileId) && (
        <details className="learn-file">
          <summary><b>Не прочитано</b> <span className="learn-dim">· файлов: {d.unread.length}</span></summary>
          <ul>{d.unread.map((u) => (
            <li key={u.itemId} className="learn-rule">
              <span className="learn-text">{u.title}<span className="learn-dim"> · {u.reason}</span></span>
              {u.fileId && u.canRecognize && <OcrText fileId={u.fileId} />}
            </li>
          ))}</ul>
        </details>
      )}
      {err && <p className="learn-err" role="alert">{err}</p>}
    </div>
  );
}
