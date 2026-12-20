import { mergeDuplicateDrafts } from './draft-dedupe';

describe('#5316 склейка дублей договорённостей созвона', () => {
  it('три одинаковых поручения с разными исполнителями — одна карточка', () => {
    const r = mergeDuplicateDrafts([
      { title: 'Проверить переход к событию календаря', assigneeId: null, deadlineAt: null },
      { title: 'Проверить переход к событию календаря', assigneeId: '2', deadlineAt: '2026-12-20T10:00:00Z' },
      { title: 'проверить переход к событию календаря.', assigneeId: '96', deadlineAt: '2026-12-19T10:00:00Z' },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].assigneeId).toBe('2');
    expect(r[0].deadlineAt).toBe('2026-12-19T10:00:00Z');
  });
  it('разные поручения не трогает', () => {
    expect(mergeDuplicateDrafts([
      { title: 'Отправить счёт', assigneeId: '1', deadlineAt: null },
      { title: 'Отправить договор', assigneeId: '1', deadlineAt: null },
    ])).toHaveLength(2);
  });
});
