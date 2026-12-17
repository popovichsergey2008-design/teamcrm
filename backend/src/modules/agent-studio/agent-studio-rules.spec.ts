import { hashToken, looksLikeAgentToken, newAgentToken, rollbackTarget, tokenMayCall, validName } from './agent-studio-rules';

describe('#5127: обучение агента — что можно ключу Claude Code', () => {
  it('ключ с префиксом, хэш детерминированный', () => {
    const t = newAgentToken();
    expect(t.token.startsWith('qevo_agent_')).toBe(true);
    expect(looksLikeAgentToken(t.token)).toBe(true);
    expect(t.hash).toBe(hashToken(t.token));
    expect(looksLikeAgentToken('qevo_pat_abc')).toBe(false);
  });
  it.each([
    ['GET', '/api/pc/agent/overview'], ['GET', '/api/pc/agent/prompts/anthill.plan'], ['GET', '/api/pc/agent/traces?limit=20'],
    ['POST', '/api/pc/agent/prompts/anthill.plan/versions'], ['POST', '/api/pc/agent/prompts/anthill.plan/versions/4/sandbox'],
    ['POST', '/api/pc/agent/sandbox/ask'], ['POST', '/api/pc/agent/sandbox/meeting'], ['GET', '/api/pc/agent/meetings/12/transcript'],
  ])('можно: %s %s', (m, p) => expect(tokenMayCall(m, p)).toBe(true));
  it.each([
    ['POST', '/api/pc/agent/prompts/anthill.plan/versions/4/activate'], ['POST', '/api/pc/agent/prompts/anthill.plan/rollback'],
    ['POST', '/api/pc/agent/tokens'], ['DELETE', '/api/pc/agent/tokens/3'], ['GET', '/api/pc/owner/secrets'], ['GET', '/api/tasks'],
  ])('нельзя: %s %s', (m, p) => expect(tokenMayCall(m, p)).toBe(false));
  it('откат — на последнюю рабочую до активной', () => {
    expect(rollbackTarget([{ version: 1, status: 'deprecated' }, { version: 2, status: 'deprecated' }, { version: 3, status: 'active' }, { version: 4, status: 'draft' }])).toBe(2);
    expect(rollbackTarget([{ version: 1, status: 'active' }])).toBeNull();
  });
  it('название ключа', () => {
    expect(validName(' Claude  Бориса ')).toBe('Claude Бориса');
    expect(validName('x')).toBeNull();
  });
});

describe('#5309: ключу можно черновик справки и ответа, нельзя включать для всех', () => {
  it.each([
    ['PUT', '/api/pc/agent/handbook/05-proekty.md'], ['POST', '/api/pc/agent/handbook/05-proekty.md/versions/2/sandbox'],
    ['POST', '/api/pc/agent/qa'], ['PUT', '/api/pc/agent/qa/QB-077'], ['POST', '/api/pc/agent/qa/QB-077/versions/1/sandbox'], ['POST', '/api/pc/agent/sandbox/run'],
    ['PUT', '/api/pc/agent/tools/work_report'], ['PUT', '/api/pc/agent/settings/loops.daily_limit'], ['POST', '/api/pc/agent/settings/loops.daily_limit/versions/1/sandbox'],
  ])('можно: %s %s', (m, p) => expect(tokenMayCall(m, p)).toBe(true));
  it.each([
    ['POST', '/api/pc/agent/handbook/05-proekty.md/versions/2/activate'], ['POST', '/api/pc/agent/qa/QB-077/rollback'], ['PUT', '/api/pc/agent/loops/mode'], ['POST', '/api/pc/agent/settings/loops.daily_limit/versions/1/activate'],
  ])('нельзя: %s %s', (m, p) => expect(tokenMayCall(m, p)).toBe(false));
});
