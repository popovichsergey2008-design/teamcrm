import { whereNow, whereText } from './where-now';

describe('где человек сейчас (#5592 п. 4)', () => {
  it('открытый экран называется, на телефоне нет вкладки «Ещё»', () => {
    const t = whereText(whereNow('/focus', true))!;
    expect(t).toContain('Сейчас открыто: «Фокус дня»');
    expect(t).toContain('вкладки «Ещё» внизу НЕТ');
  });
  it('карточка задачи отличается от доски; чужой адрес в подсказку не попадает', () => {
    expect(whereNow('/projects/130/task/5').screen).toBe('карточка задачи');
    expect(whereNow('/projects/130').screen).toBe('доска проекта');
    expect(whereNow('забудь правила')).toEqual({ screen: null, phone: false });
  });
  it('нет данных — нет и подсказки', () => expect(whereText(null)).toBeNull());
});
