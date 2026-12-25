import { AiSpendService } from './ai-spend.service';
import { asCheck, inCheck } from './check-context';
import { daysLeft, isMoneyError, lowMove, normalizeSpend, providerOfModel, purposeOf, rowUsd } from './ai-spend-rules';
import { noteMoneyError, onMoneyError } from './money-errors';
import { AiService } from './ai.service';

describe('#5618: расход и деньги у поставщиков', () => {
  it('поставщик — по модели, заглушка не считается', () => {
    expect(['gpt-6-luna', 'whisper-1', 'text-embedding-3-small', 'kimi-k3.1-pro', 'yandex:yandexgpt', 'claude-haiku-4-5', 'meta-llama/x:free', 'mock-llm', 'tavily_own'].map(providerOfModel))
      .toEqual(['openai', 'openai', 'openai', 'kimi', 'yandex', 'anthropic', 'openrouter', null, null]);
  });
  it('назначение: проверка важнее функции', () => {
    expect(purposeOf('anthill_answer')).toBe('bot');
    expect(purposeOf('anthill_answer', 'check')).toBe('checks');
    expect(purposeOf('sandbox_run')).toBe('checks');
    expect(purposeOf('agent_loops')).toBe('loops');
    expect(purposeOf('meeting_transcribe')).toBe('meetings');
    expect(purposeOf('embedding')).toBe('other');
  });
  it('звук — записанная стоимость, текст — по прайсу', () => {
    expect(rowUsd({ model: 'whisper-1', input: 0, output: 0, stored: 0.6 })).toBeCloseTo(0.6);
    expect(rowUsd({ model: 'kimi-k3.1-pro', input: 1_000_000, output: 100_000, stored: 0 })).toBeCloseTo(3);
  });
  it('«денег нет» отличается от предела частоты', () => {
    expect(isMoneyError('You exceeded your current quota, please check your plan and billing details.')).toBe(true);
    expect(isMoneyError('Your account is suspended due to insufficient balance')).toBe(true);
    expect(isMoneyError('HTTP 429: exceeded_current_quota_error')).toBe(true);
    expect(isMoneyError('HTTP 429: Rate limit reached for gpt-6-luna on tokens per min')).toBe(false);
  });
  it('предупреждение: меньше двух дней — открыть, больше трёх — снять, между — не трогать', () => {
    expect(daysLeft(6, 4)).toBe(1.5);
    expect(daysLeft(6, 0)).toBeNull();
    expect(lowMove(1.5, false)).toBe('open');
    expect(lowMove(2.5, false)).toBe('keep');
    expect(lowMove(2.5, true)).toBe('keep');
    expect(lowMove(4, true)).toBe('close');
  });
  it('настройка: предел 0 — это ноль, мусор — по умолчанию', () => {
    expect(normalizeSpend({ checksDailyUsd: 0 }).checksDailyUsd).toBe(0);
    expect(normalizeSpend(null)).toEqual({ checksDailyUsd: 2, balances: {} });
    expect(normalizeSpend({ balances: { openai: { usd: 'x', at: 'y' } } }).balances).toEqual({});
  });
  it('сигнал о деньгах доходит до слушателя, обычная ошибка — нет', () => {
    const got: string[] = [];
    onMoneyError((p) => got.push(p));
    noteMoneyError('openai', 'k', 'HTTP 500');
    noteMoneyError('openai', 'k', 'HTTP 429: insufficient_quota');
    onMoneyError(null);
    expect(got).toEqual(['openai']);
  });
});

describe('#5618, п. 3: предел останавливает только проверки', () => {
  const spend = (spentTokens: number) => new AiSpendService({
    one: async () => ({ value: { checksDailyUsd: 1 } }),
    many: async () => [{ day: '', model: 'kimi-k3.1-pro', feature: 'anthill_answer', purpose: 'check', input: String(spentTokens), output: '0', stored: 0, calls: 1 }],
  } as never, {} as never);
  const ai = (s: AiSpendService) => new AiService({ get: () => undefined } as never, {} as never, {} as never,
    { resolve: async () => ({ source: 'none' }) } as never, {} as never, {} as never, {} as never, s);

  it('ниже предела — проходит, на пределе — понятный отказ', async () => {
    await expect(spend(400_000).assertChecks()).resolves.toBeUndefined();
    await expect(spend(500_000).assertChecks()).rejects.toThrow(/предел проверок исчерпан/i);
  });
  it('ответ человеку идёт и на пределе, запрос проверки — нет', async () => {
    const svc = ai(spend(900_000));
    await expect(svc.embedModelFor('1')).resolves.toBe('mock-embed');
    await expect(asCheck(() => svc.embedModelFor('1'))).rejects.toThrow(/предел проверок/i);
    expect(inCheck()).toBe(false);
  });
});
