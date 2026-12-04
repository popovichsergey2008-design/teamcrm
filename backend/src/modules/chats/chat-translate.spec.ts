import { langOf, needsTranslation, parseTranslations } from './chat-translate';

describe('#5166: язык сообщения по письму', () => {
  it.each([
    ['Сергей, привет! Посмотри таблицу за неделю', 'ru'],
    ['Привіт, подивись будь ласка таблицю', 'uk'],
    ['Hi team, please check the weekly report', 'en'],
    ['ok 👍', null],
    ['+1', null],
    ['https://docs.google.com/document/d/abc', null],
    ['фикс в PR #5121, смотри main', 'ru'],
  ])('%s → %s', (t, lang) => expect(langOf(t)).toBe(lang));
  it('переводим только чужой язык', () => {
    expect(needsTranslation('Hi team, please check the report', 'ru')).toBe(true);
    expect(needsTranslation('Привет, посмотри отчёт', 'ru')).toBe(false);
    expect(needsTranslation('Привет, посмотри отчёт', 'en')).toBe(true);
    expect(needsTranslation('ok', 'en')).toBe(false);
  });
  it('ответ модели: только свои id и непустой текст, обёртка ```json не мешает', () => {
    const m = parseTranslations('```json\n{"items":[{"id":"1","text":"Hello"},{"id":"9","text":"x"},{"id":"2","text":""}]}\n```', ['1', '2']);
    expect([...m.entries()]).toEqual([['1', 'Hello']]);
    expect(parseTranslations('not json', ['1']).size).toBe(0);
  });
});
