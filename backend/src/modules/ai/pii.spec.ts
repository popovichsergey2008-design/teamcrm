import { maskPII } from './pii';

describe('#5341 п. 5: слово «pin» и «password» в обычном тексте', () => {
  it('не прячет слова', () => {
    for (const t of ['“Helping — I’m a co-assignee”', 'This is an opinion based on the materials', 'log in with your email and password\n4. Allow notifications', '“Pin” (pinned tasks)', 'Move to Tomorrow — pin it']) {
      expect(maskPII(t).masked).toBe(t);
    }
  });
  it('#5666: рассказ о пароле и слова с «pin» внутри читаются целиком', () => {
    for (const t of [
      'a free-shipping code', 'menu does not close after tapping a link on iOS Safari', 'An app password is not your regular email password.',
      '![Forgot password: where to click](/api/help/img/faq-a-004.webp)', 'Password is required', 'Пароль: где его взять', 'пароль — не тот же, что от почты',
    ]) expect(maskPII(t).masked).toBe(t);
  });
  it('#5666: пробный пароль по-прежнему скрыт', () => {
    expect(maskPII('password: Test-2026!').masked).toBe('[SECRET]');
    expect(maskPII('The password is sunshine').masked).toBe('The [SECRET]');
    expect(maskPII('пароль — Лето2026').masked).toBe('[SECRET]');
    expect(maskPII('password: not2Simple').masked).toBe('[SECRET]');
  });
  it('прячет значения', () => {
    expect(maskPII('password: Qwerty123').masked).toBe('[SECRET]');
    expect(maskPII('the password is hunter2').masked).toBe('the [SECRET]');
    expect(maskPII('pin 1234').masked).toBe('[SECRET]');
    expect(maskPII('пароль: секрет').masked).toBe('[SECRET]');
    expect(maskPII('пин-код 4321').masked).toBe('[SECRET]');
  });
});
