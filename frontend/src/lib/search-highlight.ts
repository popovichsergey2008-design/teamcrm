/*
  #1466 (14.12): поиск в чате находил сообщения, но в длинном сообщении было непонятно,
  где искомое. Подсвечиваем сами слова — через CSS Custom Highlight API: разметку
  сообщений (ссылки, упоминания, скрытые секреты) трогать не нужно, браузер красит
  диапазоны текста поверх. Где API нет (старые браузеры), остаётся рамка у сообщения.
*/

type HighlightCtor = new (...ranges: Range[]) => unknown;
interface HighlightRegistry { set(name: string, h: unknown): void; delete(name: string): void }

function registry(): { reg: HighlightRegistry; Ctor: HighlightCtor } | null {
  const reg = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return reg && Ctor ? { reg, Ctor } : null;
}

/**
 * Что красить: каждое слово запроса. Сервер ищет и по словоформам («врторга» на
 * «врторг»), поэтому у длинного слова берём основу без окончания и докрашиваем слово до конца.
 */
export function searchPattern(query: string): RegExp | null {
  const words = query.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  if (!words.length) return null;
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/е/g, '[её]');
  const parts = words.map((w) => (w.length > 5 ? `${esc(w.slice(0, w.length - 2))}[\\p{L}\\p{N}]*` : esc(w)));
  return new RegExp(parts.join('|'), 'giu');
}

/** Отрезки совпадений в строке: [начало, конец). */
export function matchSpans(text: string, re: RegExp): [number, number][] {
  const out: [number, number][] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!m[0]) { re.lastIndex++; continue; }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

function rangesIn(root: Element, re: RegExp): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    for (const [a, b] of matchSpans(n.textContent ?? '', re)) {
      const r = document.createRange();
      r.setStart(n, a);
      r.setEnd(n, b);
      ranges.push(r);
    }
  }
  return ranges;
}

/** Цвета подсветки — здесь, а не в общем CSS: первый экран упёрся в свой предел. */
function ensureStyle(): void {
  if (document.getElementById('chat-search-style')) return;
  const st = document.createElement('style');
  st.id = 'chat-search-style';
  st.textContent = '::highlight(chat-search){background-color:rgba(255,214,10,.45);color:inherit}'
    + '::highlight(chat-search-current){background-color:#ffb300;color:#1a1a1a}';
  document.head.appendChild(st);
}

/** Покрасить совпадения в найденных сообщениях; текущее — отдельным цветом. Пустой запрос — снять. */
export function paintSearch(container: Element | null, query: string): void {
  const api = registry();
  if (!api) return;
  const re = container ? searchPattern(query) : null;
  if (!container || !re) { api.reg.delete('chat-search'); api.reg.delete('chat-search-current'); return; }
  ensureStyle();
  const all: Range[] = [];
  const cur: Range[] = [];
  container.querySelectorAll('.chat-match .chat-body').forEach((el) => {
    const rs = rangesIn(el, re);
    if (el.closest('.chat-match-current')) cur.push(...rs);
    else all.push(...rs);
  });
  api.reg.set('chat-search', new api.Ctor(...all));
  api.reg.set('chat-search-current', new api.Ctor(...cur));
}
