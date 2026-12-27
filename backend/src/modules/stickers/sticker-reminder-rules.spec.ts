import { answeredText, cleanLeads, reminderText, stickerPath } from './sticker-reminder-rules';

describe('#5537: напоминания о стикерах', () => {
  it('в срок — текст стикера в заголовке', () => {
    expect(reminderText('time', [{ text: 'Позвонить  Ивану' }], '15:00')).toEqual({ title: '📌 Позвонить Ивану', body: 'Стикер на 15:00' });
  });
  it('несколько на день — одним списком, утром и в полдень', () => {
    const two = [{ text: 'КП Улыбке' }, { text: 'Счёт' }];
    expect(reminderText('morning', two)).toEqual({ title: '📌 Сегодня на стикерах: 2', body: '• КП Улыбке\n• Счёт' });
    expect(reminderText('noon', two).title).toBe('📌 Ещё не закрыто на стикерах: 2');
    expect(reminderText('noon', Array.from({ length: 11 }, (_, i) => ({ text: `n${i}` }))).body).toMatch(/и ещё 3$/);
  });
  it('один на день — сам стикер, нажатие ведёт к нему', () => {
    expect(reminderText('noon', [{ text: 'Счёт' }]).title).toBe('📌 Счёт');
    expect(stickerPath(['7'])).toBe('/stickers/7');
    expect(stickerPath(['7', '9'])).toBe('/stickers/7,9');
  });
  it('#5661: заранее — видно, сколько осталось', () => {
    expect(reminderText('time', [{ text: 'Позвонить клиенту' }], '10:00', 15)).toEqual({ title: 'Через 15 минут: Позвонить клиенту, 10:00', body: 'Стикер на 10:00' });
    expect(reminderText('time', [{ text: 'А' }], '10:00', 21).title).toBe('Через 21 минуту: А, 10:00');
    expect(reminderText('time', [{ text: 'А' }], '10:00', 0).title).toBe('📌 А');
  });
  it('#5661: за сколько напомнить — только известные значения', () => {
    expect(cleanLeads([0, 5, 5, 7, 30])).toEqual([30, 5, 0]);
    expect(cleanLeads([])).toEqual([]);
  });
  it('ответ — в том же сообщении', () => expect(answeredText('📌 Счёт', 'done')).toBe('📌 Счёт\n\n✅ Готово'));
});
