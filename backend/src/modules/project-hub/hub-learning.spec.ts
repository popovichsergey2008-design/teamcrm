import { conflictsFromModel, digestText, learnedFromModel, mergeLearned, numbersOf, splitParts } from './hub-learning-rules';
import { learnedOf } from './project-hub.service';

describe('«Что я выучил» (#5110)', () => {
  const src = 'Раздел 2. Оплата. Аванс 50 %, остаток за 5 дней. Цена статьи 12 000 ₽.';

  it('правило с числом, которого нет в документе, не берём', () => {
    const r = learnedFromModel(JSON.stringify({ summary: 'Условия', rules: [
      { text: 'Аванс составляет 50 %', section: 'Раздел 2' }, { text: 'Цена статьи — 12000 ₽' },
      { text: 'Штраф за опоздание — 3 %' }, { text: 'аванс составляет 50%' }, { text: 'Да' },
    ] }), src)!;
    expect(r.rules).toEqual([{ text: 'Аванс составляет 50 %', section: 'Раздел 2' }, { text: 'Цена статьи — 12000 ₽', section: null }]);
    expect(r.skill).toBeNull();
  });

  it('навык — только с порядком действий; негодный ответ — null', () => {
    const skill = { name: 'Сводка отчётов', when: 'каждый вечер', steps: ['Собрать', 'Проверить', 'Отправить'] };
    expect(learnedFromModel(JSON.stringify({ rules: [], skill }), src)!.skill).toEqual(skill);
    expect(learnedFromModel(JSON.stringify({ rules: [], skill: { ...skill, steps: ['Одно'] } }), src)!.skill).toBeNull();
    expect(learnedFromModel('не получилось', src)).toBeNull();
  });

  it('числа с разделителями разрядов — одно число', () => {
    expect(numbersOf('12 000 ₽ и 3,5 часа')).toEqual(['12000', '3.5']);
    expect(numbersOf('5 дней и 10')).toEqual(['5', '10']);
  });

  it('правила большой книги берутся из всех частей', () => {
    const p = (n: string) => ({ summary: n, rules: Array.from({ length: 30 }, (_, i) => ({ text: `правило ${n} номер ${i}`, section: null })), skill: null });
    const m = mergeLearned([p('а'), p('б')]);
    expect(m.rules).toHaveLength(40);
    expect(m.rules.filter((r) => r.text.includes(' б ')).length).toBe(20);
    expect(splitParts('x'.repeat(500_000))).toHaveLength(4);
  });

  it('противоречие — только между разными файлами и присланными номерами', () => {
    const rules = [{ id: '1', itemId: '7' }, { id: '2', itemId: '7' }, { id: '10', itemId: '8' }];
    const raw = JSON.stringify({ pairs: [{ a: 10, b: 2, topic: 'цена' }, { a: 1, b: 2 }, { a: 1, b: 99 }, { a: 2, b: 10, topic: 'цена статьи' }] });
    expect(conflictsFromModel(raw, rules)).toEqual([{ a: '2', b: '10', topic: 'цена статьи' }]);
  });

  it('ссылка на сводку остаётся целой в любом сообщении', () => {
    const link = 'https://app.qevo.one/projects/1?hub-learned=5';
    const files = Array.from({ length: 12 }, (_, i) => ({ title: `Файл ${i}`, project: 'QEVO', rules: Array(5).fill('п'.repeat(400)) }));
    const t = digestText(files, [{ title: 'скан.pdf', reason: 'скан' }], 2, 1, link);
    expect(t.length).toBeLessThan(3900);
    expect(t.endsWith(link)).toBe(true);
    expect(digestText([], [{ title: 'скан.pdf', reason: 'скан без текста' }], 0, 0, link)).toContain('• «скан.pdf» — скан без текста');
  });

  it('статус файла: текст в памяти, скан, картинка, пометка человека', () => {
    const f = (file_name: string, x: object = {}) => ({ kind: 'file', file_id: '1', file_name, file_type: '', file_size: '100', ...x }) as never;
    const at = new Date();
    expect(learnedOf(f('a.pdf'), { at, has_text: true })).toMatchObject({ status: 'learned' });
    expect(learnedOf(f('a.pdf'), { at, has_text: false })).toMatchObject({ status: 'unreadable', canRecognize: true });
    expect(learnedOf(f('a.png'), undefined)).toMatchObject({ status: 'unreadable', canRecognize: true });
    expect(learnedOf(f('a.png'), { at, has_text: true })).toMatchObject({ status: 'learned' });
    expect(learnedOf(f('a.docx'), undefined)).toMatchObject({ status: 'pending' });
    expect(learnedOf(f('a.docx', { trust: 'off' }), { at, has_text: true })).toMatchObject({ status: 'off' });
  });
});
