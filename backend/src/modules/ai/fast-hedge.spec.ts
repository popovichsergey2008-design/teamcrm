import { RealAiProvider } from './ai.provider';

/**
 * #5242: быстрый поток — страховка. OpenAI молчит → через AI_FAST_HEDGE_MS запускается K2.6,
 * отвечает та, что заговорила первой; основную модель не ждём.
 */
type StreamFn = (...a: any[]) => Promise<string>;
const fake = (delayFirst: number, text: string, fail = false): StreamFn => async (...args: any[]) => {
  const tap = args.find((x) => typeof x === 'function') as (t: string) => void;
  const sig = args.find((x) => x instanceof AbortSignal) as AbortSignal | undefined;
  await new Promise<void>((res, rej) => {
    const t = setTimeout(res, delayFirst);
    sig?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
  });
  if (fail) throw new Error('сеть');
  tap(text);
  return text;
};

function provider(openai: StreamFn, kimi: StreamFn) {
  const p = new RealAiProvider('sk-test', undefined, 'gpt', 'kimi-k3.1-pro', undefined, 'kimi-test') as any;
  p.openaiStream = (...a: any[]) => openai(...a);
  p.kimiStream = (...a: any[]) => kimi(...a);
  p.generate = jest.fn(async () => 'основная модель');
  return p;
}

describe('#5242: страховка быстрого потока', () => {
  beforeAll(() => { process.env.AI_FAST_HEDGE_MS = '50'; process.env.AI_FAST_FIRST_MS = '2000'; });

  it('OpenAI отвечает быстро — K2.6 не нужен', async () => {
    const kimi = jest.fn(fake(10, 'kimi'));
    const p = provider(fake(5, 'openai'), kimi);
    const got: string[] = [];
    expect(await p.generateStream('s', 'u', { fast: true }, (t: string) => got.push(t))).toBe('openai');
    expect(kimi).not.toHaveBeenCalled();
  });

  it('OpenAI молчит — отвечает K2.6, основную модель не ждём', async () => {
    const p = provider(fake(5000, 'openai'), fake(20, 'kimi'));
    const t0 = Date.now();
    expect(await p.generateStream('s', 'u', { fast: true }, () => undefined)).toBe('kimi');
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(p.generate).not.toHaveBeenCalled();
  });

  it('OpenAI сразу падает — K2.6 без страховочной паузы', async () => {
    process.env.AI_FAST_HEDGE_MS = '1500';
    const p = provider(fake(5, '', true), fake(10, 'kimi'));
    const t0 = Date.now();
    expect(await p.generateStream('s', 'u', { fast: true }, () => undefined)).toBe('kimi');
    expect(Date.now() - t0).toBeLessThan(800);
    process.env.AI_FAST_HEDGE_MS = '50';
  });
});
