import { AiSpendService } from './ai-spend.service';

/**
 * #5702: OpenAI остаток не отдаёт, его вписывают в консоли — предупреждение «меньше чем на два дня»
 * должно срабатывать и по вписанной сумме, письмом и строкой в колокольчике (user_id у письма).
 */
describe('#5702: предупреждение об остатке OpenAI', () => {
  const run = async (usd: number, spentPerDay: number) => {
    const sent: { sql: string; params: unknown[] }[] = [];
    const db = {
      one: (sql: string) => Promise.resolve(
        sql.includes('SELECT value FROM platform_settings') ? { value: { checksDailyUsd: 2, balances: { openai: { usd, at: new Date().toISOString() } } } }
          : sql.includes('INSERT INTO ai_money_alerts') || sql.includes('FROM tenants WHERE is_platform') ? { id: '2' } : null),
      many: (sql: string) => Promise.resolve(
        sql.includes('FROM ai_usage u') && sql.includes('3 days') ? [{ day: 'x', model: 'whisper-1', feature: 'stt', purpose: null, input: '0', output: '0', stored: spentPerDay * 3, calls: 1 }]
          : sql.includes('FROM pc_accounts') ? [{ id: '1', email: 'owner@t.test', full_name: 'Владелец', user_id: '77' }] : []),
      query: (sql: string, params: unknown[]) => { sent.push({ sql, params }); return Promise.resolve({ rows: [] }); },
    };
    const settings = { resolve: () => Promise.resolve(null), globalKeys: () => ({}) };
    await new AiSpendService(db as never, settings as never).tick();
    return sent.filter((x) => x.sql.includes('mail_outbox'));
  };

  it('хватит меньше чем на два дня — письмо и колокольчик', async () => {
    const [m] = await run(0.6, 0.5);
    expect(m.params[1]).toBe('77');
    expect(m.params[3]).toContain('денег на счёте OpenAI');
    expect(m.params[4]).toContain('осталось около $0.60');
  });
  it('хватит надолго — молчим', async () => {
    expect(await run(5, 0.5)).toEqual([]);
  });
});
