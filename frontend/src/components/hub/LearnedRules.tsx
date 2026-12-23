import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import { learnApi, type HubRule } from '../../lib/hub-api';
import { Button } from '../ui/button';
import { Textarea } from '../ui/field';
import './learned.css';

const failText = (e: unknown) => (e instanceof ApiError && e.message ? e.message : 'Не сохранилось — попробуйте ещё раз');

/** Одно правило, которое бот выписал из документа: «Верно», «Исправить», «Не использовать» (#5110). */
export function RuleRow({ rule, canEdit }: { rule: HubRule; canEdit?: boolean }) {
  const [r, setR] = useState(rule);
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const send = async (action: 'ok' | 'fix' | 'off', text?: string) => {
    setBusy(true); setErr('');
    try { setR(await learnApi.review(r.id, action, text)); setEdit(null); } catch (e) { setErr(failText(e)); } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); if (edit?.trim()) void send('fix', edit.trim()); };
  const off = r.status === 'off';
  return (
    <li className={`learn-rule${off ? ' is-off' : ''}`}>
      {edit !== null ? (
        <form className="learn-edit" onSubmit={submit}>
          <Textarea value={edit} onChange={(e) => setEdit(e.target.value)} rows={3} maxLength={600} autoFocus aria-label="Как правильно" />
          <span className="learn-acts">
            <Button type="submit" size="sm" variant="primary" disabled={busy || !edit.trim()}>Сохранить</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEdit(null)}>Отмена</Button>
          </span>
        </form>
      ) : (
        <>
          <span className="learn-text">{r.text}{r.section && <span className="learn-dim"> · {r.section}</span>}</span>
          {r.status !== 'new' && <span className="learn-state">{r.status === 'ok' ? 'верно' : r.status === 'fixed' ? 'исправлено' : 'не используется'}</span>}
          {canEdit && (
            <span className="learn-acts">
              {(r.status === 'new' || off) && <button type="button" className="link-btn" disabled={busy} onClick={() => void send('ok')}>{off ? 'Вернуть' : 'Верно'}</button>}
              {!off && <button type="button" className="link-btn" disabled={busy} onClick={() => setEdit(r.text)}>Исправить</button>}
              {!off && <button type="button" className="link-btn" disabled={busy} onClick={() => void send('off')}>Не использовать</button>}
            </span>
          )}
        </>
      )}
      {err && <span className="learn-err" role="alert">{err}</span>}
    </li>
  );
}

/** Правила одного документа — в строке Инфоцентра. */
export default function LearnedRules({ itemId, canEdit }: { itemId: string; canEdit?: boolean }) {
  const [d, setD] = useState<Awaited<ReturnType<typeof learnApi.rules>> | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { learnApi.rules(itemId).then(setD).catch((e) => setErr(failText(e))); }, [itemId]);
  if (err) return <p className="learn-err" role="alert">{err}</p>;
  if (!d) return <p className="learn-dim" role="status">Загружаю правила…</p>;
  return (
    <div className="learn-list">
      {d.summary && <p className="learn-dim">{d.summary}</p>}
      <ul>{d.rules.map((r) => <RuleRow key={r.id} rule={r} canEdit={canEdit} />)}</ul>
    </div>
  );
}
