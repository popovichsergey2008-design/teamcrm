import { agreementFrom, detectAgreements } from './catcher-rules';
import { DEFAULT_WORDS, parseWords, wordHit, wordPhrases } from './catcher-words';
import { SETTINGS, settingValue } from '../bot-texts/settings';

const R = parseWords(DEFAULT_WORDS);
const members = [{ id: '1', name: 'Сергей Попович' }, { id: '2', name: 'Boris Chest' }, { id: '3', name: 'Глеб' }];
const ctx = (dm: boolean) => ({ authorId: '2', members: dm ? members.slice(0, 2) : members, dm, now: new Date('2026-12-31T08:00:00Z'), tz: 'Europe/Moscow' });

describe('#5760 — отбор сообщений по словам', () => {
  it('сообщение из задачи проходит и правила, и слова', () => {
    const t = 'вот здесь нажал на чат внизу и получил этот экран. а дальше как оттуда выйти на чаты. нет кнопок ни каких. надо исправить';
    expect(detectAgreements(t, ctx(true))).toHaveLength(1);
    expect(wordPhrases(t, R)).toEqual(['надо исправить']);
  });
  it('любая форма, поломка без команды, опечатки, английский', () => {
    for (const t of ['исправьте шапку', 'поправил бы ты цены', 'не открывается календарь', 'пропала кнопка', 'опять не расшифровывает голос',
      'календарь не всегда открывается', 'нада зделать к завтра', 'Please fix the login page', "export doesn't work", 'Нужен отчёт по рекламе']) expect(wordHit(t, R)).toBeTruthy();
  });
  it('обычная переписка на разбор не уходит', () => {
    for (const t of ['Через меню', 'Полтора суток без света', 'привет, как дела', 'ок', 'thanks, great']) expect(wordHit(t, R)).toBeNull();
  });
  it('просьба в конце длинного текста — берётся она', () => {
    const t = `${'Мы вчера долго говорили про отпуск и погоду. '.repeat(20)}Глеб, скинь доступы к Метрике`;
    expect(wordPhrases(t, R)).toEqual(['Глеб, скинь доступы к Метрике']);
  });
  it('исполнитель и срок — правилами: собеседник в личном, названный в группе, автор при обещании', () => {
    expect(agreementFrom('не открывается календарь', 'не открывается календарь', ctx(true)).assigneeId).toBe('1');
    expect(agreementFrom('не открывается календарь', 'не открывается календарь', ctx(false)).assigneeId).toBeNull();
    expect(agreementFrom('надо глянуть до завтра', 'Глеб, привет. надо глянуть до завтра', ctx(false))).toMatchObject({ assigneeId: '3', self: false });
    expect(agreementFrom('надо глянуть до завтра', 'Глеб, привет. надо глянуть до завтра', ctx(false)).due).toBeTruthy();
    expect(agreementFrom('завтра пришлю макет', 'завтра пришлю макет', ctx(true)).self).toBe(true);
  });
  it('список из консоли: новое слово работает, пустой не принимается', () => {
    const def = SETTINGS.find((s) => s.key === 'catcher.words')!;
    const v = String(settingValue(def, `${DEFAULT_WORDS}\r\nНаше: задеплоить, прод лёг`));
    expect(wordHit('задеплой ветку', parseWords(v))).toBe('задеплоить');
    expect(wordHit('у нас прод лег', parseWords(v))).toBe('прод лег');
    expect(wordHit('задеплой ветку', R)).toBeNull();
    expect(() => settingValue(def, ' \n ')).toThrow();
  });
});
