/**
 * #5166: язык сообщения по письму — чтобы просить перевод только для чужого языка.
 * Та же логика, что на сервере (chat-translate.ts): кириллица → ru/uk, латиница → en.
 */
export const LANG_OPTIONS: [string, string][] = [
  ['ru', 'Русский'], ['en', 'English'], ['uk', 'Українська'], ['de', 'Deutsch'], ['es', 'Español'], ['pl', 'Polski'], ['kk', 'Қазақша'],
];
export const LANG_FROM: Record<string, string> = { ru: 'русского', en: 'английского', uk: 'украинского', de: 'немецкого', es: 'испанского', pl: 'польского', kk: 'казахского' };

export function langOf(text: string | null | undefined): 'ru' | 'uk' | 'en' | null {
  const t = String(text ?? '').replace(/https?:\/\/\S+|@\S+|`[^`]*`/g, ' ');
  const cyr = (t.match(/[Ѐ-ӿ]/g) ?? []).length;
  const lat = (t.match(/[A-Za-z]/g) ?? []).length;
  const letters = cyr + lat;
  if (letters < 4) return null;
  if (cyr / letters >= 0.6) return /[іїєґІЇЄҐ]/.test(t) ? 'uk' : 'ru';
  if (lat / letters >= 0.6) return 'en';
  return null;
}

export function needsTranslation(text: string | null | undefined, myLang: string): boolean {
  const src = langOf(text);
  return !!src && src !== myLang;
}
