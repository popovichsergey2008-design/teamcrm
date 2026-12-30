/**
 * Что человек ответил боту словами (#5719, #5723): время, «да», «отмена» — и просит ли он
 * что-то найти, а не создать. Чистые функции — без базы и сети.
 */
import { clockIn, stripDue } from '../nl/due';
import { numeralsToDigits } from '../nl/event-draft';
import { dropLead } from '../stickers/sticker-rules';

const FILLER = /^(?:(?:давай(?:те)?|поставь(?:те)?|пусть|лучше|мне|хочу|можно|на|в|во|к|ко|время|где-то|примерно)\s+)+/i;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Ответ — одно время и больше ничего: «14:30», «в 14.30», «1430», «в девять утра».
 * dotted=false — «10.12» не время, а дата: так, когда бот спрашивал про день.
 */
export function clockReply(text: string, dotted = true): string | null {
  const t = numeralsToDigits(dropLead(text).toLowerCase().replace(/ё/g, 'е').replace(/[\s.,!?]+$/, '').replace(/,/g, ' ')).trim().replace(FILLER, '');
  const m = /^(\d{1,2})(?:\s*([:.-])\s*(\d{2})|\s+(\d{2})|(?<=^\d{2})(\d{2}))?\s*(?:час(?:а|ов)?|ч)?(?:\s+(\d{1,2})\s*мин[а-я]*)?\s*(утра|дня|вечера|ночи)?$/.exec(t);
  if (!m || (!dotted && m[2] === '.')) return null;
  const minutes = m[3] ?? m[4] ?? m[5] ?? (m[6] ? pad(Number(m[6])) : null);
  if (Number(m[1]) > 23 || Number(minutes ?? 0) > 59) return null;
  const c = clockIn(`в ${m[1]}${minutes ? `:${minutes}` : ''}${m[7] ? ` ${m[7]}` : minutes ? '' : ' часов'}`);
  return c ? `${pad(c.hour)}:${pad(c.minute)}` : null;
}

/** В ответе только срок: «завтра в 15», «в пятницу». «Завтра позвонить Ивану» — уже новое сообщение. */
export function onlyWhen(text: string): boolean {
  const t = dropLead(text).replace(/[\s.!]+$/, '');
  return t.split(/\s+/).length <= 6 && (clockReply(t) !== null || stripDue(`ыыы ${t}`) === 'Ыыы');
}

/** «Да», «создай» — согласие с итогом; «отмена», «не надо» — отказ. */
export function yesNo(text: string): 'yes' | 'no' | null {
  const t = text.toLowerCase().replace(/ё/g, 'е').replace(/[\s.!]+$/, '').trim();
  if (/^(?:да|ага|ок|окей|создай(?:те)?|создать|создавай|верно|все верно|правильно|отправь|отправить|подтверждаю)$/.test(t)) return 'yes';
  return /^(?:нет|отмена|отмени(?:ть)?|не надо|не нужно|не создавай)$/.test(t) ? 'no' : null;
}

const FIND = /^(?:(?:можешь|можете|помоги|скажи|подскажи)\s+)?(?:мне\s+)?(?:найди(?:те)?|найти|поищи(?:те)?|отыщи|разыщи|посмотри,?\s+(?:есть|кто|что|где|когда|сколько)|покажи(?:те)?\s+(?:мне|мои|моих|все|всех|список|последн|новы|задач|просроч|лид|что|кто))/;
const QUESTION = /^(?:сколько|где|когда|какие|какой|какая|какое|каких|кто|что|есть ли|почему|как)(?![а-яё-])/;

/** #5723 п. 5: человек просит найти или спрашивает — бот отвечает, а не предлагает задачу или стикер. */
export function asksBot(text: string): boolean {
  const t = dropLead(String(text ?? '').toLowerCase().replace(/ё/g, 'е')).replace(/^(?:скажи|подскажи)(?:те)?[\s,]+/, '').trim();
  return FIND.test(t) || (/\?\s*$/.test(t) && QUESTION.test(t));
}

const LINK = /\[([^\]]+)\]\(((?:https?:\/\/|\/)[^)\s]+)\)/g;

/** Ссылки из текста ответа станут кнопками: первая — то самое, что нашли. */
export const linksOf = (text: string): { title: string; url: string }[] => [...text.matchAll(LINK)].map((m) => ({ title: m[1], url: m[2] }));

/** Ответ бота — обычным текстом: Telegram без разметки показал бы звёздочки и решётки. */
export function plain(text: string): string {
  // строка из одной ссылки («Открыть сообщение») без самой ссылки не нужна — она есть кнопкой
  return text.split('\n').filter((l) => !l.trim() || l.replace(LINK, '').replace(/[\s·|•-]/g, '')).join('\n').replace(/\n{3,}/g, '\n\n')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^#{1,4}\s+/gm, '').replace(/`([^`]+)`/g, '$1').trim();
}
