import { checkCase } from './eval-rules';

describe('#5309, п. 7: проверка случая набора', () => {
  it('contains / notContains / число пунктов', () => {
    const r = { raw: 'x', tasks: [{ title: 'Переименовать меню' }, { title: 'Статус по «Уже сделано»' }] };
    expect(checkCase(r, { contains: ['переименовать'], notContains: ['10 проверок'], minItems: 2, maxItems: 3 })).toEqual({ pass: true, reasons: [] });
    expect(checkCase(r, { contains: ['магазин'], maxItems: 1 }).reasons).toEqual(['нет «магазин»', 'пунктов 2, нужно не больше 1']);
  });
});

describe('#5523 п. 6: число поручений у «Задач из выделенных сообщений»', () => {
  const three = { json: { tasks: [{ title: 'а' }, { title: 'б' }, { title: 'в' }] } };
  it('список внутри объекта считается', () => {
    expect(checkCase(three, { minItems: 3, maxItems: 3 }).pass).toBe(true);
    expect(checkCase(three, { maxItems: 0 }).pass).toBe(false);
    expect(checkCase({ json: { tasks: [] } }, { maxItems: 0 }).pass).toBe(true);
    expect(checkCase({ json: { tasks: [] } }, { minItems: 1 }).pass).toBe(false);
  });
});
