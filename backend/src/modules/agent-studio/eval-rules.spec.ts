import { checkCase } from './eval-rules';

describe('#5309, п. 7: проверка случая набора', () => {
  it('contains / notContains / число пунктов', () => {
    const r = { raw: 'x', tasks: [{ title: 'Переименовать меню' }, { title: 'Статус по «Уже сделано»' }] };
    expect(checkCase(r, { contains: ['переименовать'], notContains: ['10 проверок'], minItems: 2, maxItems: 3 })).toEqual({ pass: true, reasons: [] });
    expect(checkCase(r, { contains: ['магазин'], maxItems: 1 }).reasons).toEqual(['нет «магазин»', 'пунктов 2, нужно не больше 1']);
  });
});
