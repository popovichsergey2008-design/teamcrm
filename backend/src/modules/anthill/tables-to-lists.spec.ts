import { tablesToLists } from './anthill.service';
import { fastCommand } from './commands/fast-rules';

describe('ответ бота без таблиц разметкой (#5495, п. 5)', () => {
  it('строки таблицы — пункты списка с людьми и сроками', () => {
    const md = 'Overdue tasks:\n\n| # | Task | Assignee | Due |\n|---|:---|---|---|\n| 3 | Fix mobile menu bug | Alex Rivera | Dec 20 |\n| 5 | **Set up GA4** | Sam Patel | - |\n\nDone.';
    expect(tablesToLists(md)).toBe('Overdue tasks:\n\n- **Fix mobile menu bug** — Assignee: Alex Rivera, Due: Dec 20\n- **Set up GA4** — Assignee: Sam Patel\n\nDone.');
  });
  it('обычный текст с палками не трогаем', () => {
    expect(tablesToLists('a | b\nc | d')).toBe('a | b\nc | d');
  });
  it('вопрос о просрочках по-английски — готовый список', () => {
    for (const q of ['Which tasks are overdue?', 'Show me all overdue tasks', 'What is overdue', 'overdue tasks']) {
      expect(fastCommand(q, 'manager')).toEqual({ kind: 'tool', tool: 'search_tasks', params: { scope: 'all', due: 'overdue' } });
    }
    expect(fastCommand('my overdue tasks', 'manager')).toMatchObject({ params: { scope: 'mine' } });
  });
});
