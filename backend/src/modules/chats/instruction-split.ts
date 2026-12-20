/**
 * #5399: несколько поручений в одном сообщении — правилами, без модели.
 *
 * «Сергей, обнови баннер на главной, поправь прайс в тарифах и напиши трём партнёрам про акцию» —
 * три поручения: части через запятую, «;», «и», «а также», и КАЖДАЯ начинается с глагола в
 * повелительном наклонении (обнови, поправь, напиши, сделайте). Так «купи хлеб, молоко и сыр»
 * остаётся одним поручением: «молоко» и «сыр» — не глаголы.
 */
const IMPERATIVE = /^(?:пожалуйста\s+)?(?:не\s+)?([а-яё]{3,}(?:и|ь|й|йте|ите|ьте)(?:ся|сь)?)(?=\s|$)/i;
/** Слова на -и/-ь/-й, которые глаголами не бывают — частые ложные срабатывания. */
const NOT_VERB = /^(?:или|тоже|также|потом|затем|завтра|сегодня|вчера|если|чтобы|очень|всей|своей|моей|твоей|нашей|вашей|этой|той|какой|такой|другой|любой|новой|старой|главной|первой|второй|третьей|последней|ровно|сразу|ещё|еще|кстати|данной|общей)$/i;
const ADDRESS = /^[А-ЯЁ][а-яё]+(?:\s+[А-ЯЁ][а-яё]+)?\s*,\s*/;

export function isImperativeStart(part: string): boolean {
  const m = IMPERATIVE.exec(part.trim());
  return !!m && !NOT_VERB.test(m[1]);
}

export function splitInstructions(text: string): string[] {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 600) return [];
  const body = clean.replace(ADDRESS, '');
  const chunks = body.split(/\s*(?:[,;]\s*(?:и|а также|а ещё|а еще)?\s*|\s+и\s+|\s+а также\s+|\.\s+)\s*/i).map((x) => x.trim()).filter(Boolean);
  // склеиваем обратно куски, которые не начинаются с глагола: это продолжение предыдущего поручения
  const parts: string[] = [];
  for (const c of chunks) {
    if (parts.length && !isImperativeStart(c)) parts[parts.length - 1] += `, ${c}`;
    else parts.push(c);
  }
  if (parts.length < 2 || !isImperativeStart(parts[0])) return [];
  return parts.map((p) => p.replace(/[.!?]+$/, '').trim()).filter((p) => p.length >= 4).slice(0, 6);
}

/** Название поручения: с заглавной, без точки в конце. */
export function instructionTitle(part: string): string {
  const t = part.replace(/^пожалуйста\s+/i, '').replace(/[.!?]+$/, '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}
