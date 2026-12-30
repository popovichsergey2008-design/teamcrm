import { EventEmitter } from 'events';
import { TelegramRoute } from './telegram.route';

/** Сокет-заглушка: ok — соединился через ms, err — ошибка, hang — молчит. */
const dial = (plan: Record<string, ['ok' | 'err' | 'hang', number]>, log: string[]) => ((host: string) => {
  const s = new EventEmitter() as EventEmitter & { destroy: () => void };
  s.destroy = () => { log.push(`close ${host}`); };
  log.push(`dial ${host}`);
  const [how, ms] = plan[host];
  if (how !== 'hang') setTimeout(() => (how === 'ok' ? s.emit('secureConnect') : s.emit('error', Object.assign(new Error('x'), { code: 'ECONNRESET' }))), ms);
  return s;
}) as never;

describe('два пути до Telegram (#5727)', () => {
  it('туннель и прямой адрес — только когда DNS ведёт в свою сеть', () => {
    const r = new TelegramRoute('1.1.1.1');
    expect(r.order('172.18.0.9')).toEqual(['1.1.1.1', '172.18.0.9']);
    expect(r.order('149.154.167.220')).toEqual(['149.154.167.220']);
    expect(new TelegramRoute(null).order('172.18.0.9')).toEqual(['172.18.0.9']);
    r.fail('1.1.1.1', 1000);
    expect(r.order('172.18.0.9', 2000)).toEqual(['172.18.0.9', '1.1.1.1']);
    expect(r.order('172.18.0.9', 90_000)).toEqual(['1.1.1.1', '172.18.0.9']);
  });
  it('первый замер — соединяемся по второму, и в следующий раз начинаем с него', async () => {
    const log: string[] = [];
    const r = new TelegramRoute('a', dial({ a: ['hang', 0], b: ['ok', 10] }, log));
    const t = Date.now();
    expect((await r.open(['a', 'b'], 5000)).host).toBe('b');
    expect(Date.now() - t).toBeLessThan(1500);
    expect(log).toEqual(['dial a', 'dial b', 'close a']);
    expect(r.order('172.18.0.9')).toEqual(['a', '172.18.0.9'].reverse());
  });
  it('первый ответил сразу — второй не трогаем; ошибка — второй без ожидания; оба молчат — срок', async () => {
    const log: string[] = [];
    expect((await new TelegramRoute('a', dial({ a: ['ok', 5], b: ['ok', 5] }, log)).open(['a', 'b'], 5000)).host).toBe('a');
    expect(log).toEqual(['dial a']);
    expect((await new TelegramRoute('a', dial({ a: ['err', 5], b: ['ok', 5] }, [])).open(['a', 'b'], 5000)).host).toBe('b');
    await expect(new TelegramRoute('a', dial({ a: ['err', 5], b: ['err', 5] }, [])).open(['a', 'b'], 5000)).rejects.toThrow('x');
    await expect(new TelegramRoute('a', dial({ a: ['hang', 0], b: ['hang', 0] }, [])).open(['a', 'b'], 800)).rejects.toThrow('таймаут');
  });
});
