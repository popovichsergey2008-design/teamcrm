import type { Reply } from './transcript.util';

/*
  #5075 (27.11.2026, Tokenalphabet): реплики Никиты приписывались Павлу, Виктору, Дмитрию.
  У каждого своя дорожка, но кто слушает колонками, а не наушниками, — его микрофон ловит
  и чужой голос. Распознавание пишет ту же фразу второй раз — на дорожку того, кто её
  «услышал». Здесь снимаем такие повторы: две реплики разных людей в одно время с почти
  одинаковым текстом — это одна фраза; остаётся более полная (у говорящего она чище).
*/

const words = (s: string) => s.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) ?? [];

/** Доля общих слов к словам короткой реплики: эхо обычно — урезанная копия. */
export function textOverlap(a: string, b: string): number {
  const wa = words(a); const wb = words(b);
  if (!wa.length || !wb.length) return 0;
  const [short, long] = wa.length <= wb.length ? [wa, new Set(wb)] : [wb, new Set(wa)];
  return short.filter((w) => long.has(w)).length / short.length;
}

function timeOverlap(a: Reply, b: Reply): number {
  const inter = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const shorter = Math.min(a.end - a.start, b.end - b.start);
  return inter > 0 && shorter > 0 ? inter / shorter : 0;
}

/**
 * Убрать эхо между дорожками. На входе — реплики всех дорожек, отсортированные по началу.
 * Повтор: разные говорящие, по времени пересекаются хотя бы наполовину короткой реплики,
 * а слов общих ≥ 70 % (и в короткой не меньше трёх слов — «да», «угу» совпадают у всех).
 */
export function dropEcho<T extends Reply>(replies: T[]): T[] {
  const drop = new Set<number>();
  for (let i = 0; i < replies.length; i++) {
    if (drop.has(i)) continue;
    const a = replies[i];
    for (let j = i + 1; j < replies.length && replies[j].start < a.end; j++) {
      if (drop.has(j)) continue;
      const b = replies[j];
      if ((a.speaker ?? '') === (b.speaker ?? '')) continue;
      if (Math.min(words(a.text).length, words(b.text).length) < 3) continue;
      if (timeOverlap(a, b) < 0.5 || textOverlap(a.text, b.text) < 0.7) continue;
      drop.add(words(a.text).length >= words(b.text).length ? j : i);
      if (drop.has(i)) break;
    }
  }
  return replies.filter((_, k) => !drop.has(k));
}
