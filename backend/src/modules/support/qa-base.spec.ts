import { qaBaseFor, scrubRu } from './qa-base';

describe('#5263: английская база ответов без российских реалий', () => {
  const base = [
    { id: 'QB-007', question: 'Работает ли Slack в России?', answer: 'x' },
    { id: 'QB-286', question: 'Q', answer: 'Security: servers in Russia, 152-FZ, roles and permissions, guests, no VPN needed.' },
    { id: 'A-286', question: 'Сколько стоит?', aliases: ['цена'], answer: '990 ₽' },
  ];
  const over = { 'QB-007': { hidden: true }, 'A-286': { question: 'How much does QEVO cost?', answer: '$5 per user per month billed annually, or $6 monthly.' } };
  it('русская версия — как есть', () => {
    expect(qaBaseFor('ru', base, over)).toBe(base);
  });
  it('английская: скрытые убраны, заменённые — английские, в остальных нет России, 152-ФЗ и VPN', () => {
    const en = qaBaseFor('en', base, over);
    expect(en.map((e) => e.id)).toEqual(['QB-286', 'A-286']);
    expect(en[0].answer).toBe('Security: servers in the EU, roles and permissions, guests.');
    expect(en[1].answer).toContain('$5');
    expect(en[1].aliases).toEqual([]);
  });
  it('реестр российского ПО и «без VPN» в списке через точку с запятой', () => {
    const s = scrubRu('Security & access: Servers in Russia, no VPN; 152-FZ; Encrypted connections; Russian software registry and certificates; On-premises installation.');
    expect(s).not.toMatch(/Russia|152|VPN/);
    expect(s).toContain('servers in the EU; Encrypted connections; On-premises installation.');
  });
});

describe('#5309: правки базы из обучения агента', () => {
  it('замена ответа, скрытие и новый вопрос', () => {
    const { qaMerged } = jest.requireActual('./qa-base');
    const base = [{ id: 'QB-1', segment: 'A', question: 'q1', answer: 'a1' }, { id: 'QB-2', segment: 'A', question: 'q2', answer: 'a2' }];
    const over = new Map<string, Record<string, unknown>>([
      ['QB-1', { answer: 'новый ответ' }], ['QB-2', { hidden: true }], ['QU-001', { question: 'новый вопрос', answer: 'ответ' }],
    ]);
    const out = qaMerged(over, base);
    expect(out.map((e: { id: string }) => e.id)).toEqual(['QB-1', 'QU-001']);
    expect(out[0]).toMatchObject({ question: 'q1', answer: 'новый ответ' });
  });
});
