import { stuckSpaceLetter, stuckVerifyLetter } from './stuck-letters';

describe('#5530: письма застрявшим', () => {
  it('письмо 1: тема, кнопка, текст', () => {
    const l = stuckVerifyLetter('https://app.qevo.one/?verify=abc');
    expect(l.subject).toBe('Остался один шаг: подтвердите почту в Qevo');
    expect(l.html).toContain('href="https://app.qevo.one/?verify=abc"');
    expect(l.html).toContain('>Подтвердить и войти</a>');
    expect(l.text).toContain('Без этого не получится пригласить коллег.');
    expect(l.text.trim().endsWith('Евгения, команда Qevo')).toBe(true);
  });
  it('письмо 2: тема, кнопка, текст', () => {
    const l = stuckSpaceLetter('https://app.qevo.one');
    expect(l.subject).toBe('Помочь с пространством в Qevo?');
    expect(l.html).toContain('>Открыть Qevo</a>');
    expect(l.text).toContain('в окне «Давайте познакомимся» укажите своё имя и название пространства');
  });
});
