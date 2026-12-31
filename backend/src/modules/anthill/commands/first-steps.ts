/**
 * #5738 п. 1: «С чего мне начать?» в первые дни. Два-три простых шага с учётом того, что человек
 * уже сделал, — без «тройки дня» и прочих слов, которых он ещё не знает. Чистая функция.
 */
import type { NextButton } from '../next-steps';

export interface FirstFacts {
  /** Первая незакрытая задача человека. */
  task: { id: string; title: string; projectId: string; due: string | null } | null;
  /** Задачу уже закрыл. */
  closedAny: boolean;
  colleagues: number;
  canInvite: boolean;
  telegram: boolean;
}

export function firstSteps(f: FirstFacts): { text: string; buttons: NextButton[] } {
  const steps: string[] = [];
  const buttons: NextButton[] = [];
  if (f.task) {
    const title = f.task.title.length > 80 ? `${f.task.title.slice(0, 79)}…` : f.task.title;
    steps.push(`Задача «${title}» у вас уже есть${f.task.due ? `, срок ${f.task.due}` : ''}. Откройте её, а когда сделаете, перетащите карточку в «Готово».`);
    buttons.push({ kind: 'nav', label: 'Открыть задачу', href: `/projects/${f.task.projectId}/task/${f.task.id}` });
  } else {
    steps.push(`Поставьте ${f.closedAny ? 'следующую' : 'первую'} задачу: напишите мне одной фразой, что и к какому сроку сделать. Например: «Позвонить клиенту завтра в 15:00».`);
    buttons.push({ kind: 'fill', label: 'Поставить задачу', text: 'Поставь задачу: ' });
  }
  if (!f.colleagues && f.canInvite) {
    steps.push('Пригласите коллегу: откройте «Команда» и нажмите «Пригласить». Ему тоже можно будет ставить задачи и писать в чат.');
    buttons.push({ kind: 'nav', label: 'Открыть «Команду»', href: '/team' });
  } else if (f.colleagues) {
    steps.push('Напишите коллеге в «Чатах» или поставьте ему задачу: достаточно назвать имя в сообщении мне.');
    buttons.push({ kind: 'nav', label: 'Открыть чаты', href: '/chat' });
  }
  if (!f.telegram) {
    steps.push('Подключите Telegram: новые задачи и сообщения будут приходить туда, даже когда вы не за компьютером.');
    buttons.push({ kind: 'nav', label: 'Подключить Telegram', href: '/focus?connect=telegram' });
  } else if (f.task) {
    steps.push('Добавьте ещё одно дело: напишите мне фразой или скажите голосом.');
    buttons.push({ kind: 'fill', label: 'Поставить ещё задачу', text: 'Поставь задачу: ' });
  }
  return {
    text: `${f.task ? 'Начало уже есть. Дальше так:' : 'Начните так:'}\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nЕсли что-то непонятно, спросите меня своими словами.`,
    buttons,
  };
}
