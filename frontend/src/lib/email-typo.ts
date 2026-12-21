/**
 * #5443 п. 5: опечатка в домене почты при регистрации — «cmail.com», «gmai.com», «gmail.ru»,
 * «mail.ruy», «yandex.ry». В декабре так потерялись два человека: письмо подтверждения уходило
 * в никуда. Возвращает исправленный адрес или null, если домен похож на настоящий.
 */
const KNOWN = ['gmail.com', 'mail.ru', 'mail.com', 'gmx.com', 'aol.com', 'me.com', 'live.com', 'yandex.com', 'yandex.by', 'yandex.kz', 'tut.by', 'ukr.net', 'yandex.ru', 'ya.ru', 'bk.ru', 'list.ru', 'inbox.ru', 'rambler.ru', 'icloud.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'proton.me', 'protonmail.com'];
/** Частые ошибки, которые расстоянием не поймать (другая зона). */
const FIXED: Record<string, string> = {
  'gmail.ru': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.om': 'gmail.com',
  'mail.ruy': 'mail.ru', 'mail.ri': 'mail.ru', 'mail.rи': 'mail.ru', 'mail.com.ru': 'mail.ru',
  'yandex.ry': 'yandex.ru', 'yandex.ri': 'yandex.ru', 'yandex.r': 'yandex.ru', 'mail.ry': 'mail.ru', 'yandex.com.ru': 'yandex.ru', 'yandx.ru': 'yandex.ru',
};

function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // перестановка соседних букв — одна ошибка («gmial»)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

export function emailTypo(email: string): string | null {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(String(email ?? '').trim().toLowerCase());
  if (!m) return null;
  const [, local, domain] = m;
  if (KNOWN.includes(domain)) return null;
  if (FIXED[domain]) return `${local}@${FIXED[domain]}`;
  let best: string | null = null; let bestD = 3;
  for (const k of KNOWN) {
    const dd = distance(domain, k);
    if (dd < bestD) { bestD = dd; best = k; }
  }
  // одна-две ошибки в коротком домене — почти наверняка опечатка
  return best && bestD <= (domain.length > 8 ? 2 : 1) ? `${local}@${best}` : null;
}
