import { CareFacts, careLetter, nextCareLetter } from './care-letters';

const at = (day: number, h = 0) => new Date(Date.UTC(2026, 11, 1 + day, h));
const f = (o: Partial<CareFacts> = {}): CareFacts => ({
  signupAt: at(0), firstLoginAt: at(0, 1), steps: [], aSentAt: null, lastLetterAt: null, botAskedImprove: false, botAskedUseful: false, ...o,
});

describe('#5497 письма А, Б и В', () => {
  it('А — на 4-й день после входа, в том числе ночью', () => {
    expect(nextCareLetter(f(), at(4))).toBeNull();
    expect(nextCareLetter(f(), at(4, 1))).toBe('a');
  });
  it('Б — ещё через 4 дня после ушедшего А, потом ничего', () => {
    const a = { steps: ['a' as const], aSentAt: at(4, 1), lastLetterAt: at(4, 1) };
    expect(nextCareLetter(f(a), at(8))).toBeNull();
    expect(nextCareLetter(f(a), at(8, 2))).toBe('b');
    expect(nextCareLetter(f({ ...a, aSentAt: null }), at(8, 2))).toBeNull();
    expect(nextCareLetter(f({ steps: ['a', 'b'], aSentAt: at(4, 1), lastLetterAt: at(8, 2) }), at(20))).toBeNull();
  });
  it('В — через 3 дня без входа, один раз; вошёл позже — дальше А', () => {
    expect(nextCareLetter(f({ firstLoginAt: null }), at(2, 23))).toBeNull();
    expect(nextCareLetter(f({ firstLoginAt: null }), at(3))).toBe('c');
    expect(nextCareLetter(f({ firstLoginAt: null, steps: ['c'], lastLetterAt: at(3) }), at(9))).toBeNull();
    expect(nextCareLetter(f({ firstLoginAt: at(5), steps: ['c'], lastLetterAt: at(3) }), at(9))).toBe('a');
  });
  it('между письмами не меньше 3 дней; через месяц после срока не пишем', () => {
    expect(nextCareLetter(f({ lastLetterAt: at(3) }), at(5))).toBeNull();
    expect(nextCareLetter(f({ lastLetterAt: at(3) }), at(6))).toBe('a');
    expect(nextCareLetter(f(), at(40))).toBeNull();
  });
  it('бот уже спросил то же самое — письма нет', () => {
    expect(nextCareLetter(f({ botAskedImprove: true }), at(5))).toBeNull();
    expect(nextCareLetter(f({ steps: ['a'], aSentAt: at(4), lastLetterAt: at(4), botAskedUseful: true }), at(9))).toBeNull();
  });
  it('без имени — просто «Здравствуйте!»', () => {
    expect(careLetter('a', null).text.startsWith('Здравствуйте! Это Евгения из команды Qevo.')).toBe(true);
    expect(careLetter('c', 'Анна Петрова').text.startsWith('Здравствуйте, Анна!')).toBe(true);
    expect(careLetter('b', '').subject).toBe('Один короткий вопрос от Qevo');
  });
});
