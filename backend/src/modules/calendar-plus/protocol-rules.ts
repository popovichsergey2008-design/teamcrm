/**
 * #5080 п. 2: протокол совещания — чистые правила (отчёт по пунктам прошлого протокола,
 * когда напоминать о поручении).
 */
export interface ProtocolItem { title: string; assignee: string | null; deadline_at: Date | null; done: boolean; task_id: string | null; project_id?: string | null }

const pathOf = (i: ProtocolItem) => (i.project_id ? `/projects/${i.project_id}/task/${i.task_id}` : `/tasks?ids=${i.task_id}`);

/** «По прошлому протоколу: выполнено 5 из 7, 2 просрочены» и строки по пунктам (2c-2). */
export function protocolReport(items: ProtocolItem[], now: Date, date?: Date | null, base = ''): { line: string; rows: string[]; links: { text: string; path: string }[] } | null {
  const list = items.filter((i) => i.task_id);
  if (!list.length) return null;
  const done = list.filter((i) => i.done).length;
  const late = list.filter((i) => !i.done && i.deadline_at && new Date(i.deadline_at).getTime() < now.getTime()).length;
  const when = date ? ` от ${new Date(date).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}` : '';
  const line = `По прошлому протоколу${when}: выполнено ${done} из ${list.length}${late ? `, ${late} ${late === 1 ? 'просрочен' : 'просрочены'}` : ''}`;
  const rows = list.map((i) => {
    const st = i.done ? 'выполнено' : i.deadline_at && new Date(i.deadline_at).getTime() < now.getTime() ? 'просрочено' : 'в работе';
    // #5080 п. 2c-2 (15.12): у каждого пункта — ссылка на задачу, а не только статус
    const url = `${base}${pathOf(i)}`;
    return `${i.done ? '✓' : late && st === 'просрочено' ? '!' : '·'} ${i.title}${i.assignee ? ` — ${i.assignee}` : ''} — ${st}: #${i.task_id} ${url}`;
  });
  const links = list.slice(0, 8).map((i) => ({ text: `#${i.task_id} ${i.title}`.slice(0, 60), path: pathOf(i) }));
  return { line, rows, links };
}

/** Местная дата YYYY-MM-DD в поясе. */
const dayIn = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
const hourIn = (d: Date, tz: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d));

/**
 * Напоминание о поручении (2c-1): накануне срока и в день срока, не раньше 9 утра по поясу
 * исполнителя. Срок уже прошёл — не напоминаем (это «просрочено», другие уведомления).
 */
export function reminderKind(deadline: Date, now: Date, tz: string): 'day_before' | 'due_day' | null {
  if (deadline.getTime() <= now.getTime() || hourIn(now, tz) < 9) return null;
  const today = dayIn(now, tz);
  const tomorrow = dayIn(new Date(now.getTime() + 86_400_000), tz);
  const d = dayIn(deadline, tz);
  return d === today ? 'due_day' : d === tomorrow ? 'day_before' : null;
}
