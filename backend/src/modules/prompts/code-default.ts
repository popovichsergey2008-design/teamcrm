/**
 * #5602: что делать с текстом инструкции, который приехал вместе с обновлением приложения.
 *
 * До этого новый текст из кода сразу становился действующим и вытеснял версию, которую человек
 * включил для всех, — 24.12 так дважды пропало обучение. Правило: выбрал человек — решает человек.
 * Чистая функция, без базы.
 */
export const NOTE_FIRST = 'Начальная версия (из кода)';
export const NOTE_CODE = 'Обновлено из кода';
export const NOTE_DRAFT = 'Новый текст из обновления приложения — не включён, решает человек';
export const NOTE_SEED = 'Текст из кода (#5309)';
export const noteUrgent = (why: string) => `Срочная замена из кода: ${why}`.slice(0, 500);

const FROM_CODE = [NOTE_FIRST, NOTE_CODE, NOTE_DRAFT, NOTE_SEED];
const fromCode = (note: string | null) => !!note && (FROM_CODE.includes(note) || note.startsWith('Срочная замена из кода'));

export interface VersionLite { version: number; body: string; status: string; note: string | null; created_by: string | null; chosen_at: Date | string | null }

/** first — версий ещё нет; keep — ничего; activate — действовал текст из кода; draft — рядом черновиком; urgent — заменить и сообщить. */
export type CodeAction = 'first' | 'keep' | 'activate' | 'draft' | 'urgent';

export function codeTextAction(versions: VersionLite[], body: string, urgent?: string | null): CodeAction {
  const active = versions.filter((v) => v.status === 'active').sort((a, b) => b.version - a.version)[0];
  if (!active) return versions.length ? 'draft' : 'first';
  if (active.body === body) return 'keep';
  // хоть раз выбирал человек (или действует не наш текст) — сам текст из кода больше не включается
  const people = versions.some((v) => v.chosen_at) || !fromCode(active.note) || !!active.created_by;
  if (!people) return 'activate';
  if (urgent && !versions.some((v) => v.note === noteUrgent(urgent))) return 'urgent';
  // тот же текст уже лежит в истории: предлагали — второй раз не нужно
  return versions.some((v) => v.body === body) ? 'keep' : 'draft';
}
