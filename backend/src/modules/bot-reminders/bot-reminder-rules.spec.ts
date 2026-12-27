import { botReminderText, reminderPath, sameReminder } from './bot-reminder-rules';

const daily = { kind: 'daily' as const, time: '09:00' };
const at = (s: string) => new Date(s);

describe('#5661: напоминание бота', () => {
  it('видно, что это бот, когда создано и как повторяется', () => {
    expect(botReminderText({ text: 'Проверить  склад', repeat: daily, createdAt: at('2026-12-24T14:51:00Z') }, 'Europe/Moscow'))
      .toEqual({ title: '⏰ Проверить склад', body: 'Напоминание QEVO-бота. Создано 24 декабря, приходит каждый день в 9:00' });
    expect(botReminderText({ text: 'А', repeat: null, createdAt: at('2026-12-24T14:51:00Z') }, null).body).toMatch(/приходит один раз$/);
    expect(reminderPath('12')).toBe('/chat/qevobot/thread/reminder-12');
  });
  it('повтор узнаём без учёта регистра и знаков; первый срок у повторяющегося не важен', () => {
    const a = { text: 'Проверить дату поставки.', repeat: daily, dueAt: at('2026-12-25T06:00:00Z') };
    expect(sameReminder(a, { text: 'проверить дату  поставки', repeat: { ...daily, from: '2026-12-26' }, dueAt: at('2026-12-26T06:00:00Z') })).toBe(true);
    expect(sameReminder(a, { ...a, repeat: { ...daily, time: '10:00' } })).toBe(false);
    expect(sameReminder(a, { ...a, repeat: null })).toBe(false);
    expect(sameReminder(a, { ...a, text: 'Другое' })).toBe(false);
  });
  it('разовые одинаковы только в одну минуту', () => {
    const a = { text: 'А', repeat: null, dueAt: at('2026-12-25T06:00:10Z') };
    expect(sameReminder(a, { ...a, dueAt: at('2026-12-25T06:00:50Z') })).toBe(true);
    expect(sameReminder(a, { ...a, dueAt: at('2026-12-25T06:01:00Z') })).toBe(false);
  });
});
