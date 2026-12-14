import { DeadlineNoticesRepository } from './deadline-notices.repository';
import { DeadlineNoticesScheduler } from './deadline-notices.scheduler';

describe('#1376: «почти просрочена» снова пишется', () => {
  it('срок в выборке называется deadline_at — без имени планировщик молчал с 12.10', async () => {
    let sql = '';
    const repo = new DeadlineNoticesRepository({ many: async (q: string) => { sql = q; return []; } } as never);
    await repo.due(new Date(), 86_400_000);
    expect(sql).toMatch(/\) AS deadline_at,/);
  });

  const run = async (deadlineAt: string, now: Date) => {
    const comments: string[] = [];
    const repo = {
      due: async () => [{ tenant_id: '1', task_id: '5', project_id: '2', title: 'Т', deadline_at: deadlineAt, closed: false, assignee_id: '7', assignee_name: 'Пётр', timezone: 'Europe/Moscow', org_timezone: null, said: [] }],
      remember: async () => true,
      addSystemComment: async (_t: string, _id: string, body: string) => { comments.push(body); return { id: '1' }; },
    };
    const s = new DeadlineNoticesScheduler(repo as never, { log: async () => undefined } as never, { emitScoped: () => undefined } as never, { task: async () => undefined } as never);
    await s.tick(now);
    return comments;
  };
  it('срок через 5 часов — «почти просрочена» в обсуждение', async () => {
    const out = await run('2026-12-15T09:00:00Z', new Date('2026-12-15T04:00:00Z'));
    expect(out[0]).toContain('почти просрочена');
  });
  it('просрочка двухмесячной давности — отмечаем молча, без строки', async () => {
    expect(await run('2026-10-01T09:00:00Z', new Date('2026-12-15T04:00:00Z'))).toEqual([]);
  });
});
