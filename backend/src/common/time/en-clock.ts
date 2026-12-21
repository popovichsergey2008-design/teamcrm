/**
 * #5417 п. 2, #5398 п. 1: в EN (APP_LOCALE=en) часы в текстах сервера и бота без ведущего нуля —
 * «2:00 PM», а не «02:00 PM». Сборка EN меняет 'ru-RU' на 'en-US', а hour: '2-digit' остаётся
 * от русского «14:00». Разбор на части везде задаёт hourCycle или hour12: false — его не трогаем.
 * Ставится один раз при старте (main.ts), в RU не делает ничего.
 */
export function installEnClock(en = process.env.APP_LOCALE === 'en'): void {
  if (!en || (globalThis as { __qevoEnClock?: boolean }).__qevoEnClock) return;
  (globalThis as { __qevoEnClock?: boolean }).__qevoEnClock = true;
  type O = Intl.DateTimeFormatOptions | undefined;
  type L = string | string[] | undefined;
  const fix = (loc: L, o: O): O => {
    const l = Array.isArray(loc) ? loc[0] : loc;
    if (!o || o.hour !== '2-digit' || o.hour12 !== undefined || o.hourCycle) return o;
    if (l && !/^en(-US)?$/i.test(l)) return o;
    return { ...o, hour: 'numeric' };
  };
  const p = Date.prototype;
  const s = p.toLocaleString, d = p.toLocaleDateString, t = p.toLocaleTimeString;
  p.toLocaleString = function (this: Date, loc?: L, o?: O) { return s.call(this, loc, fix(loc, o)); } as typeof p.toLocaleString;
  p.toLocaleDateString = function (this: Date, loc?: L, o?: O) { return d.call(this, loc, fix(loc, o)); } as typeof p.toLocaleDateString;
  p.toLocaleTimeString = function (this: Date, loc?: L, o?: O) { return t.call(this, loc, fix(loc, o)); } as typeof p.toLocaleTimeString;
  const Orig = Intl.DateTimeFormat;
  const Patched = function (loc?: L, o?: O) { return new Orig(loc, fix(loc, o)); } as unknown as typeof Intl.DateTimeFormat;
  Object.setPrototypeOf(Patched, Orig);
  (Patched as unknown as { prototype: unknown }).prototype = Orig.prototype;
  Intl.DateTimeFormat = Patched;
}
