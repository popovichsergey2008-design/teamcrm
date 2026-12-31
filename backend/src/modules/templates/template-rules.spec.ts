import { commonOf, nearTitles, parseTemplate, plainTitle, shared, SourceTask, tagGroups, textGroups } from './template-rules';

const task = (id: number, over: Partial<SourceTask> = {}): SourceTask => ({
  id: String(id), title: `${id} ТЗ site.com`, norm: 'тз site com', description: null, priority: 'normal',
  assignee_id: '7', created_by: '1', project_id: '5', project_name: 'Сайт', estimate_hours: null,
  requires_approval: true, deadline_days: null, label_ids: ['3'], watcher_ids: [], checklist: [], ...over,
});
const ten = (over: (i: number) => Partial<SourceTask> = () => ({})) => Array.from({ length: 10 }, (_, i) => task(i + 1, over(i)));

describe('шаблон из однотипных задач (#1377)', () => {
  it('поле попадает в шаблон, только если совпало у большинства', () => {
    expect(shared(['a', 'a', 'a', 'b'])).toBe('a');
    expect(shared(['a', 'b', 'c', 'a'])).toBeNull();
    expect(shared(['a', null, null, null])).toBeNull();
  });

  it('берёт общего исполнителя, проект, теги, наблюдателей и обычный срок', () => {
    const c = commonOf(ten((i) => ({
      watcher_ids: i < 8 ? ['9', String(100 + i)] : [], deadline_days: i < 7 ? 3 : null,
      checklist: i < 6 ? ['Проверить', `Пункт ${i}`] : [], created_by: i < 2 ? '2' : '1',
    })));
    expect(c).toMatchObject({ projectId: '5', assigneeId: '7', labelIds: ['3'], watcherIds: ['9'], deadlineDays: 3, checklist: ['Проверить'], authorId: '1' });
  });

  it('исполнитель не становится сам себе наблюдателем', () => {
    expect(commonOf(ten(() => ({ watcher_ids: ['7', '9'] }))).watcherIds).toEqual(['9']);
  });

  it('девяти задач мало, десяти — достаточно; задача входит в одну группу', () => {
    const near = (n: number) => { const ids = Array.from({ length: n }, (_, i) => String(i)); return ids.map((id) => ({ id, ids })); };
    expect(textGroups(near(9))).toHaveLength(0);
    expect(textGroups(near(10))).toHaveLength(1);
  });

  it('похожие названия: номера не мешают, чужие слова — мешают', () => {
    const near = nearTitles([...ten(), task(50, { norm: 'сверстать главную страницу' })]);
    expect(near).toHaveLength(10);
    expect(near[0].ids).not.toContain('50');
  });

  it('три тысячи разных названий сравниваются быстро', () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ id: String(i), norm: `исправить кнопку на странице ${'абвгдежзик'[i % 10]}раздел ${'лмнопрстуф'[Math.floor(i / 10) % 10]}форма` }));
    const at = Date.now();
    nearTitles(many);
    expect(Date.now() - at).toBeLessThan(5000);
  });

  it('проект + тег: нужен постоянный исполнитель', () => {
    expect(tagGroups(ten())).toHaveLength(1);
    expect(tagGroups(ten((i) => ({ assignee_id: String(i) })))).toHaveLength(0);
  });

  it('название без номеров', () => {
    expect(plainTitle('11 тз thecoldcloud.com')).toBe('тз thecoldcloud.com');
    expect(plainTitle('100шт текста на страницы ч.9')).toBe('100шт текста на страницы');
  });

  it('ответ модели: мусор — null, «не один вид работы» — same=false', () => {
    expect(parseTemplate('не знаю')).toBeNull();
    expect(parseTemplate('```json\n{"same":false}\n```')).toMatchObject({ same: false });
    expect(parseTemplate('{"same":true,"name":"ТЗ на страницу","title":"ТЗ …","description":""}')).toMatchObject({ name: 'ТЗ на страницу' });
  });
});
