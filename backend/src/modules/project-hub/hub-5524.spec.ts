import { extractUrls } from './hub-rules';
import { digestText } from './hub-learning-rules';
import { saidLines } from './hub-librarian.service';

describe('#5524', () => {
  it('ссылки, вставленные подряд, — каждая отдельно', () => {
    const a = 'https://docs.google.com/document/d/1a/edit?usp=sharing'; const b = 'https://docs.google.com/document/d/2b/edit?usp=sharing';
    expect(extractUrls(`${a}${b}`)).toEqual([a, b]);
  });
  it('адрес внутри ссылки не отрываем', () => {
    expect(extractUrls('https://x.ru/go?u=https://y.ru/a')).toEqual(['https://x.ru/go?u=https://y.ru/a']);
    expect(extractUrls('https://web.archive.org/web/2020/https://y.ru/a')).toEqual(['https://web.archive.org/web/2020/https://y.ru/a']);
  });
  it('один файл — одна строка', () => {
    const f = { title: '23 тз qevo.one.docx', project: 'QEVO', rules: ['Правило'] };
    const t = digestText([f, { ...f, rules: ['Правило', 'Другое'] }], [], 0, 0, 'https://x');
    expect(t.split('23 тз qevo.one.docx')).toHaveLength(2);
    expect(t).toContain('Изучено: 1 файл');
    expect(t).toContain('2 правила');
  });
  it('короткий день чата — сами сообщения', () => {
    expect(saidLines([{ id: '1', author_id: '118', author: 'Константин', body: 'Ошибка при входе', at: new Date() }])).toEqual(['Константин: Ошибка при входе']);
  });
});
