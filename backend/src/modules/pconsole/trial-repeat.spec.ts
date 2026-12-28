import { findRepeats, mailKey, phoneKey, repeatReasons, RepeatProfile, similarName, sitesOf } from './trial-repeat-rules';

const p = (id: string, x: Partial<RepeatProfile> = {}): RepeatProfile => ({
  id, name: `Компания ${id}${id}${id}`, createdAt: new Date(2026, 11, Number(id)), trialEndsAt: new Date(2026, 11, Number(id) + 14),
  emails: [], phones: [], telegrams: [], browsers: [], colleagues: [], sites: [], ...x,
});

describe('#5687: возможно, повторный пробный', () => {
  it('почта, записанная иначе, — та же', () => {
    expect(mailKey('Ivan.Petrov+1@Gmail.com')).toBe(mailKey('ivanpetrov@googlemail.com'));
    expect(mailKey('ivan.petrov@ya.ru')).toBe(mailKey('ivan-petrov@yandex.ru'));
    expect(mailKey('a+2@romashka.ru')).toBe('a@romashka.ru');
    // точки в обычной почте значимы
    expect(mailKey('i.petrov@romashka.ru')).not.toBe(mailKey('ipetrov@romashka.ru'));
    expect(phoneKey('8 (926) 111-22-33')).toBe(phoneKey('+79261112233'));
    expect(phoneKey('123')).toBeNull();
  });
  it('один сильный признак — отметка, один средний — нет, два средних — отметка', () => {
    expect(repeatReasons(p('2', { browsers: ['b:1'] }), p('1', { browsers: ['b:1'] })).map((r) => r.code)).toEqual(['browser']);
    expect(repeatReasons(p('2', { sites: ['romashka.ru'] }), p('1', { sites: ['romashka.ru'] }))).toEqual([]);
    expect(repeatReasons(p('2', { sites: ['romashka.ru'] }), p('1', { sites: ['romashka.ru'] }), 7).map((r) => [r.code, r.count])).toEqual([['site', 1], ['tasks', 7]]);
    expect(repeatReasons(p('2', { colleagues: ['a@b.ru'] }), p('1', { colleagues: ['a@b.ru'] }), 4)).toEqual([]);
  });
  it('разные люди из одного офиса — без отметки', () => {
    expect(findRepeats([p('1', { emails: ['a@b.ru'], browsers: ['b:1'] }), p('2', { emails: ['c@b.ru'], browsers: ['b:2'] })], new Map(), new Set())).toEqual({});
  });
  it('отмечается новое, а не прежнее; снятая пара не возвращается', () => {
    const all = [p('2', { phones: ['9'] }), p('1', { phones: ['9'] })];
    expect(Object.keys(findRepeats(all, new Map(), new Set()))).toEqual(['2']);
    expect(findRepeats(all, new Map(), new Set(['2:1']))).toEqual({});
  });
  it('похожее название: своё — да, стандартное и короткое — нет', () => {
    expect(similarName('ООО «Ромашка»', 'ромашка')).toBe(true);
    expect(similarName('Ромашка Плюс', 'Ромашка')).toBe(true);
    expect(similarName('Ромашка', 'Ромашкa')).toBe(true);
    expect(similarName('Моё пространство', 'Моё пространство')).toBe(false);
    expect(similarName('орп', 'орп')).toBe(false);
    expect(similarName('Ромашка', 'Василёк')).toBe(false);
  });
  it('сайт: свой берём, почту и общие сервисы — нет', () => {
    expect(sitesOf('Лендинг https://www.romashka.ru/price, макет figma.com/x, почта info@vasilek.ru')).toEqual(['romashka.ru']);
  });
});
