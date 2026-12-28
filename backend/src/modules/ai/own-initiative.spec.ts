import { AiService } from './ai.service';
import { EMBED_DIM } from './ai.provider';
import { inLimitSql, isOwnInitiative } from './own-initiative';

describe('#5688: лимит ИИ — только то, что человек сделал или попросил', () => {
  it('фоновая работа QEVO в лимит не идёт, просьбы человека — идут', () => {
    for (const f of ['embedding', 'agent_loops', 'morning_voice', 'focus_brief', 'news_highlight']) expect(isOwnInitiative(f)).toBe(true);
    for (const f of ['anthill_plan', 'anthill_answer', 'nl_command', 'meeting_analyze', 'chat_tasks_extract', 'brain']) expect(isOwnInitiative(f)).toBe(false);
  });
  it('условие одно на все экраны и не теряет строки без названия', () => {
    expect(inLimitSql('u.feature')).toMatch(/^COALESCE\(u\.feature, ''\) NOT IN \('agent_loops', 'embedding'/);
  });

  const make = (vec: () => number[]) => {
    const s = Object.create(AiService.prototype) as AiService & Record<string, unknown>;
    const embed = jest.fn(async () => vec());
    Object.assign(s, { sharedVec: new Map(), embed, providerFor: async () => ({ embedModel: 'text-embedding-3-small' }) });
    return { s, embed };
  };
  it('справка: второе пространство берёт готовый вектор', async () => {
    const { s, embed } = make(() => Array(EMBED_DIM).fill(0.5));
    await Promise.all([s.embedShared('1', 'Как создать задачу'), s.embedShared('2', 'Как создать задачу')]);
    await s.embedShared('3', 'Как создать задачу');
    expect(embed).toHaveBeenCalledTimes(1);
  });
  it('заглушка при сбое ИИ не раздаётся остальным', async () => {
    const { mockEmbed } = jest.requireActual('./ai.provider');
    const { s, embed } = make(() => mockEmbed('Как создать задачу'));
    await s.embedShared('1', 'Как создать задачу');
    await s.embedShared('2', 'Как создать задачу');
    expect(embed).toHaveBeenCalledTimes(2);
  });
});
