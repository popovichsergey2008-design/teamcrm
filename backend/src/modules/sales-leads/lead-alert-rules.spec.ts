import { alertRetrySec, contactWish, leadAlertText, tgAccountText, withTelegram } from './lead-alert-rules';
import { leadDescription } from './lead-rules';

const at = new Date('2026-12-21T14:15:00Z');

describe('сообщение о лиде в Telegram (#5460)', () => {
  it('как просит связаться: WhatsApp / Telegram / позвонить', () => {
    expect(contactWish({ phone: '+79990000000' })).toBe('Просит связаться: позвонить');
    expect(contactWish({ email: 'a@b.ru', phone: '+7999', message: 'напишите мне в ватсап' })).toBe('Просит связаться: WhatsApp');
    expect(contactWish({ email: 'a@b.ru', message: 'лучше в телеграм или WhatsApp' })).toBe('Просит связаться: WhatsApp / Telegram');
    expect(contactWish({ phone: '+7999', telegram: '@anna' })).toBe('Просит связаться: Telegram');
    expect(contactWish({ email: 'a@b.ru', phone: '+7999', message: 'Сколько стоит? Торги, стратегия' })).toBeNull();
  });

  it('пометка — первой строкой, данные те же, что в карточке, ссылка есть', () => {
    const l = { phone: '+79990000000', source: 'Форма сайта', form: 'Переезд из Битрикс24', utm: { utm_source: 'yandex' }, at };
    const text = leadAlertText(l, { url: 'https://app.qevo.one/projects/171/task/1' });
    expect(text.split('\n')[0]).toBe('Просит связаться: позвонить');
    expect(text).toContain('Карточка: https://app.qevo.one/projects/171/task/1');
    const card = leadDescription(l);
    for (const line of ['Телефон: +79990000000', 'Почта: —', 'Метки: utm_source=yandex']) {
      expect(text).toContain(line); expect(card).toContain(line);
    }
    expect(text).toContain('Форма сайта «Переезд из Битрикс24»');
  });

  it('три повтора, дальше — письмо', () => {
    expect([1, 2, 3, 4].map(alertRetrySec)).toEqual([20, 60, 180, null]);
  });
});

describe('аккаунт Telegram подключившего бота (#5513)', () => {
  const a = { username: 'anna_k', name: 'Анна' };
  it('ник открывается ссылкой, без ника — так и написано', () => {
    expect(tgAccountText(a)).toBe('@anna_k — https://t.me/anna_k (Анна)');
    expect(tgAccountText({ username: null, name: 'Анна' })).toBe('ника нет, имя в Telegram: Анна');
  });
  it('прочерк в карточке заменяется, вписанное человеком остаётся, повтор ничего не меняет', () => {
    const d = 'Почта: a@b.ru\nTelegram: —\nИсточник: Регистрация';
    const next = withTelegram(d, a)!;
    expect(next).toBe('Почта: a@b.ru\nTelegram: @anna_k — https://t.me/anna_k (Анна)\nИсточник: Регистрация');
    expect(withTelegram(next, a)).toBeNull();
    expect(withTelegram('Telegram: +7999', a)).toBe('Telegram: +7999; в боте: @anna_k — https://t.me/anna_k (Анна)');
    expect(withTelegram('Telegram: ника нет, имя в Telegram: Анна', a)).toContain('@anna_k');
    expect(withTelegram('Без строки', a)).toBe('Без строки\nTelegram: @anna_k — https://t.me/anna_k (Анна)');
  });
});
