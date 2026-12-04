import { hashToken, looksLikeToken, newToken, scopeAllows, validName } from './api-token-rules';

describe('#5127: ключи доступа по API для внешних помощников', () => {
  it('ключ с префиксом, хэш детерминированный, подсказка — хвост ключа', () => {
    const t = newToken();
    expect(t.token.startsWith('qevo_pat_')).toBe(true);
    expect(looksLikeToken(t.token)).toBe(true);
    expect(t.hash).toBe(hashToken(t.token));
    expect(t.token.endsWith(t.hint)).toBe(true);
    expect(newToken().token).not.toBe(t.token);
  });
  it('JWT и мусор за ключ не принимаются', () => {
    expect(looksLikeToken('eyJhbGciOiJIUzI1NiJ9.e30.abc')).toBe(false);
    expect(looksLikeToken('qevo_pat_')).toBe(false);
  });
  it.each([
    ['GET', '/api/anthill/skills'], ['POST', '/api/anthill/skills'], ['PATCH', '/api/anthill/admin'],
    ['POST', '/api/anthill/sessions/7/ask'], ['POST', '/api/knowledge/reindex?scope=hub'],
    ['POST', '/api/projects/130/hub/items/21/learn'], ['GET', '/api/projects/130/hub'],
    ['GET', '/api/tasks/5110'], ['GET', '/api/users'], ['GET', '/api/search?q=бот'], ['GET', '/api/auth/organizations'],
  ])('область bot открывает %s %s', (m, p) => expect(scopeAllows('bot', m, p)).toBe(true));
  it.each([
    ['PATCH', '/api/users/115'], ['POST', '/api/tasks'], ['DELETE', '/api/tasks/5110'], ['POST', '/api/projects'],
    ['GET', '/api/billing/status'], ['GET', '/api/security/policy'], ['POST', '/api/auth/api-tokens'],
    ['POST', '/api/auth/login'], ['GET', '/api/anthillx'], ['POST', '/api/chats/7/messages'],
  ])('и закрывает %s %s', (m, p) => expect(scopeAllows('bot', m, p)).toBe(false));
  it('неизвестная область — ничего', () => expect(scopeAllows('admin', 'GET', '/api/anthill/skills')).toBe(false));
  it('название ключа — 2–120 знаков', () => {
    expect(validName('  Claude   Бориса ')).toBe('Claude Бориса');
    expect(validName('a')).toBeNull();
    expect(validName('x'.repeat(121))).toBeNull();
  });
});
