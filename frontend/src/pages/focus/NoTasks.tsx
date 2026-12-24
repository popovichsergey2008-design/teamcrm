import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { ApiError } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { focusApi, PlusDay } from './focus-api';

/**
 * #5070: на человека не поставлено ни одной задачи. Раньше Фокус показывал пустой план
 * с «Принять план», а «Выбрать задачу самостоятельно» — только после принятия. Теперь
 * сразу: почему пусто, своя задача на сегодня одной строкой и выбор задачи самому.
 */
export function NoTasks({ day, hasBacklog, onDay, onPick }: {
  day: PlusDay; hasBacklog: boolean; onDay: (d: PlusDay) => void; onPick: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const add = async () => {
    if (text.trim().length < 3) return;
    setBusy(true); setErr('');
    try {
      // тот же путь, что у первого дня: задача на меня с оценкой, место в плане и в календаре
      const r = await focusApi.firstDay({ workStart: day.workStart || '09:00', workEnd: day.workEnd || '18:00', text: text.trim() });
      onDay(r.day);
      setText('');
      toastSaved('Задача на сегодня добавлена', 'она в фокусе дня — теперь можно принять план');
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось добавить'); } finally { setBusy(false); }
  };
  return (
    <section className="fp-card fp-notasks" aria-label="На вас нет задач">
      <div className="fp-title">{hasBacklog ? 'На сегодня задач нет' : 'На вас пока не поставлено задач'}</div>
      <div className="dim">Напишите свою задачу на сегодня — она встанет в план. Или выберите задачу самостоятельно{hasBacklog ? '' : ' в общих задачах'}.</div>
      <div className="fp-acts">
        <input className="input fp-notasks-input" value={text} onChange={(e) => setText(e.target.value)} disabled={busy}
          placeholder="Что сделаете сегодня? Например: подготовить отчёт для клиента" aria-label="Своя задача на сегодня"
          onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} />
        <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || text.trim().length < 3} onClick={() => void add()}>
          <Icon name="plus" size={14} /> {busy ? 'Добавляю…' : 'Добавить на сегодня'}
        </button>
        <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onPick}><Icon name="list" size={14} /> Выбрать задачу самостоятельно</button>
      </div>
      {err && <div className="tv2-callout tv2-callout-danger" role="alert">{err}</div>}
    </section>
  );
}
