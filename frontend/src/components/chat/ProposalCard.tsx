import { fromZonedInput, toZonedInput } from '../../lib/app-tz';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { DatePicker } from '../DatePicker';
import { ApiError, request } from '../../lib/api';
import { getSocket } from '../../lib/socket';
import { navigate } from '../../lib/router';
import './proposal.css';

interface Proposal {
  id: string; chatId: string; status: 'open' | 'scheduled' | 'cancelled'; topic: string | null; minutes: number; isAuthor: boolean;
  /** #5463: участник закрыл карточку у себя. */
  hidden?: boolean;
  members: { id: string; name: string; voted: boolean }[];
  slots: { index: number; startsAt: string; endsAt: string; label: string; votes: number; mine: boolean }[];
  event: { id: string; title: string; label: string; agenda: string | null } | null;
}

/**
 * Встреча прямо из чата (#4892, п. 5): QEVO AI предложил три слота, участники
 * голосуют кнопками — видно число голосов. Ответили все или автор нажал «Назначить» —
 * встреча создаётся, и в чат приходит подтверждение со ссылкой в календарь.
 */
/** ISO → «YYYY-MM-DDTHH:mm» в часах устройства — формат поля DatePicker. */
// #5424: в поясе профиля
const localValue = (iso: string) => toZonedInput(new Date(iso));

export default function ProposalCard({ id, body }: { id: string; body: string }) {
  const [p, setP] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // #5336: «Другое время» — точные дата и время (не только предложенные слоты) и длительность
  const [own, setOwn] = useState<{ at: string; minutes: number } | null>(null);
  const load = useCallback(() => request<Proposal>('GET', `/calendar/plus/proposals/${id}`).then(setP).catch(() => undefined), [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const s = getSocket();
    const on = (e: { proposalId?: string }) => { if (String(e?.proposalId) === id) void load(); };
    s.on('chat.proposal', on);
    return () => { s.off('chat.proposal', on); };
  }, [id, load]);

  const act = async (path: string, index: number, extra?: Record<string, unknown>) => {
    setBusy(true); setErr('');
    try { setP(await request<Proposal>('POST', `/calendar/plus/proposals/${id}/${path}`, { index, ...extra })); setOwn(null); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось'); }
    finally { setBusy(false); }
  };

  const confirm = body.startsWith('✓');
  const openCalendar = () => { if (p?.event) navigate({ section: 'calendar' }); };

  if (confirm) {
    const [head, ...rest] = body.split('\n');
    return (
      <div className="prop-card prop-done">
        <div><b>✓ Встреча назначена:</b> {head.replace(/^✓\s*Встреча назначена:\s*/, '')}</div>
        <div className="prop-sub">
          {rest.join(' ')}{p?.event && <> · <button type="button" className="prop-link" onClick={openCalendar}>открыть в календаре</button></>}
        </div>
      </div>
    );
  }

  // #5496 п. 2: прошедшее время не предлагаем — ни голосовать, ни назначить
  const slots = (p?.slots ?? []).filter((s) => p?.status !== 'open' || Date.parse(s.startsAt) > Date.now());
  const voted = p?.members.filter((m) => m.voted).length ?? 0;
  // #5463: закрыли крестиком — автор снял предложение, участник скрыл у себя
  if (p?.hidden) return null;
  if (p?.status === 'cancelled') return <div className="prop-card prop-sub">Предложение встречи снято</div>;
  const close = async () => {
    setBusy(true); setErr('');
    try { setP(await request<Proposal>('POST', `/calendar/plus/proposals/${id}/close`, {})); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось'); }
    finally { setBusy(false); }
  };
  return (
    <div className="prop-card">
      {p && p.status === 'open' && (
        <button type="button" className="prop-close ui-btn ui-btn-ghost ui-btn-icon-sm" disabled={busy} onClick={() => void close()}
          title={p.isAuthor ? 'Не нужна встреча — убрать предложение' : 'Скрыть у себя'} aria-label={p.isAuthor ? 'Убрать предложение встречи' : 'Скрыть предложение у себя'}>
          <Icon name="close" size={14} />
        </button>
      )}
      {/* #5172: в «Заметках» и чате с одним человеком — личное событие, голосовать не с кем */}
      <div className="prop-head"><span className="prop-badge">QEVO-бот</span> {p ? (p.members.length < 2 ? 'Добавить в календарь?' : `Похоже на встречу. Свободны ${p.members.length === 2 ? 'оба' : p.members.length === 3 ? 'все трое' : `все ${p.members.length}`}:`) : body}</div>
      {p && (
        <>
          <div className="prop-slots">
            {!slots.length && <span className="prop-sub">Предложенное время уже прошло{p.isAuthor ? ' — выберите другое' : ''}.</span>}
            {slots.map((s) => (
              <button key={s.index} type="button" className={`prop-slot${s.mine ? ' mine' : ''}`} disabled={busy || p.status !== 'open'}
                onClick={() => void act('vote', s.index)} title={s.mine ? 'Снять голос' : 'Мне подходит'}>
                {s.label}{s.votes ? ` · ${s.votes} ✓` : ''}
              </button>
            ))}
          </div>
          <div className="prop-sub">
            {p.members.length < 2
              ? <>Только вы · {p.minutes} мин · без «Да» событие не создаётся</>
              : <>Участники из чата · {p.minutes} мин · ссылка на звонок будет создана · ответили {voted} из {p.members.length}</>}
            {p.status === 'scheduled' && ' · встреча назначена'}
          </div>
          {p.isAuthor && p.status === 'open' && (
            <div className="prop-actions">
              {!!slots.length && <span className="prop-sub">{p.members.length < 2 ? 'Да, в календарь:' : 'Назначить сейчас:'}</span>}
              {slots.map((s) => (
                <button key={s.index} type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy} onClick={() => void act('schedule', s.index)}>{s.label}</button>
              ))}
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy} aria-expanded={!!own}
                onClick={() => setOwn(own ? null : { at: slots[0]?.startsAt ? localValue(slots[0].startsAt) : '', minutes: p.minutes })}>
                Другое время
              </button>
              {own && (
                <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, width: '100%' }}>
                  <DatePicker withTime value={own.at} onChange={(v) => setOwn({ ...own, at: v })} ariaLabel="Дата и время встречи" />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <input type="number" className="ui-input" min={5} max={720} step={5} value={own.minutes} style={{ width: 76 }}
                      aria-label="Длительность, минут" onChange={(e) => setOwn({ ...own, minutes: Number(e.target.value) || 0 })} />
                    мин
                  </label>
                  <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy || !own.at || own.minutes < 5}
                    onClick={() => void act('schedule', 0, { startsAt: fromZonedInput(own.at).toISOString(), minutes: own.minutes })}>
                    Назначить
                  </button>
                </span>
              )}
              <button type="button" className="prop-link" onClick={() => void request('POST', '/calendar/plus/proposals/mute', { chatId: p.chatId }).then(() => setErr('Больше не предложу в этом чате. Вызвать вручную — /встреча'))}>
                не предлагать в этом чате
              </button>
            </div>
          )}
        </>
      )}
      {err && <div className="prop-sub"><Icon name="info" size={12} /> {err}</div>}
    </div>
  );
}
