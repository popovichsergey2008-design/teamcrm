import { firstSteps } from './first-steps';
import { fastCommand } from './fast-rules';

const none = { task: null, closedAny: false, colleagues: 0, canInvite: true, telegram: false };
const task = { id: '7', title: 'Позвонить поставщику', projectId: '3', due: '1 января' };

describe('#5738 п. 1: «С чего мне начать?» у новичка', () => {
  it.each(['С чего мне начать?', 'С чего начать', 'С чего начать работу?', 'Что мне делать дальше?'])('%s — карточка дня', (q) => {
    expect((fastCommand(q, 'owner') as { tool?: string })?.tool).toBe('my_day_card');
  });
  it('задача уже есть — называет её и ведёт к ней, первой ставить не зовёт', () => {
    const r = firstSteps({ ...none, task });
    expect(r.text).toContain('«Позвонить поставщику»');
    expect(r.text).not.toMatch(/первую задачу|Тройка|Данных на сегодня|в приложении никого/i);
    expect(r.buttons[0]).toMatchObject({ href: '/projects/3/task/7' });
    expect(r.text.match(/^\d\. /gm)).toHaveLength(3);
  });
  it('задачи нет — зовёт поставить первую; коллеги и Telegram есть — их не предлагает', () => {
    const r = firstSteps({ ...none, colleagues: 2, telegram: true });
    expect(r.text).toContain('Поставьте первую задачу');
    expect(r.text).not.toMatch(/Пригласите|Подключите Telegram/);
  });
});
