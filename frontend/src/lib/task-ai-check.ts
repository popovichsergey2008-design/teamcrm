/**
 * #1281: «Проверка от AI» — настоящая проверка, а не фраза о том, что проверка будет.
 *
 * Проверяет движок «было/стало» (#4657): читает условие и чек-лист, открывает снимки
 * и файлы, сам снимает страницы по адресам из задачи и по каждому пункту говорит,
 * сделано или нет. Здесь его отчёт превращается в сообщение «я проверил: шаги такие-то,
 * сделано то-то» — или «проверить не получилось, посмотрите сами то-то».
 */
export type CheckVerdict = 'fixed' | 'not_fixed' | 'unclear' | 'no_result' | 'eyes';

export interface CheckReportLike {
  status: 'running' | 'ready' | 'failed';
  error?: string | null;
  items: { n: number; title: string; verdict: CheckVerdict; reason?: string | null; before?: unknown[]; after?: unknown[] }[];
  summary: {
    total?: number; fixed?: number; notFixed?: number; check?: number; noResult?: number;
    notes?: string[]; afterMessages?: number; afterDocs?: string[];
    loose?: { before?: unknown[]; after?: unknown[] };
  };
}

const VERDICT: Record<CheckVerdict, string> = {
  fixed: 'сделано',
  not_fixed: 'не сделано',
  unclear: 'по материалам не понять',
  no_result: 'результат не приложен',
  eyes: 'ИИ не смог посмотреть',
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10; const m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

export function checkReportText(r: CheckReportLike): string {
  if (r.status === 'failed') {
    return [
      'Проверить задачу автоматически не получилось.',
      r.error ? `Причина: ${r.error}` : '',
      'Посмотрите сами: условие задачи, снимки «стало» и отчёт исполнителя.',
    ].filter(Boolean).join('\n');
  }
  const items = r.items ?? [];
  const s = r.summary ?? {};
  const shots = (k: 'before' | 'after') => items.reduce((n, i) => n + (i[k]?.length ?? 0), 0) + (s.loose?.[k]?.length ?? 0);
  const before = shots('before'); const after = shots('after');
  const looked = ['условие задачи'];
  if (items.length) looked.push(`${items.length} ${plural(items.length, 'пункт', 'пункта', 'пунктов')}`);
  if (before) looked.push(`${before} ${plural(before, 'снимок', 'снимка', 'снимков')} «было»`);
  if (after) looked.push(`${after} ${plural(after, 'снимок', 'снимка', 'снимков')} «стало»`);
  if (s.afterDocs?.length) looked.push(`${s.afterDocs.length} ${plural(s.afterDocs.length, 'файл', 'файла', 'файлов')} результата`);
  if (s.afterMessages) looked.push('отчёт исполнителя в обсуждении');

  const lines: string[] = [];
  const checked = items.filter((i) => i.verdict === 'fixed' || i.verdict === 'not_fixed');
  if (!items.length || !checked.length) {
    lines.push('Проверить задачу автоматически не получилось.');
    lines.push(`Смотрел: ${looked.join(', ')}.`);
    const why = items.find((i) => i.reason && i.verdict !== 'no_result')?.reason ?? (s.notes ?? [])[0];
    if (why) lines.push(`Причина: ${clip(String(why), 200)}`);
    lines.push(after ? 'Посмотрите сами по пунктам ниже.' : 'Результат не приложен: попросите исполнителя прислать снимки «стало» или ссылку.');
  } else {
    lines.push('Я проверил задачу.');
    lines.push(`Смотрел: ${looked.join(', ')}.`);
  }
  if (items.length) {
    lines.push('', 'Шаги проверки:');
    for (const i of items.slice(0, 15)) {
      const r = i.reason ? clip(String(i.reason).replace(/\s+/g, ' ').trim(), 160) : '';
      // причина повторяет вердикт («результат не приложен») — без повтора
      const why = r && r.toLowerCase() !== (VERDICT[i.verdict] ?? '').toLowerCase() ? `: ${r.charAt(0).toLowerCase()}${r.slice(1)}` : '';
      lines.push(`${i.n}. ${clip(i.title.replace(/\s+/g, ' '), 90)} — ${VERDICT[i.verdict] ?? i.verdict}${why}`);
    }
    if (items.length > 15) lines.push(`…и ещё ${items.length - 15}.`);
  }
  const fixed = items.filter((i) => i.verdict === 'fixed').length;
  const notFixed = items.filter((i) => i.verdict === 'not_fixed');
  const look = items.filter((i) => i.verdict !== 'fixed' && i.verdict !== 'not_fixed');
  if (checked.length) {
    lines.push('', `Итог: сделано ${fixed} из ${items.length}.`);
    if (notFixed.length) lines.push(`Не сделано: ${notFixed.map((i) => i.n).join(', ')}.`);
  }
  if (look.length && checked.length) lines.push(`Посмотрите сами: ${look.map((i) => `${i.n} (${VERDICT[i.verdict]})`).join(', ')}.`);
  lines.push('Подробно со снимками — во вкладке «Было/стало».');
  return lines.join('\n');
}
