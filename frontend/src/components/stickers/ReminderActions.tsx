import { useState } from 'react';
import { ApiError } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { answerReminder, reminderOf, type ReminderDo } from '../../lib/reminder-answers';
import './stickers.css';

/**
 * #5661: ответить на напоминание прямо в нём — «Готово», «Отложить», «Открыть»; у напоминания бота
 * ещё «Изменить» и «Больше не напоминать». Внутри всплывашки-кнопки, поэтому span с ролью.
 */
export default function ReminderActions({ path, onAnswered, onOpen }: { path: string; onAnswered: () => void; onOpen: () => void }) {
  const what = reminderOf(path);
  const [later, setLater] = useState(false);
  const act = (label: string, run: () => void) => (
    <span key={label} className="rem-act" role="button" tabIndex={0}
      onClick={(e) => { e.stopPropagation(); run(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); run(); } }}>{label}</span>
  );
  const answer = (how: ReminderDo, minutes?: number) => {
    void answerReminder(what!, how, minutes)
      .then((text) => { toastSaved(text); onAnswered(); })
      .catch((e) => toastSaved('Не получилось', e instanceof ApiError ? e.message : ''));
  };
  if (!what) return <span className="rem-acts">{act('Открыть', onOpen)}</span>;
  if (later) {
    return (
      <span className="rem-acts">
        {act('на 15 минут', () => answer('snooze', 15))}
        {act('на час', () => answer('snooze', 60))}
        {act('назад', () => setLater(false))}
      </span>
    );
  }
  return (
    <span className="rem-acts">
      {act('Готово', () => answer('done'))}
      {act('Отложить', () => setLater(true))}
      {act(what.kind === 'bot' ? 'Изменить' : 'Открыть', onOpen)}
      {what.kind === 'bot' && act('Больше не напоминать', () => answer('stop'))}
    </span>
  );
}
