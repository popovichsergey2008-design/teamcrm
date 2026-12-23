import { IS_EN } from './locale';

/**
 * #5517 п. 7: в английской сборке часы без ведущего нуля — «2:55 AM», а не «02:55 AM»: сборка меняет
 * 'ru-RU' на 'en-US', а hour: '2-digit' остаётся от русского «14:00». То же на сервере — common/time/en-clock.
 * Разбор на части везде задаёт hourCycle или hour12 — его не трогаем. В русской сборке не делает ничего.
 */
export function installEnClock(): void {
  if (!IS_EN) return;
  type O = Intl.DateTimeFormatOptions | undefined;
  const fix = (o: O): O => (o && o.hour === '2-digit' && o.hour12 === undefined && !o.hourCycle ? { ...o, hour: 'numeric' } : o);
  const p = Date.prototype;
  const all = p.toLocaleString;
  const time = p.toLocaleTimeString;
  p.toLocaleString = function (this: Date, loc?: Intl.LocalesArgument, o?: O) { return all.call(this, loc as string, fix(o)); } as typeof p.toLocaleString;
  p.toLocaleTimeString = function (this: Date, loc?: Intl.LocalesArgument, o?: O) { return time.call(this, loc as string, fix(o)); } as typeof p.toLocaleTimeString;
}
