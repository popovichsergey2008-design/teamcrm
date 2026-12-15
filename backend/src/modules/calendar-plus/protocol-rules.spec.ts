import { protocolReport, reminderKind } from './protocol-rules';

const now = new Date('2026-12-14T09:00:00Z'); // 12:00 МСК, понедельник
describe('#5080 п. 2: протокол совещания', () => {
  it('отчёт по пунктам прошлого протокола', () => {
    const r = protocolReport([
      { title: 'Макет', assignee: 'Глеб', deadline_at: new Date('2026-12-10T15:00:00Z'), done: true, task_id: '1' },
      { title: 'Смета', assignee: 'Алина', deadline_at: new Date('2026-12-12T15:00:00Z'), done: false, task_id: '2' },
      { title: 'КП', assignee: null, deadline_at: new Date('2026-12-20T15:00:00Z'), done: false, task_id: '3' },
      { title: 'без задачи', assignee: null, deadline_at: null, done: false, task_id: null },
    ], now);
    expect(r?.line).toBe('По прошлому протоколу: выполнено 1 из 3, 1 просрочен');
    expect(r?.rows[1]).toBe('! Смета — Алина — просрочено: #2 /tasks?ids=2');
    // #5080 п. 2c-2: у пункта с проектом — ссылка на задачу
    expect(protocolReport([{ title: 'Смета', assignee: null, deadline_at: null, done: false, task_id: '7', project_id: '3' }], new Date(), null, 'https://app.qevo.one')?.rows[0]).toContain('https://app.qevo.one/projects/3/task/7');
  });
  it('напоминание накануне и в день срока, не раньше 9 утра', () => {
    expect(reminderKind(new Date('2026-12-15T15:00:00Z'), now, 'Europe/Moscow')).toBe('day_before');
    expect(reminderKind(new Date('2026-12-14T15:00:00Z'), now, 'Europe/Moscow')).toBe('due_day');
    expect(reminderKind(new Date('2026-12-14T15:00:00Z'), new Date('2026-12-14T04:00:00Z'), 'Europe/Moscow')).toBeNull();
    expect(reminderKind(new Date('2026-12-14T08:00:00Z'), now, 'Europe/Moscow')).toBeNull();
    expect(reminderKind(new Date('2026-12-18T15:00:00Z'), now, 'Europe/Moscow')).toBeNull();
  });
});
