const L = '\\p{L}';
const before = `(?<![${L}])`;
const after = `(?![${L}])`;

/**
 * #5490 п. 3: отчёт о сделанном — не обещание. «Сделано в app.qevo.one: 1. …», «Выложено: …»,
 * «Правила Ловца доработаны по четырём группам…»: внутри попадаются «проверю», «добавлю», но это
 * отчёт по задаче, и карточка «Сергей обещал» на него — мусор. Смотрим начало сообщения.
 */
const REPORT_START_RE = new RegExp(`^[^${L}]*(?:(?:это|все|всё|уже|часть|первая|вторая|третья|волна)\\s+)*(?:сделан[аоы]?|готов[аоы]?|выложен[аоы]?|исправлен[аоы]?|доделан[аоы]?|доработан[аоы]?|проверен[аоы]?|закрыт[аоы]?|обновл[её]н[аоы]?|опубликован[аоы]?|причина\\s+найдена)${after}`, 'iu');
const REPORT_HEAD_RE = new RegExp(`${before}(?:сделан[аоы]|выложен[аоы]|исправлен[аоы]|доделан[аоы]|доработан[аоы]|переделан[аоы]|добавлен[аоы]|обновлен[аоы]|опубликован[аоы])${after}`, 'iu');
const DID_START_RE = new RegExp(`^[^${L}]*(?:внедрил|сделал|исправил|выложил|поправил|доделал|доработал|переделал|реализовал|обновил)а?${after}`, 'iu');
export function isDoneReport(text: string): boolean {
  const t = String(text ?? '').replace(/^\s*(?:@?[A-ZА-ЯЁ][\p{L}]+(?:\s+[A-ZА-ЯЁ][\p{L}]+)?\s*[,:]\s*)/u, '').trim();
  // «Внедрил ТЗ по всем 10 пунктам: …» — длинный отчёт от первого лица
  if (t.length > 300 && DID_START_RE.test(t)) return true;
  // «Выложено: …» само похоже на обращение «Имя: …» — проверяем и до, и после его снятия
  if (REPORT_START_RE.test(String(text ?? '').trim()) || REPORT_START_RE.test(t)) return true;
  // короткое «сделано, завтра пришлю смету» разбирает правило выше; здесь — длинный отчёт с итогом в начале
  return t.length > 200 && REPORT_HEAD_RE.test(t.slice(0, 200));
}

/**
 * Настоящий вопрос из комментария (#5489 п. 3 и 7).
 *
 * Раньше вопросом считалось всё, где есть «?»: ссылка «…/edit?usp=sharing», отчёт «Сделано…» с
 * кнопкой «Забыли пароль?», голое «@Константин ?». Здесь — само предложение с вопросом, если в
 * нём есть о чём спрашивать; иначе null.
 */
const ASK_START = /^(?:а\s+|и\s+|но\s+|ну\s+)?(?:что|чего|чем|как|какой|какая|какое|какие|какую|каким|кто|кому|кого|где|куда|откуда|когда|почему|зачем|сколько|можно|можем|нужно|надо|нужен|нужна|будем|есть ли|верно|правильно|это|вы|ты|мне)(?![а-яё])/i;
/** Постановка и отчёт: длинный текст с заголовком или нумерованными пунктами — не вопрос человеку. */
const DOCUMENT = /(?:^|\n)\s*(?:#{1,3}\s|\*{0,2}\d{1,2}[.)]\s)[\s\S]*(?:\n\s*\*{0,2}\d{1,2}[.)]\s)/;
const REPORT = /^[^а-яё]*(?:понял так|как сделал|снимков «после» нет|сдано|проработал|изучил|сверил|проверил|перепроверка|техническая оценка|на обсуждение|тест-кейс)(?![а-яё])/i;

const stripped = (s: string) => s
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
  // вопрос в кавычках — чужой текст или подпись кнопки, а не вопрос автора
  .replace(/[«“"][^«»“”"\n]{0,160}[»”"]/g, (m) => m.replace(/\?/g, ''))
  .replace(/@[A-ZА-ЯЁ][\p{L}]+(?:\s+[A-ZА-ЯЁ][\p{L}]+)?/gu, ' ')
  .replace(/[*_#>`]+/g, ' ');

export function realQuestion(body: string | null | undefined): string | null {
  const raw = String(body ?? '').trim();
  if (!raw || raw.length > 1500 || !raw.includes('?')) return null;
  if (isReport(raw) || DOCUMENT.test(raw)) return null;
  const parts = stripped(raw).split(/(?<=[.!?…])\s+|\n+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const asks = parts.filter((p) => /\?+[\s)»”"]*$/.test(p) || (p.includes('?') && !/\S\?\S/.test(p)));
  const good = asks.filter((p) => {
    const words = p.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
    return words.length >= 4 || (words.length === 3 && ASK_START.test(p));
  });
  return good.length ? good.slice(0, 2).join(' ').slice(0, 600) : null;
}

/** Отчёт исполнителя любого вида: «Сделано…», «Изучил, итог…», «Проверил сайт по ТЗ…». */
export function isReport(body: string | null | undefined): boolean {
  const raw = String(body ?? '').trim();
  const head = raw.replace(/^(?:@[A-ZА-ЯЁ][\p{L}]+(?:\s+[A-ZА-ЯЁ][\p{L}]+)?[\s,:]*)+/u, '');
  return isDoneReport(raw) || isDoneReport(head) || REPORT.test(head);
}

/** Ответ по существу: не встречный вопрос и не отчёт о сдаче. Короткое «да» — тоже ответ. */
export function realAnswer(body: string | null | undefined): boolean {
  const raw = String(body ?? '').trim();
  const t = stripped(raw).replace(/\s+/g, ' ').trim();
  if ((t.match(/[\p{L}\p{N}]{2,}/gu) ?? []).length < 1 || raw.length > 1500) return false;
  if (isReport(raw) || DOCUMENT.test(raw)) return false;
  return !/^[^.!]*\?\s*$/.test(t);
}

/** Выдержка без разметки: решётки заголовков, звёздочки, служебные метки времени (#5517 п. 10–11). */
export function plainText(body: string | null | undefined): string {
  return plainMarks(body)
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/^([ \t]*)[*-][ \t]+/gm, '$1• ')
    .replace(/`([^`\n]+)`/g, '$1');
}

/** Служебная метка времени «⟦срок:ISO|текст⟧» в системных сообщениях задачи → её текст (#5488 п. 2). */
export function plainMarks(body: string | null | undefined): string {
  return String(body ?? '').replace(/⟦[^:|⟧]*:[^|⟧]+\|([^⟧]*)⟧/g, '$1');
}
