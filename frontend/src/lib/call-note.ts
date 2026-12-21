/**
 * #5449: запись о звонке в чате — «📞 Звонок шёл 42 секунды · 21 декабря, 18:57».
 *
 * Сервер вписывал время в текст по поясу звонившего: человек из Бишкека звонил в 15:57
 * по Москве, а москвич видел «18:57». Теперь время начала считаем здесь — по моменту
 * сообщения (оно пишется, когда звонок кончился) минус длительность — и показываем в
 * поясе того, кто смотрит. Старые записи с вписанным временем правим так же.
 */
const NOTE = /^(📞 (?:Звонок шёл (.+?)|Звонок отклонён|Пропущенный звонок))(?: · \d{1,2} [а-яё]+, \d{1,2}:\d{2})?$/i;

/** «2 минуты 4 секунды» → 124. */
export function durationSec(text: string): number {
  const n = (re: RegExp) => Number(re.exec(text)?.[1] ?? 0);
  return n(/(\d+)\s*час/) * 3600 + n(/(\d+)\s*минут/) * 60 + n(/(\d+)\s*секунд/);
}

export function callNoteText(body: string, createdAt: string | null | undefined): string {
  const m = NOTE.exec(String(body ?? '').trim());
  if (!m || !createdAt) return body;
  const end = new Date(createdAt).getTime();
  if (!Number.isFinite(end)) return body;
  const start = new Date(end - (m[2] ? durationSec(m[2]) : 0) * 1000);
  // пояс профиля подставлен глобально (lib/app-tz): toLocale* уже считают в нём
  const day = start.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const time = start.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return `${m[1]} · ${day}, ${time}`;
}
