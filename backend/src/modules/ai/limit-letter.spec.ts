import { limitAlert } from './ai-trial';
import { limit90Letter } from './limit-letter';

describe('#5705: письмо на 90 % лимита ИИ', () => {
  it('пороги: 80, 90, 100; перескочил всё сразу — только 100', () => {
    expect(limitAlert(899_999, 1_000_000)).toBe(80);
    expect(limitAlert(900_000, 1_000_000)).toBe(90);
    expect(limitAlert(1_200_000, 1_000_000)).toBe(100);
    expect(limitAlert(4_500_000, 5_000_000)).toBe(90); // свой лимит компании
  });
  it('текст из задачи, кнопка — на вкладку ключей; имени нет — «Здравствуйте!»', () => {
    const l = limit90Letter({ name: 'Иван Петров', email: 'i@x.ru', space: 'Ромашка', used: '900 000', limit: '1 000 000' });
    expect(l.subject).toBe('Лимит ИИ в Qevo почти закончился');
    expect(l.text).toContain('Здравствуйте, Иван!\n\nВ пространстве «Ромашка» израсходовано 900 000 из 1 000 000 токенов ИИ за этот месяц.');
    expect(l.html).toContain('/settings/integrations?tab=ai"');
    expect(limit90Letter({ name: 'ivan77', email: 'ivan77@x.ru', space: 'Р', used: '1', limit: '2' }).text).toMatch(/^Здравствуйте!\n/);
  });
});
