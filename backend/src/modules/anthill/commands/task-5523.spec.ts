import { fastCommand } from './fast-rules';
import { personMatches } from './nav-rules';
import { englishQuestion, taskStage } from './task-stage';
import { freeWindows } from '../slot-rules';
import { parsePeriod } from './work-report';
import { buildRegistry } from '../../tasks/task-registry';

const when = { now: new Date('2026-12-24T09:00:00Z'), tz: 'Europe/Moscow' };
const tool = (q: string) => fastCommand(q, 'owner', when) as { tool: string; params: Record<string, unknown> } | null;

describe('#5523: задачи по этапу', () => {
  it.each([
    ['Какие задачи Сергея ждут проверки?', { scope: 'all', status: 'review', assignee: 'сергея' }],
    ['Сколько задач у Сергея в работе?', { scope: 'all', status: 'in_progress', assignee: 'сергея' }],
    ['Сколько у Глеба задач на тестировании', { scope: 'all', status: 'review', assignee: 'глеба' }],
    ['Какие мои задачи ждут проверки?', { scope: 'mine', status: 'review' }],
    ['Какие задачи у меня в работе', { scope: 'mine', status: 'in_progress' }],
    ['Какие задачи ждут проверки?', { scope: 'all', status: 'review' }],
  ])('%s', (q, params) => expect(tool(q)).toEqual({ kind: 'tool', tool: 'search_tasks', params }));
  it('отбор уходит в запрос', () => {
    const q = (f: object) => buildRegistry('2', '2', { scope: 'all', dayEnd: '2026-12-24T20:59:59Z', ...f }).where;
    expect(q(taskStage('review').filter)).toContain("IN ('testing', 'review', 'approval')");
    expect(q(taskStage('in_progress').filter)).toContain('lower(btrim(bc.name)) = ANY(');
    expect(q(taskStage('').filter)).not.toContain('bc.name');
  });
});

describe('#5523: Sergey и Сергей', () => {
  it.each([['Sergey', 'Сергей Попович'], ['Sergei', 'Сергей'], ['Vera', 'Вера'], ['Yuri', 'Юрий Про'], ['Konstantin', 'Константин'], ['Dmitry', 'Дмитрий '],
    ['Alina', 'Алина'], ['Gleb', 'Глеб'], ['Alex', 'Алексей'], ['Sergey Popovich', 'Сергей Попович'], ['Борису', 'Boris Chest'], ['Popovich', 'Сергей Попович']])('%s — %s', (q, n) => expect(personMatches(q, n)).toBe(true));
  it.each([['Sergey', 'Глеб'], ['Gleb', 'Алина Глебова'], ['Vera', 'Виктор'], ['Sergey Ivanov', 'Сергей Попович']])('%s — не %s', (q, n) => expect(personMatches(q, n)).toBe(false));
});

describe('#5523: английский вопрос', () => {
  it('узнаём', () => {
    expect(englishQuestion('Which tasks are overdue? Show people and due dates.')).toBe(true);
    expect(englishQuestion('покажи overdue tasks for QEVO')).toBe(false);
    expect(englishQuestion('QEVO')).toBe(false);
  });
});

describe('#5523: «Когда я свободен завтра?»', () => {
  const work = { workStart: '09:00', workEnd: '18:00', weekendDays: [0, 6], holidays: [] };
  const at = (s: string) => new Date(`${s}+03:00`);
  const run = (busy: { start: Date; end: Date }[], from = '2026-12-25T00:00:00', to = '2026-12-25T23:59:59') =>
    freeWindows({ from: at(from), to: at(to), busy, work, tz: 'Europe/Moscow', now: when.now });
  it('вопрос ведёт на завтра', () => {
    expect(tool('Когда я свободен завтра?')).toEqual({ kind: 'tool', tool: 'find_slots', params: { from: '2026-12-25', to: '2026-12-25' } });
    expect(tool('When am I free tomorrow?')).toEqual({ kind: 'tool', tool: 'find_slots', params: { from: '2026-12-25', to: '2026-12-25' } });
  });
  it('без встреч — весь день', () => {
    expect(run([])).toEqual([{ date: '2026-12-25', off: false, whole: true, windows: [{ start: at('2026-12-25T09:00:00'), end: at('2026-12-25T18:00:00') }] }]);
  });
  it('встречи вырезаются, пересечения не мешают', () => {
    const w = run([{ start: at('2026-12-25T10:00:00'), end: at('2026-12-25T11:00:00') }, { start: at('2026-12-25T10:30:00'), end: at('2026-12-25T12:00:00') }, { start: at('2026-12-25T17:00:00'), end: at('2026-12-25T19:00:00') }])[0].windows;
    expect(w).toEqual([{ start: at('2026-12-25T09:00:00'), end: at('2026-12-25T10:00:00') }, { start: at('2026-12-25T12:00:00'), end: at('2026-12-25T17:00:00') }]);
  });
  it('выходной назван выходным', () => expect(run([], '2026-12-26T00:00:00', '2026-12-26T23:00:00')[0].off).toBe(true));
});

describe('#5523: неделя в отчёте — с понедельника', () => {
  const span = (x: string) => { const p = parsePeriod(x, when.now, when.tz); return [p.from, p.to].map((d) => d.toLocaleDateString('sv-SE', { timeZone: when.tz })); };
  it.each([['this week', 'эта неделя'], ['last week', 'прошлая неделя'], ['this month', 'этот месяц'], ['last month', 'прошлый месяц'], ['yesterday', 'вчера'], ['today', 'сегодня'], ['last 10 days', 'за 10 дней']])('%s = %s', (en, ru) => expect(span(en)).toEqual(span(ru)));
  it('24.12.2026: неделя началась 21.12', () => expect(span('this week')[0]).toBe('2026-12-21'));
  it('вопрос ведёт в отчёт', () => {
    expect(tool('What did Sergey do this week?')).toEqual({ kind: 'tool', tool: 'work_report', params: { period: 'this week', assignee: 'sergey' } });
    expect(tool('Что сделал Сергей на этой неделе?')).toEqual({ kind: 'tool', tool: 'work_report', params: { period: 'этой неделе', assignee: 'сергей' } });
    expect(span('этой неделе')[0]).toBe('2026-12-21');
    expect(tool('What did we do this week?')).toBeNull();
  });
});
