import { maskPII } from './pii';

describe('#5341 п. 5: слово «pin» и «password» в обычном тексте', () => {
  it('не прячет слова', () => {
    for (const t of ['“Helping — I’m a co-assignee”', 'This is an opinion based on the materials', 'log in with your email and password\n4. Allow notifications', '“Pin” (pinned tasks)', 'Move to Tomorrow — pin it']) {
      expect(maskPII(t).masked).toBe(t);
    }
  });
  it('прячет значения', () => {
    expect(maskPII('password: Qwerty123').masked).toBe('[SECRET]');
    expect(maskPII('the password is hunter2').masked).toBe('the [SECRET]');
    expect(maskPII('pin 1234').masked).toBe('[SECRET]');
    expect(maskPII('пароль: секрет').masked).toBe('[SECRET]');
    expect(maskPII('пин-код 4321').masked).toBe('[SECRET]');
  });
});
