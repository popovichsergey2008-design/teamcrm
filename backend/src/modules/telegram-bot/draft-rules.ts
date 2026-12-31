/**
 * Черновик задачи в Telegram (#5574, #5575, #5576): вопросы по одному, итог, «Создать» и
 * «Изменить». Чистые функции — без базы и сети.
 *
 * Ничего не подставляем молча: чего человек не сказал — о том спрашиваем кнопками.
 */
import type { Button, Keyboard } from './bot-texts';

export interface DraftData {
  /** Разбор фразы (nl): проект, описание, теги, чек-лист. */
  task: Record<string, any>;
  title: string;
  assigneeId: string | null;
  assigneeName: string | null;
  /** Ответ на вопрос уже есть: сказан во фразе или нажат кнопкой. */
  who: boolean;
  due: boolean;
  prio: boolean;
  /** День по часам человека; at — точный момент, если названо время. */
  date: string | null;
  at: string | null;
  priority: string;
  /** Что переспросить: «срок не понял», «не видит проект». */
  note?: string | null;
  voice?: boolean;
  /** Первая задача из того же сообщения: остальные ждут очереди за ней. */
  batch?: string;
}

export type Step = 'who' | 'due' | 'prio' | 'sum' | 'edit' | 'pick' | 'title' | 'done';
export interface Person { id: string; name: string }

export const PRIORITY_NAME: Record<string, string> = { low: 'низкая', normal: 'обычная', high: 'высокая', urgent: 'срочно' };
const PRIO_KEY: Record<string, string> = { l: 'low', n: 'normal', h: 'high', u: 'urgent' };
export const priorityOf = (k: string): string | null => PRIO_KEY[k] ?? null;
/** Коллег на одной странице выбора. */
export const PEOPLE_PAGE = 8;

/** О чём ещё спросить; всё известно — итог. Порядок из ТЗ: кому → срок → важность. */
export function nextStep(d: Pick<DraftData, 'who' | 'due' | 'prio'>): Step {
  return !d.who ? 'who' : !d.due ? 'due' : !d.prio ? 'prio' : 'sum';
}

/** «25 декабря, 15:00», «25 декабря, до конца дня», «не задан». */
export function dueText(d: Pick<DraftData, 'date' | 'at'>, tz: string): string {
  if (d.at) {
    const at = new Date(d.at);
    return `${at.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: tz })}, ${at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: tz })}`;
  }
  if (!d.date) return 'не задан';
  return `${new Date(`${d.date}T12:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })}, до конца дня`;
}

const facts = (d: DraftData, tz: string) => [
  `Кому: ${d.assigneeName ?? 'не назначен'}`,
  `Срок: ${dueText(d, tz)}`,
  `Важность: ${PRIORITY_NAME[d.priority] ?? PRIORITY_NAME.normal}`,
  `Проект: ${d.task.projectName ?? '—'}`,
];

const b = (id: string, text: string, op: string): Button => ({ text, callback_data: `b:td:${id}.${op}` });
const pairs = (list: Button[]): Button[][] => list.reduce<Button[][]>((a, x, i) => { if (i % 2) a[a.length - 1].push(x); else a.push([x]); return a; }, []);

export interface View { text: string; markup: Keyboard }
export interface ViewCtx { id: string; tz: string; me: string; people: Person[]; page?: number; editing?: boolean; created?: boolean; taskId?: string | null; base: string; today: string }

/** Сообщение для шага. editing — открыто из «Изменить»: есть «Назад». */
export function view(step: Step, d: DraftData, c: ViewCtx): View {
  const back = c.editing || c.created ? [[b(c.id, '← Назад', 'k')]] : [[b(c.id, 'Отмена', 'x')]];
  const head = `Задача: «${d.title}»${d.note ? `\n${d.note}` : ''}`;
  // уже известное видно и во время вопросов: ошибку замечают сразу, а не в итоге
  const asked = [head, d.who && step !== 'who' ? `Кому: ${d.assigneeName ?? 'не назначен'}` : null,
    d.due && step === 'prio' ? `Срок: ${dueText(d, c.tz)}` : null].filter(Boolean).join('\n');
  switch (step) {
    case 'who': {
      // «Мне» — первой, дальше коллеги
      const others = c.people.filter((p) => p.id !== c.me);
      const from = (c.page ?? 0) * PEOPLE_PAGE;
      const list = others.slice(from, from + PEOPLE_PAGE);
      const more: Button[] = [
        ...(from > 0 ? [b(c.id, '← Раньше', `wp.${(c.page ?? 0) - 1}`)] : []),
        ...(others.length > from + PEOPLE_PAGE ? [b(c.id, 'Ещё →', `wp.${(c.page ?? 0) + 1}`)] : []),
      ];
      const rows = [
        ...(c.people.some((p) => p.id === c.me) ? [[b(c.id, 'Мне', `w.${c.me}`)]] : []),
        ...pairs(list.map((p) => b(c.id, p.name.slice(0, 40), `w.${p.id}`))),
        ...(more.length ? [more] : []), ...back,
      ];
      return { text: `${asked}\n\nКому поставить?`, markup: { inline_keyboard: rows } };
    }
    case 'due':
      return {
        text: `${asked}\n\nК какому сроку?`,
        markup: { inline_keyboard: [
          [b(c.id, 'Сегодня', 'd.0'), b(c.id, 'Завтра', 'd.1')],
          [b(c.id, 'Своя дата и время', 'dx')], [b(c.id, 'Без срока', 'd.n')], ...back,
        ] },
      };
    case 'pick': {
      const [y, m, day] = c.today.split('-').map(Number);
      const days = Array.from({ length: 6 }, (_, i) => {
        const at = new Date(Date.UTC(y, m - 1, day + 2 + i));
        return b(c.id, at.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }), `d.${2 + i}`);
      });
      return {
        text: `${asked}\n\nНапишите дату и время ответом, например: «25.12 15:00» или «в пятницу в 10».\nИли выберите день:`,
        markup: { inline_keyboard: [...pairs(days), ...back] },
      };
    }
    case 'prio':
      return {
        text: `${asked}\n\nНасколько важно?`,
        markup: { inline_keyboard: [
          [b(c.id, 'Низкий', 'p.l'), b(c.id, 'Обычный', 'p.n')], [b(c.id, 'Высокий', 'p.h'), b(c.id, 'Срочно', 'p.u')], ...back,
        ] },
      };
    case 'title':
      return { text: `${head}\n\nНапишите новое название ответом.`, markup: { inline_keyboard: [[b(c.id, '← Назад', 'k')]] } };
    case 'edit':
      return {
        text: `${[head, ...facts(d, c.tz)].join('\n')}\n\nЧто изменить?`,
        markup: { inline_keyboard: [
          [b(c.id, 'Название', 'et'), b(c.id, 'Кому', 'ew')], [b(c.id, 'Срок', 'ed'), b(c.id, 'Важность', 'ep')], [b(c.id, '← Назад', 'k')],
        ] },
      };
    case 'done': {
      const url = `${c.base}/tg/task/${c.taskId}`;
      const open: Button = /^https:\/\//i.test(url) ? { text: 'Открыть в Mini App', web_app: { url } } : { text: 'Открыть в Mini App', url };
      return {
        text: [`✅ Задача поставлена от вас: «${d.title}»`, ...facts(d, c.tz)].join('\n'),
        markup: { inline_keyboard: [
          [open], [b(c.id, 'Кому', 'ew'), b(c.id, 'Срок', 'ed')],
          [b(c.id, 'Изменить', 'e'), { text: 'Отменить', callback_data: `b:ux:${c.taskId}` }],
        ] },
      };
    }
    default:
      return {
        text: `Проверьте задачу:\n\n${[`Что: «${d.title}»${d.note ? `\n${d.note}` : ''}`, ...facts(d, c.tz)].join('\n')}`,
        markup: { inline_keyboard: [[b(c.id, 'Создать', 'c'), b(c.id, 'Изменить', 'e')], [b(c.id, 'Отмена', 'x')]] },
      };
  }
}

/** Важность словом, если человек ответил текстом, а не кнопкой. */
export function priorityFromText(text: string): string | null {
  const t = text.toLowerCase().replace(/ё/g, 'е').trim();
  if (t.split(/\s+/).length > 3) return null;
  if (/не\s*срочн|низк|неважн/.test(t)) return 'low';
  if (/срочн|горит/.test(t)) return 'urgent';
  if (/высок|важн/.test(t)) return 'high';
  if (/обычн|средн|нормальн/.test(t)) return 'normal';
  return null;
}
