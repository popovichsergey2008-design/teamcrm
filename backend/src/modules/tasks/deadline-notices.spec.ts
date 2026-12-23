import { DeadlineNoticesRepository } from './deadline-notices.repository';
import { DeadlineNoticesScheduler } from './deadline-notices.scheduler';

describe('#1376: «почти просрочена» снова пишется', () => {
  it('срок в выборке называется deadline_at — без имени планировщик молчал с 12.10', async () => {
    let sql = '';
    const repo = new DeadlineNoticesRepository({ many: async (q: string) => { sql = q; return []; } } as never);
    await repo.due(new Date(), 86_400_000);
    expect(sql).toMatch(/\) AS deadline_at,/);
  });

  const run = async (deadlineAt: string, now: Date, createdAt: string | null = null) => {
    const comments: string[] = [];
    const repo = {
      due: async () => [{ tenant_id: '1', task_id: '5', project_id: '2', title: 'Т', deadline_at: deadlineAt, created_at: createdAt, closed: false, assignee_id: '7', assignee_name: 'Пётр', timezone: 'Europe/Moscow', org_timezone: null, said: [] }],
      remember: async () => true,
      addSystemComment: async (_t: string, _id: string, body: string) => { comments.push(body); return { id: '1' }; },
    };
    const s = new DeadlineNoticesScheduler(repo as never, { log: async () => undefined } as never, { emitScoped: () => undefined } as never, { task: async () => undefined } as never);
    await s.tick(now);
    return comments;
  };
  it('срок через 5 часов — «почти просрочена» в обсуждение', async () => {
    const out = await run('2026-12-15T09:00:00Z', new Date('2026-12-15T06:00:00Z'));
    expect(out[0]).toContain('почти просрочена');
  });
  it('просрочка двухмесячной давности — отмечаем молча, без строки', async () => {
    expect(await run('2026-10-01T09:00:00Z', new Date('2026-12-15T06:00:00Z'))).toEqual([]);
  });
  it('задачу поставили со сроком через 11 часов — «почти просрочена» сразу не пишем', async () => {
    expect(await run('2026-12-15T11:00:00Z', new Date('2026-12-15T06:10:00Z'), '2026-12-15T06:03:00Z')).toEqual([]);
  });
  it('поставили за три дня — за сутки до срока предупреждаем', async () => {
    const out = await run('2026-12-15T11:00:00Z', new Date('2026-12-15T06:10:00Z'), '2026-12-12T09:00:00Z');
    expect(out[0]).toContain('почти просрочена');
  });
  it('#5517: ночью у исполнителя молчим, утром говорим', async () => {
    expect(await run('2026-12-15T21:00:00Z', new Date('2026-12-14T23:10:00Z'), '2026-12-10T09:00:00Z')).toEqual([]);
    expect(await run('2026-12-15T21:00:00Z', new Date('2026-12-15T05:05:00Z'), '2026-12-10T09:00:00Z')).toHaveLength(1);
  });
});
