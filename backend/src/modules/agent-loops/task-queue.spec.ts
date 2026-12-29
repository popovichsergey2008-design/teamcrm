import { estimateCost } from '../ai/usage-catalog';
import { isBlockerText, mergedText, needsHourCache, prefilter, slimInput } from './agent-loops-rules';
import { AgentLoopsService } from './agent-loops.service';

const TASK = {
  id: '10', title: 'Сайт', description: 'д', status: 'open', column: 'В работе', stage: 'work', project_id: '1', project: 'QEVO', assignee_id: '3', assignee: 'Глеб', creator_id: '2',
  creator: 'Борис', reviewer_id: null, deadline_at: null as Date | null, created_at: new Date(), updated_at: new Date(), closed_at: null, submitted_at: null, approval_state: 'none', priority: 'normal',
};
type Row = { id: string; event: any; created_at: Date };

function make(deadline: Date | null = null, paid = false) {
  let queue: Row[] = [];
  let n = 0;
  const runs: any[] = [];
  const asked: { user: any; opts: any }[] = [];
  const repo: any = new Proxy({
    modes: async () => [{ tenant_id: '1', mode: 'team', single_user_id: null }],
    enqueue: async (_t: string, _k: string, event: any) => { queue.push({ id: String(++n), event: JSON.parse(JSON.stringify(event)), created_at: new Date() }); },
    dueQueue: async () => (queue.length ? [{ tenant_id: '1', task_id: '10' }] : []),
    claimQueue: async () => { const q = queue; queue = []; return q; },
    dropQueue: async () => undefined, paidRecently: async () => paid, lastPaid: async () => null,
    insertRun: async (r: any) => { runs.push(r); return String(runs.length); },
    task: async () => ({ ...TASK, deadline_at: deadline }), taskComments: async () => [], recentDecisions: async () => [], defaultAssignee: async () => null,
    recentMessagesTo: async () => [], owner: async () => ({ id: '2', name: 'Борис' }),
    people: async () => [{ id: '2', name: 'Борис', role: 'owner', timezone: null }, { id: '3', name: 'Глеб', role: 'member', timezone: null }],
    tenant: async () => ({ timezone: 'Europe/Moscow', work: { start: '10:00', end: '19:00', weekendDays: [0, 6] } }),
    closeByReply: async () => undefined,
  } as any, { get: (t, k) => { if (k in t) return t[k as string]; throw new Error(`нет ${String(k)}`); } });
  const ai: any = { generateWithModel: async (_t: string, _s: string, user: string, _f: string, opts: any) => { asked.push({ user: JSON.parse(user), opts }); return { text: '{"action":"none","loop":null,"why_silent":"тихо"}', model: 'kimi-k3.1-pro', degraded: false, usage: { in: 1, out: 1, cached: 7936 } }; } };
  const svc: any = new (AgentLoopsService as any)(repo, ai, { get: async () => ({ text: 'промпт', versionId: '1', version: 2 }) }, {}, {}, {}, {}, {}, { add: () => undefined }, { search: async () => [] });
  const change = (summary: string) => svc.onChanged({ tenantId: '1', taskId: '10', projectId: '1', actorId: '3', fields: ['status'], summary });
  const comment = (text: string) => svc.onComment({ tenantId: '1', taskId: '10', projectId: '1', commentId: '5', authorId: '3', text, clientVisible: false });
  return { svc, runs, asked, change, comment, left: () => queue.length };
}

describe('#5697: события одной задачи — одним обращением', () => {
  it('три изменения подряд — одно обращение, в нём все три', async () => {
    const t = make();
    await t.change('колонка → «В работе»');
    await t.comment('загрузил первую версию макета');
    await t.change('срок → 2027-01-10');
    expect(t.asked).toHaveLength(0);
    await t.svc.flushDue();
    expect(t.asked).toHaveLength(1);
    const text = t.asked[0].user.event.text;
    for (const s of ['колонка → «В работе»', 'загрузил первую версию макета', 'срок → 2027-01-10', 'Глеб']) expect(text).toContain(s);
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]).toMatchObject({ eventType: 'комментарий', cachedTokens: 7936 });
    expect(t.left()).toBe(0);
  });
  it('название поправили пять раз — ни одного обращения, в журнале все пять', async () => {
    const t = make();
    for (let i = 0; i < 5; i++) await t.change(`название → «Сайт ${i}; новая «шапка»»`);
    await t.svc.flushDue();
    expect(t.asked).toHaveLength(0);
    expect(t.runs.map((r) => r.whySilent)).toEqual(Array(5).fill('фильтр: изменилось только название'));
  });
  it('препятствие — сразу и вместе с тем, что уже ждало', async () => {
    const t = make();
    await t.change('колонка → «В работе»');
    await t.comment('@Борис не могу продолжить, нет доступа к серверу');
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0].user.event.text).toContain('колонка → «В работе»');
  });
  it('срок сегодня — сразу; только что разбирали — следующие ждут вместе', async () => {
    const a = make(new Date());
    await a.change('колонка → «В работе»');
    expect(a.asked).toHaveLength(1);
    const b = make(new Date(), true);
    await b.change('колонка → «В работе»');
    expect(b.asked).toHaveLength(0);
    expect(b.left()).toBe(1);
  });
  it('один свежий вопрос — как раньше, ждём час без модели', async () => {
    const t = make();
    await t.comment('@Борис когда будет готов текст?');
    await t.svc.flushDue();
    expect(t.asked).toHaveLength(0);
    expect(t.runs[0].reason).toBe('wait_hour');
  });
});

describe('#5697: правила', () => {
  it('фильтр названия не трогает смену исполнителя', () => {
    expect(prefilter('описание изменено; название → «А»', 'изменение задачи').skip).toBe(true);
    expect(prefilter('исполнитель → другой человек; название → «А»', 'изменение задачи').skip).toBe(false);
  });
  it('препятствие узнаём по словам', () => {
    for (const s of ['Застрял на оплате', 'жду доступ к почте', 'работа стоит', 'не могу войти в кабинет']) expect(isBlockerText(s)).toBe(true);
    for (const s of ['готово, проверяйте', 'могу продолжить завтра', 'доступ выдал']) expect(isBlockerText(s)).toBe(false);
  });
  it('одно событие — без обёртки', () => {
    expect(mergedText([{ type: 'комментарий', text: 'а', author: 'Г', time: '10:00', waiting: false }])).toBe('а');
  });
  it('час у поставщика просим, только когда его копии нет', () => {
    const now = Date.now();
    expect(needsHourCache(null, now)).toBe(true);
    expect(needsHourCache({ at: new Date(now - 56 * 60_000), cached: 7936, hour: null }, now)).toBe(true);
    expect(needsHourCache({ at: new Date(now - 5 * 60_000), cached: 7936, hour: null }, now)).toBe(false);
    expect(needsHourCache({ at: new Date(now - 5 * 60_000), cached: null, hour: 9000 }, now)).toBe(false);
    expect(needsHourCache({ at: new Date(now - 5 * 60_000), cached: null, hour: null }, now)).toBe(true);
  });
  it('цена: повтор в 10 раз дешевле, запись на час вдвое дороже', () => {
    expect(estimateCost('kimi-k3.1-pro', 10_000, 0)).toBeCloseTo(0.02);
    expect(estimateCost('kimi-k3.1-pro', 10_000, 0, { read: 8000 })).toBeCloseTo(0.0056);
    expect(estimateCost('kimi-k3.1-pro', 10_000, 0, { hour: 10_000 })).toBeCloseTo(0.04);
    expect(estimateCost('gpt-6-luna', 1_000_000, 0, { read: 500_000 })).toBeCloseTo(0.1);
  });
  it('из истории остаётся то, что про эту задачу и её людей; свежие комментарии на месте', () => {
    const msg = (to: string, loop: string) => ({ to, text: 'т', reaction: null, loop });
    const out: any = slimInput({
      event: { author: 'Глеб' },
      context: { people: [], defaults: {}, tasks: [{ id: '10', assignee: 'Глеб', creator: 'Борис', comments: Array.from({ length: 10 }, (_, i) => ({ text: `к${i}` })) }] },
      history: { bot_messages: [msg('Ирина', '77-срок'), msg('Ирина', '10-срок'), msg('Глеб', '110-срок')], open_loops: [{ loop_id: '77-срок' }, { loop_id: '10-срок' }] }, now: 2,
    }, true);
    expect(out.history.bot_messages.map((m: any) => m.loop)).toEqual(['10-срок', '110-срок']);
    expect(out.history.open_loops.map((l: any) => l.loop_id)).toEqual(['10-срок']);
    expect(out.context.tasks[0].comments.at(-1).text).toBe('к9');
    expect(Object.keys(out)).toEqual(['event', 'context', 'history', 'now']);
  });
});
