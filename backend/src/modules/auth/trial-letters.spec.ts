import { trialKey, trialLetter, trialStep } from './trial-letters';

const end = new Date('2027-01-01T08:22:00Z');
const at = (s: string) => new Date(s);

describe('#5545: письма о конце пробного периода', () => {
  it('Письмо 1 — за 2 дня, Письмо 2 — на следующий день после конца', () => {
    expect(trialStep(end, at('2026-12-30T08:21:00Z'))).toBeNull();
    expect(trialStep(end, at('2026-12-30T08:22:00Z'))).toBe(1);
    expect(trialStep(end, at('2026-12-31T08:22:00Z'))).toBeNull();
    expect(trialStep(end, at('2027-01-01T09:00:00Z'))).toBeNull();
    expect(trialStep(end, at('2027-01-02T08:22:00Z'))).toBe(2);
    expect(trialStep(end, at('2027-01-04T08:22:00Z'))).toBeNull();
  });
  it('продлили пробный — другой ключ, письма заново', () => {
    expect(trialKey(1, '5', '9', end)).not.toBe(trialKey(1, '5', '9', at('2027-02-01T08:22:00Z')));
  });
  it('тексты: дата по поясу человека, имя — только похожее на имя', () => {
    const a = trialLetter(1, 'Иван Петров', at('2027-01-01T21:33:00Z'), 'Europe/Moscow');
    expect(a.subject).toBe('Через 2 дня закончится пробный период Qevo');
    expect(a.text).toMatch(/^Здравствуйте, Иван! Это Евгения из команды Qevo\. 2 января закончится ваш бесплатный пробный период\./);
    expect(a.text).toContain('449 ₽ за человека в месяц, а при оплате сразу за год 399 ₽');
    const b = trialLetter(2, 'user_77', end, 'нет такого пояса');
    expect(b.subject).toBe('Пробный период Qevo закончился');
    expect(b.text).toMatch(/^Здравствуйте! Это Евгения/);
  });
});
