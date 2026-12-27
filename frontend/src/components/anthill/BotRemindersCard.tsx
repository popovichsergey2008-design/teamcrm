import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { fromZonedInput, toZonedInput } from '../../lib/app-tz';
import { toastSaved } from '../../lib/notifications';
import { answerReminder, botReminders, REMINDERS_CHANGED, type BotReminder, type ReminderDo } from '../../lib/reminder-answers';

const moment = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/**
 * Напоминания бота (#5661). Пришли по нажатию на уведомление — именно это напоминание сверху,
 * подсвечено: когда создано, как повторяется и что с ним сделать. Удалено — так и пишем.
 */
export function BotRemindersCard({ focusId }: { focusId?: string | null }) {
  const [list, setList] = useState<BotReminder[]>([]);
  const [focus, setFocus] = useState<BotReminder | null>(null);
  const [gone, setGone] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLElement | null>(null);

  const load = useCallback(() => {
    void botReminders.list().then(setList).catch(() => undefined);
    if (!focusId) { setFocus(null); setGone(false); return; }
    void botReminders.get(focusId).then((r) => { setFocus(r); setGone(false); })
      .catch((e) => { setFocus(null); setGone(e instanceof ApiError && e.code === 'NOT_FOUND'); });
  }, [focusId]);
  useEffect(() => {
    load();
    window.addEventListener(REMINDERS_CHANGED, load);
    return () => window.removeEventListener(REMINDERS_CHANGED, load);
  }, [load]);
  useEffect(() => { if (focus || gone) box.current?.scrollIntoView({ block: 'center' }); }, [focus?.id, gone]); // eslint-disable-line react-hooks/exhaustive-deps

  const answer = (id: string, how: ReminderDo, minutes?: number) => {
    setErr('');
    void answerReminder({ kind: 'bot', id }, how, minutes).then((t) => toastSaved(t)).catch((e) => setErr(e instanceof ApiError ? e.message : 'Не получилось'));
  };
  const rest = list.filter((r) => r.id !== focus?.id);
  if (!focus && !gone && !rest.length) return null;

  const row = (r: BotReminder, here: boolean) => (
    <div key={r.id} className={`bv-pilot bv-pilot-mine${here ? ' is-here' : ''}`}>
      <div className="bv-pilot-text bv-pilot-static">
        <b>{r.text}</b>
        <span>
          {r.repeat ? `${r.repeat} · следующий раз ${moment(r.dueAt)}` : r.active ? `один раз, ${moment(r.dueAt)}` : `было ${moment(r.dueAt)}`}
          {r.snoozedUntil ? ` · отложено до ${moment(r.snoozedUntil)}` : ''} · создано {new Date(r.createdAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}
        </span>
      </div>
      {here && <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => answer(r.id, 'done')}>Готово</button>}
      {here && <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => answer(r.id, 'snooze', 60)}>Отложить на час</button>}
      <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" aria-expanded={editing === r.id} onClick={() => setEditing((x) => (x === r.id ? null : r.id))}>Изменить</button>
      <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => answer(r.id, 'stop')}>Больше не напоминать</button>
      {editing === r.id && <EditForm r={r} onDone={() => { setEditing(null); load(); }} onCancel={() => setEditing(null)} />}
    </div>
  );

  return (
    <section className="bv-card" ref={box}>
      <div className="bv-card-h"><b>Напоминания</b></div>
      {err && <div className="error-text" role="alert">{err}</div>}
      {gone && <div className="bv-empty" role="status">Это напоминание удалено. Больше оно не придёт.</div>}
      {focus && row(focus, true)}
      {rest.map((r) => row(r, false))}
    </section>
  );
}

function EditForm({ r, onDone, onCancel }: { r: BotReminder; onDone: () => void; onCancel: () => void }) {
  const [text, setText] = useState(r.text);
  const [repeat, setRepeat] = useState(r.repeat ?? '');
  const [when, setWhen] = useState(toZonedInput(new Date(r.dueAt)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const once = !repeat.trim();
      await botReminders.edit(r.id, {
        text: text.trim(),
        ...(repeat.trim() !== (r.repeat ?? '') ? { repeat: repeat.trim() || null } : {}),
        ...(once && when ? { when: fromZonedInput(when).toISOString() } : {}),
      });
      toastSaved('Напоминание изменено');
      onDone();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); } finally { setBusy(false); }
  };
  return (
    <form className="bv-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>О чём напомнить<input className="ui-input" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} /></label>
      <label>Как повторять<input className="ui-input" value={repeat} maxLength={200} placeholder="Пусто — один раз" onChange={(e) => setRepeat(e.target.value)} /></label>
      <span className="dim">Например: каждый день в 9:00, по будням в 10:00, каждый понедельник в 9:00</span>
      {!repeat.trim() && <label>Когда<input className="ui-input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>}
      {err && <div className="error-text" role="alert">{err}</div>}
      <div>
        <button type="submit" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy || !text.trim()}>Сохранить</button>{' '}
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onCancel}>Отмена</button>
      </div>
    </form>
  );
}
