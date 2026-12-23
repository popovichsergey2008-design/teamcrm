import { appToday, fromZonedInput, toZonedInput } from '../../lib/app-tz';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { ApiError, request } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { confirmAction } from '../ui/dialog';

interface Entry { id: string; userId: string; name: string; start: string; end: string | null; sec: number; manual: boolean; editedAt: string | null; note: string | null; mine: boolean }
interface Detail { totalSec: number; byUser: { userId: string; name: string; sec: number }[]; estimateHours: number | null; canSeeTeam: boolean; entries: Entry[] }

const hm = (sec: number) => { const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60); return h ? `${h} ч${m ? ` ${m} мин` : ''}` : `${m} мин`; };
// #5488: в поясе профиля — как и подписи дат рядом
const dayIso = (d: Date) => appToday(d);
const timeOf = (d: Date) => toZonedInput(d).slice(11);
const dayShort = (d: Date) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
const when = (s: string, e: string | null) => {
  const a = new Date(s);
  if (!e) return `${dayShort(a)}, ${timeOf(a)} — идёт`;
  const b = new Date(e);
  // #5421: отрезок через полночь — с датой конца, иначе «2 нояб., 15:42–09:19» читалось как один день
  return dayIso(a) === dayIso(b) ? `${dayShort(a)}, ${timeOf(a)}–${timeOf(b)}` : `${dayShort(a)}, ${timeOf(a)} — ${dayShort(b)}, ${timeOf(b)}`;
};

/**
 * #5406: учёт времени в карточке — сколько всего и кто сколько, план/факт, отрезки.
 * Свои отрезки можно добавить задним числом, исправить и удалить (пометка «вручную»).
 * Руководитель видит отрезки всей команды, сотрудник — свои.
 */
export default function TimeEntries({ taskId, estimate, refreshKey }: { taskId: string; estimate: string; refreshKey?: number }) {
  const [d, setD] = useState<Detail | null>(null);
  const [form, setForm] = useState<{ id?: string; date: string; from: string; to: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(() => request<Detail>('GET', `/tasks/${taskId}/time/detail`).then(setD).catch(() => undefined), [taskId]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const est = Number(String(estimate).replace(',', '.')) || d?.estimateHours || 0;
  const spent = d?.totalSec ?? 0;
  const pct = est ? Math.round((spent / 3600 / est) * 100) : null;

  const save = async () => {
    if (!form) return;
    const start = fromZonedInput(`${form.date}T${form.from}`); const end = fromZonedInput(`${form.date}T${form.to}`);
    if (end <= start) { setErr('Конец должен быть позже начала'); return; }
    setBusy(true); setErr('');
    try {
      const body = { start: start.toISOString(), end: end.toISOString(), note: form.note.trim() || null };
      if (form.id) await request('PATCH', `/time/${form.id}`, body);
      else await request('POST', `/tasks/${taskId}/time`, body);
      setForm(null); toastSaved(form.id ? 'Время исправлено' : 'Время добавлено', `${hm((end.getTime() - start.getTime()) / 1000)} · отмечено «вручную»`);
      void load();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось сохранить'); } finally { setBusy(false); }
  };
  const remove = async (e: Entry) => {
    if (!(await confirmAction({ title: 'Удалить отрезок времени?', description: `${when(e.start, e.end)} · ${hm(e.sec)}`, confirmLabel: 'Удалить', danger: true }))) return;
    try { await request('DELETE', `/time/${e.id}`); void load(); } catch (x) { toastSaved('Не получилось удалить', x instanceof ApiError ? x.message : ''); }
  };
  const edit = (e: Entry) => { const a = new Date(e.start); const b = e.end ? new Date(e.end) : new Date(); setErr(''); setForm({ id: e.id, date: dayIso(a), from: timeOf(a), to: timeOf(b), note: e.note ?? '' }); };
  const add = () => { const now = new Date(); const back = new Date(now.getTime() - 3600_000); setErr(''); setForm({ date: dayIso(back), from: timeOf(back), to: timeOf(now), note: '' }); };

  const small: React.CSSProperties = { fontSize: 13 };
  const entries = d?.entries ?? [];
  return (
    <>
      {est > 0 && (
        <div className="ts-row">
          <span className="ts-k">План / факт</span>
          <span>
            {String(est).replace('.', ',')} ч / {hm(spent)}{' '}
            {pct !== null && <span className={pct > 100 ? 'error-text' : 'dim'} style={{ marginLeft: 6, ...small }}>{pct}% плана{pct > 100 ? ' — больше оценки' : ''}</span>}
          </span>
        </div>
      )}
      {/* #5421 п. 1: кто сколько — по строке на человека */}
      {d && d.byUser.length > 0 && (
        <div className="ts-row">
          <span className="ts-k">Кто сколько</span>
          <span className="te-people">
            {d.byUser.map((u) => <span key={u.userId}>{u.name} — <b>{hm(u.sec)}</b></span>)}
          </span>
        </div>
      )}
      <div className="ts-row te-block">
        <span className="ts-k">Отрезки{entries.length ? ` · ${entries.length}` : ''}</span>
        <div className="te-list">
          {!entries.length && <span className="dim" style={small}>Пока нет — запустите таймер или добавьте время вручную.</span>}
          {entries.slice(0, 50).map((e) => (
            <div key={e.id} className="te-item">
              <span className="te-when">{when(e.start, e.end)}</span>
              <b>{hm(e.sec)}</b>
              {d?.canSeeTeam && <span className="dim">{e.name}</span>}
              {e.manual && <span className="te-tag" title={e.editedAt ? `правлено ${new Date(e.editedAt).toLocaleString('ru-RU')}` : 'добавлено вручную'}>вручную</span>}
              {e.note && <span className="dim">· {e.note}</span>}
              {e.mine && e.end && (
                <span className="te-acts">
                  <button type="button" className="ts-link" onClick={() => edit(e)}><Icon name="edit" size={13} /> Исправить</button>
                  <button type="button" className="ts-link" onClick={() => void remove(e)}><Icon name="trash" size={13} /> Удалить</button>
                </span>
              )}
            </div>
          ))}
          {/* #5421 п. 2: одна строка — дата, с, по */}
          {form ? (
            <div className="te-form">
              <label className="te-f"><span>Дата</span><input type="date" className="ui-input ui-input-sm" value={form.date} max={dayIso(new Date())} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
              <label className="te-f"><span>с</span><input type="time" className="ui-input ui-input-sm" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></label>
              <label className="te-f"><span>по</span><input type="time" className="ui-input ui-input-sm" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></label>
              <input className="ui-input ui-input-sm te-note" value={form.note} maxLength={500} placeholder="что делали (необязательно)" onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label="Комментарий" />
              <span className="te-form-btns">
                <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy} onClick={() => void save()}>{form.id ? 'Сохранить' : 'Добавить'}</button>
                <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setForm(null)}>Отмена</button>
              </span>
              {err && <span className="error-text" style={small}>{err}</span>}
            </div>
          ) : (
            <div><button type="button" className="ts-link" onClick={add}><Icon name="plus" size={13} /> Добавить время вручную</button></div>
          )}
        </div>
      </div>
    </>
  );
}
