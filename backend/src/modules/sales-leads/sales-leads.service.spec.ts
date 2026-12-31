import { SalesLeadsService } from './sales-leads.service';

/** #5778: повторная заявка дописывается в живую карточку, а вместо удалённой появляется новая. */
describe('повторная заявка', () => {
  const lead = { email: 'client@firma.ru', name: 'Анна', source: 'Форма сайта', at: new Date('2026-12-31T10:00:00Z') };
  const make = (dup: { id: string; task_id: string | null; gone: boolean } | null) => {
    const queries: { sql: string; args: unknown[] }[] = [];
    const db = {
      one: jest.fn(async (sql: string) => (sql.includes('AS gone') ? dup : { id: '9' })),
      query: jest.fn(async (sql: string, args: unknown[]) => { queries.push({ sql, args }); }),
    };
    const tasks = { create: jest.fn(async () => ({ id: 777 })) };
    const alerts = { push: jest.fn(async () => undefined) };
    const s = new SalesLeadsService(db as never, tasks as never, alerts as never);
    jest.spyOn(s, 'ensureBoard').mockResolvedValue({ projectId: '171', cols: new Map([['Новый лид', '667']]) });
    return { s, tasks, queries };
  };

  it('карточка на месте — новой нет, заявка в комментарии', async () => {
    const { s, tasks, queries } = make({ id: '82', task_id: '500', gone: false });
    expect(await s.upsert(lead as never)).toEqual({ id: '82', taskId: '500', duplicate: true });
    expect(tasks.create).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes('task_comments'))).toBe(true);
  });

  it('карточку удалили — появляется новая, и лид ведёт на неё', async () => {
    const { s, tasks, queries } = make({ id: '82', task_id: '500', gone: true });
    expect(await s.upsert(lead as never)).toEqual({ id: '82', taskId: '777', duplicate: false });
    expect(tasks.create).toHaveBeenCalledTimes(1);
    expect(queries.find((q) => q.sql.includes('SET task_id'))?.args).toEqual(['82', '777']);
    expect(queries.some((q) => q.sql.includes('task_comments'))).toBe(false);
  });
});
