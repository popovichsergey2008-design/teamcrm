import { serverIsEn } from '../time/human';

const MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** #5495 п. 10: имя специалиста заботы в зарубежной версии — латиницей («Sergey», а не «Сергей»). */
export function latinName<T extends string | null | undefined>(name: T, en = serverIsEn()): T {
  if (!en || !name) return name;
  return name.replace(/[\u0400-\u04FF]/g, (ch) => {
    const low = ch.toLowerCase();
    const r = MAP[low] ?? ch;
    return ch === low ? r : r.charAt(0).toUpperCase() + r.slice(1);
  }).replace(/ergei|ergey/g, 'ergey').replace(/iy\b/g, 'y') as T;
}

/** То же для поля строки базы. */
export function latinField<R extends object>(rows: R[], ...keys: (keyof R)[]): R[] {
  if (!serverIsEn()) return rows;
  return rows.map((r) => { const c = { ...r }; for (const k of keys) c[k] = latinName(c[k] as string) as R[keyof R]; return c; });
}
