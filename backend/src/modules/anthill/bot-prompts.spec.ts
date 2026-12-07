import { BOT_PROMPT_KEYS, BOT_PROMPTS, IDENTITY } from './bot-prompts';
import { trimParams } from './bot-trace';

describe('#5127: промпты бота — набор для «Настройки бота → Промпты»', () => {
  it('у каждого промпта есть понятные название, описание и непустой текст', () => {
    expect(BOT_PROMPT_KEYS.length).toBeGreaterThanOrEqual(7);
    for (const key of BOT_PROMPT_KEYS) {
      const d = BOT_PROMPTS[key];
      // #5176: ключ фонового помощника — agent.loops (ТЗ TZ_AGENT_LOOPS называет его так)
      expect(key.startsWith('anthill.') || key === 'agent.loops').toBe(true);
      expect(d.title.length).toBeGreaterThan(3);
      expect(d.description.length).toBeGreaterThan(20);
      expect(d.body.length).toBeGreaterThan(40);
    }
  });
  it('ответ собирается из «кто такой бот» + «правила ответа» — раньше это была одна константа', () => {
    expect(IDENTITY).toMatch(/QEVO Bot/);
    expect(BOT_PROMPTS['anthill.answer_rules'].body).not.toMatch(/^Ты — QEVO Bot/);
    expect(BOT_PROMPTS['anthill.plan'].body).toMatch(/"calls"/);
    expect(BOT_PROMPTS['anthill.memory'].body).toMatch(/preference/);
  });
  it('след: параметры инструментов режутся, вложенность не копится', () => {
    const p = trimParams({ q: 'x'.repeat(500), n: 3, ok: true, none: null, list: ['a', 'y'.repeat(300)], deep: { a: 1 } });
    expect((p.q as string).length).toBe(201);
    expect(p.n).toBe(3);
    expect(p.ok).toBe(true);
    expect(p.none).toBeNull();
    expect((p.list as string[])[1].length).toBe(201);
    expect(p.deep).toBe('{…}');
  });
});
