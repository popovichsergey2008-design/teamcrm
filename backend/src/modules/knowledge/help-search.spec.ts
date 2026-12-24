import { asksCompanyDocs, helpQueries, mergeHits } from './help-search';

describe('#5604: справка находится по словам человека', () => {
  it('ищем вопрос как задан и пересказ — если он другой', () => {
    expect(helpQueries('во сколько работают живые инженеры', 'рабочие часы сотрудников')).toEqual(['во сколько работают живые инженеры', 'рабочие часы сотрудников']);
    expect(helpQueries('Какой длины пароль?', 'какой длины пароль')).toEqual(['Какой длины пароль?']);
    expect(helpQueries(null, 'пароль')).toEqual(['пароль']);
  });
  it('документы компании — только когда о них спросили', () => {
    expect(asksCompanyDocs('что было в ТЗ на календарь')).toBe(true);
    expect(asksCompanyDocs('почему в #5604 так сделано')).toBe(true);
    expect(asksCompanyDocs('какой длины должен быть пароль')).toBe(false);
  });
  it('первое место по вопросу человека не вытесняется пересказом', () => {
    const h = (c: string) => ({ content: c });
    expect(mergeHits([[h('часы'), h('б')], [h('в'), h('б')]], 3).map((x) => x.content)).toEqual(['б', 'часы', 'в']);
    expect(mergeHits([[h('часы')], [h('в')]], 1)[0].content).toBe('часы');
  });
});
