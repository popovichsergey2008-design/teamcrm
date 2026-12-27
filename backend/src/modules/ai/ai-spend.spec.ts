import { AiSpendService } from './ai-spend.service';
import { asCheck, inCheck } from './check-context';
import { daysLeft, isMoneyError, lowMove, normalizeSpend, providerOfModel, purposeOf, rowUsd, unknownTooLong } from './ai-spend-rules';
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

describe('#5672: остаток Kimi переживает сбой связи', () => {
  const KEY = 'ai_balance_kimi';
  const make = (perDayTokens = 0) => {
    const saved: { value: Record<string, unknown> | null } = { value: null };
    const alerts: { kind: string; details: Record<string, unknown>; open: boolean }[] = [];
    const db = {
      one: async (sql: string, p: unknown[] = []) => {
        if (sql.includes('INSERT INTO platform_settings') && p[0] === KEY) {
          const v = JSON.parse(p[1] as string);
          saved.value = sql.includes('EXCLUDED.value ||') ? { ...v, ...(saved.value ?? {}) } : v;
          return { value: saved.value };
        }
        if (sql.includes('INSERT INTO ai_money_alerts')) { alerts.push({ kind: p[1] as string, details: JSON.parse(p[2] as string), open: true }); return { id: String(alerts.length) }; }
        return null;
      },
      many: async (sql: string) => {
        if (sql.includes('FROM ai_money_alerts')) return alerts.map((a, i) => ({ id: String(i + 1), provider: 'kimi', kind: a.kind, created_at: new Date() })).filter((_, i) => alerts[i].open);
        if (sql.includes('FROM ai_usage')) return perDayTokens ? [{ day: '', model: 'kimi-k3.1-pro', feature: 'x', purpose: null, input: String(perDayTokens), output: '0', stored: 0, calls: 1 }] : [];
        return [];
      },
      query: async (sql: string, p: unknown[]) => { if (sql.includes('closed_at=now()')) alerts[Number(p[0]) - 1].open = false; },
    };
    const svc = new AiSpendService(db as never, { resolve: async () => null, globalKeys: () => ({ kimiKey: 'k' }) } as never);
    return { svc, saved, alerts };
  };
  const real = global.fetch;
  const answers = (usd: number) => { global.fetch = (async () => ({ ok: true, json: async () => ({ data: { available_balance: usd } }) })) as never; };
  const down = () => { global.fetch = (async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as never; };
  afterEach(() => { global.fetch = real; });
  const kimi = async (s: AiSpendService) => (await s.view()).providers.find((p) => p.id === 'kimi');

  it('связь пропала — видна последняя сумма и её время; вернулась — свежая', async () => {
    const { svc } = make();
    answers(10.89);
    const first = await kimi(svc);
    expect(first?.balance).toMatchObject({ usd: 10.89, source: 'provider', stale: false });
    down();
    expect((await kimi(svc))?.balance).toMatchObject({ usd: 10.89, stale: true, at: first?.balance?.at });
    answers(9.5);
    expect((await kimi(svc))?.balance).toMatchObject({ usd: 9.5, stale: false });
  });
  it('час без остатка — одно предупреждение, вернулась связь — снято', async () => {
    const { svc, saved, alerts } = make();
    answers(10.89); await svc.tick();
    down(); await svc.tick();
    expect(alerts).toHaveLength(0);
    saved.value = { ...saved.value, failSince: new Date(Date.now() - 61 * 60_000).toISOString() };
    await svc.tick(); await svc.tick();
    expect(alerts.map((a) => [a.kind, a.details.leftUsd])).toEqual([['unknown', 10.89]]);
    answers(10); await svc.tick();
    expect(alerts[0].open).toBe(false);
  });
  it('«меньше двух дней» приходит и по свежему остатку, и во время сбоя — по расчёту', async () => {
    const fresh = make(3_000_000); // 6 $ за трое суток — 2 $ в день
    answers(3); await fresh.svc.tick();
    expect(fresh.alerts.map((a) => a.kind)).toEqual(['low']);
    const lost = make(3_000_000);
    answers(9); await lost.svc.tick();
    expect(lost.alerts).toHaveLength(0);
    down(); await lost.svc.tick();
    expect(lost.alerts).toMatchObject([{ kind: 'low', details: { leftUsd: 3 } }]);
  });
  it('порог — час от начала сбоя', () => {
    const t = Date.parse('2026-12-27T10:00:00Z');
    expect(unknownTooLong({ failSince: '2026-12-27T09:01:00Z' }, t)).toBe(false);
    expect(unknownTooLong({ failSince: '2026-12-27T09:00:00Z' }, t)).toBe(true);
    expect(unknownTooLong({ usd: 1, at: '2026-12-27T01:00:00Z' }, t)).toBe(false);
  });
});
