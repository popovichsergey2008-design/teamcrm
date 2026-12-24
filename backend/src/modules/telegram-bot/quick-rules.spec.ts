import { looksLikeSticker } from '../stickers/sticker-rules';
import { askWhat } from './bot-texts';
import { explicitTask, looksLikeReport, staffIntent } from './bot-work-rules';
import { eventFrom, messageFrom, quickNext, quickView, stickerFrom, whenOf } from './quick-rules';

const TZ = 'Europe/Moscow';
// четверг, 24 декабря 2026, 12:00 по Москве
const NOW = new Date('2026-12-24T09:00:00Z');
const PEOPLE = [{ id: '2', name: 'Глеб Иванов' }, { id: '3', name: 'Анна Петрова' }];

describe('#5600: стикер из Telegram', () => {
  it.each([
    'поставь напоминание на завтра на 10 утра позвонить подрядчику',
    'напомни завтра в 10 позвонить подрядчику',
    'Напомни мне завтра в 10:00 позвонить подрядчику.',
    'запиши в стикер завтра в 10 позвонить подрядчику',
    'Создай мне напоминание: позвонить подрядчику завтра в 10 утра',
    'поставь, пожалуйста, напоминание на завтра на десять утра позвонить подрядчику',
    'Пожалуйста, поставь мне напоминание позвонить подрядчику завтра в 10',
    'напоминание на завтра в 10 позвонить подрядчику',
  ])('«%s» → завтра, 10:00', (t) => {
    expect(looksLikeSticker(t)).toBe(true);
    expect(explicitTask(t)).toBe(false);
    const d = stickerFrom(t, NOW, TZ, true);
    expect(d).toMatchObject({ text: 'Позвонить подрядчику', date: '2026-12-25', time: '10:00' });
    expect(quickNext(d)).toBe('sum');
  });

  it('чего не сказали — спросим', () => {
    expect(quickNext(stickerFrom('напомни позвонить подрядчику', NOW, TZ, true))).toBe('when');
    expect(quickNext(stickerFrom('напомни завтра позвонить подрядчику', NOW, TZ, true))).toBe('time');
    for (const t of ['напомни', 'поставь напоминание', 'поставь напоминание на завтра на 10 утра', 'напомни мне завтра']) {
      expect(quickNext(stickerFrom(t, NOW, TZ, true))).toBe('text');
    }
    expect(quickNext(stickerFrom('идея: сделать ролик', NOW, TZ, false))).toBe('sum');
    expect(stickerFrom('напомни сегодня в 9 утра позвонить', NOW, TZ, true).note).toContain('прошло');
  });

  it('утром, вечером, через час', () => {
    expect(whenOf('завтра утром', NOW, TZ)).toMatchObject({ date: '2026-12-25', time: '09:00' });
    expect(whenOf('сегодня вечером', NOW, TZ)).toMatchObject({ date: '2026-12-24', time: '18:00' });
    expect(whenOf('через час', NOW, TZ)).toMatchObject({ date: '2026-12-24', time: '13:00' });
    // пояс человека, а не сервера
    expect(whenOf('завтра в 10', NOW, 'Asia/Vladivostok')).toMatchObject({ date: '2026-12-25', time: '10:00' });
  });

  it('задача остаётся задачей', () => {
    for (const t of ['поставь задачу проверить договор', 'создай на меня задачу позвонить', 'поставь мне позвонить Глебу']) {
      expect(looksLikeSticker(t)).toBe(false);
      expect(explicitTask(t)).toBe(true);
    }
  });
});

describe('#5600: событие и сообщение', () => {
  it('событие: название, начало, длительность, кого позвать', () => {
    expect(eventFrom('Созвон с Глебом завтра в 15 на 30 минут', NOW, TZ, PEOPLE)).toMatchObject({
      text: 'Созвон с Глебом', date: '2026-12-25', time: '15:00', minutes: 30, people: [PEOPLE[0]],
    });
    expect(quickNext(eventFrom('планёрка отдела', NOW, TZ, PEOPLE))).toBe('when');
  });

  it('сообщение: адресат — только тот, к кому обратились', () => {
    expect(messageFrom('Напиши Глебу, что созвон в 15', PEOPLE)).toMatchObject({ text: 'Созвон в 15', people: [PEOPLE[0]] });
    expect(messageFrom('отправь сообщение Анне Петровой: макеты готовы', PEOPLE)).toMatchObject({ text: 'Макеты готовы', people: [PEOPLE[1]] });
    const d = messageFrom('Глеб просил счёт', PEOPLE);
    expect(d).toMatchObject({ text: 'Глеб просил счёт', people: [] });
    expect(quickNext(d)).toBe('who');
  });

  it('итог с «Создать», «Изменить», «Отмена»; данные кнопок влезают в Telegram', () => {
    const c = { id: '999999999999999999', base: 'https://x', today: '2026-12-24', now: '12:00', people: Array.from({ length: 20 }, (_, i) => ({ id: `99999999999999999${i}`, name: 'Коллега' })) };
    const d = stickerFrom('напомни завтра в 10 позвонить', NOW, TZ, true);
    const v = quickView('sum', d, c);
    expect(v.markup.inline_keyboard.flat().map((b) => b.text)).toEqual(['Создать', 'Изменить', 'Отмена']);
    expect(v.text).toContain('Когда: завтра, 25 декабря, 10:00');
    for (const s of ['text', 'who', 'when', 'time', 'pick', 'sum', 'edit', 'done'] as const) {
      for (const b of quickView(s, d, c).markup.inline_keyboard.flat()) if ('callback_data' in b) expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
    }
  });
});

describe('#5600: что создать, непонятно', () => {
  const from = { from: { id: 1 }, chat: { id: 1, type: 'private' } };
  it('четыре кнопки; отчёт — только когда рассказывают о сделанном', () => {
    expect(staffIntent({ ...from, text: 'договор с подрядчиком' }, null)).toEqual({ kind: 'ask' });
    expect(askWhat().markup.inline_keyboard.flat().map((b) => b.text)).toEqual(['Задача', 'Стикер', 'Событие в календаре', 'Сообщение']);
    expect(askWhat({ report: true }).markup.inline_keyboard[0][0].text).toBe('Отчёт за день');
    for (const t of ['Сделал макет главной', 'сегодня созвонился с подрядчиком', 'закончила отчёт', 'проверил тексты']) expect(looksLikeReport(t)).toBe(true);
    for (const t of ['договор с подрядчиком', 'сделать макет', 'проверить тексты', 'ты сделал макет?']) expect(looksLikeReport(t)).toBe(false);
  });
});
