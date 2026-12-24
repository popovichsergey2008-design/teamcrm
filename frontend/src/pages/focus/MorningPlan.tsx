import { isTouch } from '../../lib/region';
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { TaskLink } from '../../components/TaskLink';
import { confirmAction } from '../../components/ui/dialog';
import { ApiError, request } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { navigate } from '../../lib/router';
import { clock } from '../../lib/region';
import { dur, focusApi, hm, perTasks, PlusDay, DaySlot } from './focus-api';

/**
 * Утро (#4891, п. 1, 1а, 2): бриф в 2–3 предложения, ёмкость дня (рабочий день − встречи =
 * доступно; запланировано и резерв), полоса дня, таймлайн по часам. «Принять план» ставит
 * блоки задач в календарь. Перегруз — с конкретным предложением; принять перегруженный
 * план можно только через «Всё равно оставить». Сроки и даты меняются только по «Применить».
 */
export function MorningPlan({ day, accepted, busy, onDay, onEdit, onRefresh, onReload }: {
  day: PlusDay; accepted: boolean; busy: boolean;
  onDay: (d: PlusDay) => void; onEdit: () => void; onRefresh: () => void; onReload: () => void;
}) {
  const [err, setErr] = useState('');
  const [why, setWhy] = useState(false);
  const [overdue, setOverdue] = useState<{ taskId: string; title: string; startsAt: string; endsAt: string; label: string }[] | null>(null);
  const [working, setWorking] = useState(false);
  const c = day.capacity;
  const run = async (fn: () => Promise<unknown>) => {
    setWorking(true); setErr('');
    try { await fn(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось'); } finally { setWorking(false); }
  };
  const accept = () => run(async () => {
    if (c.overloadMin > 0) {
      const ok = await confirmAction({
        title: `День перегружен на ${dur(c.overloadMin)}`,
        description: day.overload ? `Можно перенести «${day.overload.title}» на ${day.overload.label} — там есть место.` : 'Задач больше, чем свободного времени.',
        confirmLabel: 'Всё равно оставить', cancelLabel: 'Отмена',
      });
      if (!ok) return;
      onDay(await focusApi.acceptAnyway());
    } else onDay(await focusApi.accept());
    window.dispatchEvent(new Event('teamcrm:tasks-changed'));
    toastSaved('План принят', 'задачи поставлены в календарь');
  });
  const total = Math.max(1, c.workMin);
  const seg = (min: number) => `${Math.max(0, (min / total) * 100)}%`;

  if (day.dayOff) {
    return (
      <section className="fp-card" aria-label="Выходной">
        <div className="fp-title">Сегодня выходной — планирование выключено</div>
        {day.nextWorkday && <div className="dim">Следующий рабочий день: {day.nextWorkday.label}.</div>}
        <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => navigate({ section: 'calendar' })}><Icon name="calendar" size={14} /> Спланировать следующий рабочий день</button>
      </section>
    );
  }

  return (
    <section className="fp-morning" aria-label="План дня">
      <div className="fp-card fp-main">
        <div className="fp-head">
          <div className="dim fp-small">рабочий день {clock(day.workStart)}–{clock(day.workEnd)}</div>
          <button type="button" className="fp-refresh dim" title="Обновить план" onClick={onReload}>план обновлён {hm(day.updatedAt)} <Icon name="refresh" size={12} /></button>
        </div>
        {day.brief.yesterday && <div className="dim fp-small">{day.brief.yesterday}</div>}
        <p className="fp-brief">{day.brief.text}</p>
        <div className="fp-nums">
          <div><b>{dur(c.workMin)}</b><span>{c.started ? 'до конца дня' : 'рабочий день'}</span></div>
          <div><b>{dur(c.meetingMin)}</b><span>встречи (уже вычтены)</span></div>
          {/* #4951: «что это за задачи» — плитки ведут к плану по часам, где каждый блок открывается */}
          <button type="button" className="fp-num-link" onClick={showTimeline} title="Показать задачи дня по часам"><b>{dur(c.plannedMin)}</b><span>запланировано</span></button>
          {c.overloadMin > 0
            ? <button type="button" className="fp-num-link bad" onClick={showTimeline} title="Показать задачи дня по часам"><b>−{dur(c.overloadMin)}</b><span>не помещается</span></button>
            : <button type="button" className="fp-num-link ok" onClick={showTimeline} title="Свободное время в плане по часам"><b>{dur(c.reserveMin)}</b><span>резерв</span></button>}
        </div>
        <div className="fp-bar" aria-hidden="true">
          <span className="meet" style={{ width: seg(c.meetingMin) }} />
          <span className="deep" style={{ width: seg(Math.min(c.plannedMin, c.availableMin)) }} />
          <span className="rev" style={{ width: seg(c.reviewsMin) }} />
        </div>
        <div className="fp-legend dim"><span><i className="meet" />встречи</span><span><i className="deep" />работа без отвлечений</span><span><i className="rev" />проверки и решения</span><span><i className="res" />резерв</span></div>

        {c.overloadMin > 0 && (
          <div className="fp-warn" role="status">
            <b>День перегружен на {dur(c.overloadMin)}.</b>
            {day.overload ? <> Перенести «<TaskLink taskId={day.overload.taskId}>{day.overload.title}</TaskLink>» на {day.overload.label} — там есть место.
              <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={working} onClick={() => void run(async () => { onDay(await focusApi.overload()); toastSaved('Перенесено', `${day.overload!.title} → ${day.overload!.label}`); })}>Перенести</button></>
              : ' Уберите задачу из тройки или сократите оценку.'}
          </div>
        )}
        {day.overdue.length > 0 && (
          <div className="fp-overdue">
            <span><Icon name="alert" size={13} /> Просрочено вне плана: {day.overdue.length}</span>
            {!overdue ? (
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={working} onClick={() => void run(async () => setOverdue((await focusApi.overduePreview()).placements))}>Разложить по дням</button>
            ) : (
              <div className="fp-preview">
                {overdue.length ? overdue.map((p) => <div key={p.taskId} className="fp-small"><TaskLink taskId={p.taskId}>{p.title}</TaskLink> → <b>{p.label}</b></div>) : <div className="dim fp-small">Свободных окон в ближайшие дни нет.</div>}
                <div className="fp-acts">
                  {overdue.length > 0 && <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={working} onClick={() => void run(async () => { await focusApi.overdueApply(overdue); setOverdue(null); toastSaved('Разложено по дням', 'сроки задач не менялись'); onReload(); })}>Применить</button>}
                  <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setOverdue(null)}>Отмена</button>
                  <span className="dim fp-small">сроки не меняются — только время в календаре</span>
                </div>
              </div>
            )}
          </div>
        )}

        {!accepted && (
          <div className="fp-acts">
            <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || working} onClick={() => void accept()}>Принять план</button>
            <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onEdit}>Изменить</button>
            <button type="button" className="ui-btn ui-btn-outline ui-btn-md" disabled={busy} onClick={onRefresh}>Пересмотреть с ИИ</button>
            {/* #4979: «Прослушать» убрана — голос браузера читал план с искажениями и неверными ударениями */}
          </div>
        )}
        <button type="button" className="fp-link" aria-expanded={why} onClick={() => setWhy((v) => !v)}>Почему такой план</button>
        {why && (
          <div className="fp-why">
            {day.why.map((w) => (
              <div key={w.rank}><b>#{w.rank} <TaskLink taskId={w.taskId}>{w.title}</TaskLink></b><div className="dim fp-small">{[...w.reasons, w.deadline].join(' · ')}</div></div>
            ))}
            {day.notIncluded.length > 0 && <div className="fp-small"><b>Не вошло в план:</b> {day.notIncluded.map((n, i) => <span key={i}>{i > 0 ? '; ' : ''}<TaskLink taskId={n.taskId}>{n.title}</TaskLink> — {n.why}</span>)}</div>}
          </div>
        )}
        {err && <div className="tv2-callout tv2-callout-danger" role="alert">{err}</div>}
      </div>
      <Timeline slots={day.timeline} onMoved={onReload} />
    </section>
  );
}

/** #4951: плитки «запланировано» / «резерв» — к плану по часам с подсветкой. */
function showTimeline() {
  const el = document.getElementById('fp-timeline');
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('fp-flash');
  window.setTimeout(() => el.classList.remove('fp-flash'), 1600);
}

/** #4951: блок дня по щелчку — задача, встреча (календарь) или разбор решений. */
function openSlot(s: DaySlot) {
  if (s.kind === 'task' && s.taskId && s.projectId) navigate({ section: 'projects', projectId: String(s.projectId), taskId: String(s.taskId) });
  else if (s.kind === 'meeting') navigate({ section: 'calendar' });
  else if (s.kind === 'reviews') window.dispatchEvent(new Event('teamcrm:focus-review'));
}

/** Таймлайн дня: задачи в свободных окнах между встречами; задачу можно перетащить на другое время. */
export function Timeline({ slots, onMoved }: { slots: DaySlot[]; onMoved: () => void }) {
  const [drag, setDrag] = useState<DaySlot | null>(null);
  const drop = async (target: DaySlot) => {
    if (!drag || !drag.taskId || drag === target) return;
    const len = Date.parse(drag.endsAt) - Date.parse(drag.startsAt);
    const start = Date.parse(target.startsAt);
    try {
      const body = { startsAt: new Date(start).toISOString(), endsAt: new Date(start + len).toISOString() };
      // у задачи уже есть блок на сегодня — двигаем его, второй не заводим
      const own = (await request<{ id: string; startsAt: string; endsAt: string }[]>('GET', `/calendar/blocks/task/${drag.taskId}`).catch(() => []))
        .find((b) => Date.parse(b.endsAt) > Date.now() && Date.parse(b.startsAt) < Date.now() + 86_400_000);
      if (own) await request('PATCH', `/calendar/blocks/${own.id}`, body);
      else await request('POST', '/calendar/blocks', { kind: 'task', taskId: drag.taskId, ...body });
      toastSaved('Перенесено', `${drag.title} — ${hm(new Date(start).toISOString())}`);
      onMoved();
    } catch (e) { toastSaved('Не получилось', e instanceof ApiError ? e.message : ''); }
    setDrag(null);
  };
  return (
    <aside className="fp-card fp-timeline" id="fp-timeline" aria-label="План на сегодня по часам">
      <div className="fp-title">План на сегодня</div>
      {slots.map((s, i) => (
        <div key={`${s.kind}${i}`} className="fp-tl-row"
          onDragOver={(e) => { if (drag && s.kind === 'reserve') e.preventDefault(); }}
          onDrop={() => void drop(s)}>
          <span className="fp-tl-time dim">{hm(s.startsAt)}</span>
          <span className={`fp-tl-slot ${s.kind}${s.kind === 'task' || s.kind === 'meeting' || s.kind === 'reviews' ? ' is-link' : ''}`}
            draggable={s.kind === 'task'} onDragStart={() => setDrag(s)} onDragEnd={() => setDrag(null)}
            role={s.kind === 'task' || s.kind === 'meeting' || s.kind === 'reviews' ? 'button' : undefined}
            tabIndex={s.kind === 'task' || s.kind === 'meeting' || s.kind === 'reviews' ? 0 : undefined}
            onClick={() => openSlot(s)} onKeyDown={(e) => { if (e.key === 'Enter') openSlot(s); }}
            title={s.kind === 'task' ? 'Открыть задачу · перетащите на резерв, чтобы перенести' : s.kind === 'meeting' ? 'Открыть в календаре' : s.kind === 'reviews' ? 'Начать разбор решений' : undefined}>
            <b>{s.kind === 'reviews' ? `Проверки и решения` : s.title}</b>
            <span className="dim fp-small">
              {s.kind === 'reviews' ? perTasks(Math.round((Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60000), s.count ?? 0)
                : `${s.kind === 'task' ? 'работа без отвлечений · ' : ''}${s.estimated ? 'примерно ' : ''}${dur(Math.round((Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60000))}`}
            </span>
          </span>
        </div>
      ))}
      {!slots.length && <div className="dim fp-small">Встреч и задач на сегодня нет.</div>}
      <div className="dim fp-small">{isTouch() ? 'нажмите на задачу или встречу, чтобы открыть' : 'щелчок открывает задачу или встречу · блоки можно перетаскивать на резерв'}</div>
    </aside>
  );
}
