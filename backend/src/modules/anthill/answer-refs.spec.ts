import { dropRefs, joinDelta, linkRefs } from './answer-refs';

const S = [{ id: 1, url: '/a' }, { id: 2, url: null }, { id: 3, url: '/c' }];
describe('#5605: ответ один раз, сноски только с источником', () => {
  it('replace заменяет, а не приклеивает', () => {
    const t = [{ text: 'Канал ' }, { text: 'для новостей [1].' }, { text: 'Канал для новостей.', replace: true }].reduce(joinDelta, '');
    expect(t).toBe('Канал для новостей.');
  });
  it('номер в тексте совпадает со списком под ответом', () => {
    const r = linkRefs('Одно [3]. Другое [1][3]. Третье [2]. Нет [80].', S);
    expect(r.text).toBe('Одно [1]. Другое [2][1]. Третье. Нет.');
    expect(r.cited.map((s) => s.id)).toEqual([3, 1]);
  });
  it('перечень и диапазон', () => expect(linkRefs('Факт [1, 3] и [1–3]', S).text).toBe('Факт [1][2] и [1][2]'));
  it('ссылка разметкой и обычные скобки не страдают', () =>
    expect(dropRefs('[12](https://q.one) и [важно], список[0]')).toBe('[12](https://q.one) и [важно], список'));
});
