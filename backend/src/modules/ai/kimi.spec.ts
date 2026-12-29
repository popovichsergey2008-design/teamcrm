import { isModelGone, liveModel, RealAiProvider, openaiOutCap } from './ai.provider';
import { estimateCost } from './usage-catalog';

/*
  Kimi (19.10): с ключом Kimi и выбранной моделью Kimi вся текстовая работа идёт в Kimi —
  даже если навык просит чужую модель; рассуждение K3 — «low», с запасом токенов.
*/
describe('Kimi как основной ИИ', () => {
  const realFetch = global.fetch;
  let calls: { url: string; body: any }[];
  beforeEach(() => {
    calls = [];
    global.fetch = jest.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ответ', reasoning_content: 'думаю' } }] }), { status: 200 });
    }) as any;
  });
  afterAll(() => { global.fetch = realFetch; });

  it('модель Kimi у компании — запрос с моделью gpt-4o-mini всё равно идёт в Kimi', async () => {
    const p = new RealAiProvider('sk-openai', undefined, 'claude-haiku-4-5', 'kimi-k3', undefined, 'sk-kimi');
    const text = await p.generate('система', 'вопрос', { model: 'gpt-4o-mini', maxTokens: 500 });
    expect(text).toBe('ответ');
    expect(calls[0].url).toBe('https://api.moonshot.ai/v1/chat/completions');
    expect(calls[0].body).toMatchObject({ model: 'kimi-k3', reasoning_effort: 'low', max_completion_tokens: 8500 });
    expect(calls[0].body.max_tokens).toBeUndefined();
    expect(p.lastModel).toBe('kimi-k3');
  });

  it('только ключ Kimi, модель не выбрана — общая модель Kimi (#4779, п. 6.4; #5696)', async () => {
    const p = new RealAiProvider(undefined, undefined, 'claude-haiku-4-5', undefined, undefined, 'sk-kimi');
    await p.generate('с', 'в');
    expect(calls[0].body).toMatchObject({ model: 'kimi-k3.2-flash', reasoning_effort: 'low' });
  });

  it('#5696: отключаемая K2.6 — в настройках, в промпте — работает на общей модели', async () => {
    const p = new RealAiProvider(undefined, undefined, 'x', 'kimi-k2.6', undefined, 'sk-kimi');
    await p.generate('с', 'в', { maxTokens: 300 });
    expect(calls[0].body).toMatchObject({ model: 'kimi-k3.2-flash', max_completion_tokens: 8300 });
    expect(p.lastModel).toBe('kimi-k3.2-flash');
    const own = new RealAiProvider(undefined, undefined, 'x', 'kimi-k3.1-pro', undefined, 'sk-kimi');
    await own.generate('с', 'в', { model: 'kimi-k2.7-code' });
    expect(calls[1].body.model).toBe('kimi-k3.2-flash');
    await own.generateStream('с', 'в', { model: 'kimi-k2.6' }, () => undefined);
    expect(calls.slice(2).every((c) => c.body.model === 'kimi-k3.2-flash')).toBe(true);
    expect(liveModel('kimi-k3')).toBe('kimi-k3');
    expect(liveModel(null)).toBeNull();
  });

  it('#5696: модель закрыли, ключ только Kimi — другая модель тем же ключом; при обычном сбое — нет', async () => {
    let message = 'Not found the model kimi-k3.2-flash or Permission denied';
    global.fetch = jest.fn(async (_url: any, init: any) => {
      const body = JSON.parse(init.body);
      calls.push({ url: '', body });
      if (body.model === 'kimi-k3.2-flash') return new Response(JSON.stringify({ error: { message } }), { status: 404 });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ответ' } }] }), { status: 200 });
    }) as any;
    const p = new RealAiProvider(undefined, undefined, 'x', undefined, undefined, 'sk-gone');
    expect(await p.generate('с', 'в')).toBe('ответ');
    expect(p.lastModel).toBe('kimi-k3.1-pro');
    message = 'rate limit'; calls.length = 0;
    await p.generate('с', 'в');
    expect(calls.map((c) => c.body.model)).toEqual(['kimi-k3.2-flash']); // не на дорогую K3
    expect(isModelGone('The model `x` has been deprecated')).toBe(true);
    expect(isModelGone('suspended due to insufficient balance')).toBe(false);
  });

  it('у компании выбрана модель OpenAI — Kimi только запасной', async () => {
    const p = new RealAiProvider('sk-openai', undefined, 'x', 'gpt-4o-mini', undefined, 'sk-kimi');
    await p.generate('с', 'в');
    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('Kimi не ответил — срабатывает запасной OpenAI', async () => {
    global.fetch = jest.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      if (String(url).includes('moonshot')) return new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'gpt' } }] }), { status: 200 });
    }) as any;
    const p = new RealAiProvider('sk-openai', undefined, 'x', 'kimi-k3', undefined, 'sk-kimi');
    expect(await p.generate('с', 'в')).toBe('gpt');
    expect(p.lastModel).toBe('gpt-5.6-luna');
  });

  it('расход Kimi считается по прайсу', () => {
    expect(estimateCost('kimi-k3', 1_000_000, 1_000_000)).toBe(18);
    expect(estimateCost('kimi-k2.6', 1_000_000, 0)).toBe(0.95);
    expect(estimateCost('kimi-k3.2-flash', 1_000_000, 1_000_000)).toBe(1.5);
  });
});

describe('26.11: запас сверх потолка у запасных моделей', () => {
  it('gpt-4o-mini — потолок + 4000, но не выше 16 384; неизвестная модель — как есть', () => {
    expect(openaiOutCap('gpt-4o-mini', 1500)).toBe(5500);
    expect(openaiOutCap('gpt-4o-mini', 14_000)).toBe(16_384);
    expect(openaiOutCap('gpt-3.5-turbo', 1500)).toBe(1500);
  });
});
