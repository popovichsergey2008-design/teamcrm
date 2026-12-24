import { answeredText, reminderText, stickerPath } from './sticker-reminder-rules';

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
  it('ответ — в том же сообщении', () => expect(answeredText('📌 Счёт', 'done')).toBe('📌 Счёт\n\n✅ Готово'));
});
