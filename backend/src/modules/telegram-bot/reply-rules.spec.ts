import { looksLikeSticker, stripCommand } from '../stickers/sticker-rules';
import { askWhat, heardFrom } from './bot-texts';
import { windowTitle } from './bot-work-rules';
import { stickerFrom, quickNext, quickView } from './quick-rules';
import { asksBot, clockReply, linksOf, onlyWhen, plain, yesNo } from './reply-rules';

const NOW = new Date('2026-12-29T14:21:00Z');
const TZ = 'Europe/Moscow';

describe('время в ответе (#5719)', () => {
  it.each([['14:30', '14:30'], ['в 14:30', '14:30'], ['14.30', '14:30'], ['1430', '14:30'], ['14 30', '14:30'], ['Четырнадцать тридцать.', '14:30'], ['в девять утра', '09:00'],
    ['давай на 14:30', '14:30'], ['в 3 дня', '15:00'], ['3', '15:00'], ['9', '09:00'], ['в семь вечера', '19:00'], ['в 7:15 вечера', '19:15'], ['поставь на 10', '10:00']])('«%s» → %s', (t, v) => expect(clockReply(t)).toBe(v));
  it.each(['25:00', '14:75', 'завтра', 'позвонить в 14:30', '100', 'купить 2 билета', ''])('не время: «%s»', (t) => expect(clockReply(t)).toBeNull());
  it('когда спросили про день, «10.12» — дата', () => expect(clockReply('10.12', false)).toBeNull());
  it('один срок — ответ, срок с делом — новое сообщение', () => {
    for (const t of ['14:30', 'завтра в 15', 'в пятницу', 'завтра']) expect(onlyWhen(t)).toBe(true);
    for (const t of ['завтра позвонить Ивану', 'договор', 'позвонить в 15:00']) expect(onlyWhen(t)).toBe(false);
  });
  it('да и нет', () => {
    expect(yesNo('Да')).toBe('yes'); expect(yesNo('Создай.')).toBe('yes'); expect(yesNo('отмена')).toBe('no'); expect(yesNo('да, и ещё позвони')).toBeNull();
  });
});

describe('просят найти (#5723 п. 5)', () => {
  it.each(['Найди последнее сообщение о последнем лиде.', 'найди последнее сообщение о новом лиде', 'Так, найди договор с Ромашкой', 'можешь найти переписку с Глебом', 'покажи мои просроченные задачи',
    'Сколько у меня задач?', 'Скажи, кто ведёт проект сайт?', 'Где лежит договор?'])('да: %s', (t) => expect(asksBot(t)).toBe(true));
  it.each(['Покажи клиенту макет', 'Проверить договор', 'ты сделал макет?', 'Когда приеду, позвонить Глебу', 'кто-нибудь позвоните клиенту?', 'договор найти не смог', 'Что-то забыл?'])('нет: %s', (t) => expect(asksBot(t)).toBe(false));
});

describe('«Так, напомни на завтра…» (#5719)', () => {
  it('слова-разгон не мешают узнать стикер и не попадают в текст', () => {
    const t = 'Так, напомни на завтра позвонить Ивану.';
    expect(looksLikeSticker(t)).toBe(true);
    const d = stickerFrom(t, NOW, TZ, true);
    expect(d).toMatchObject({ text: 'Позвонить Ивану', date: '2026-12-30', time: null });
    expect(quickNext(d)).toBe('time');
    expect(looksLikeSticker('Так, поставь задачу не забыть отчёт')).toBe(false);
    expect(stripCommand('Вот это идея')).toBe('Вот это идея');
  });
  it('готовые часы и «Своё время» — в одном окне; «Изменить» — текст, день, время', () => {
    const d = stickerFrom('напомни завтра позвонить Ивану', NOW, TZ, true);
    const c = { id: '7', base: 'https://x', today: '2026-12-29', now: '17:21' };
    const names = (s: Parameters<typeof quickView>[0], x = d) => quickView(s, x, c).markup.inline_keyboard.flat().map((b) => b.text);
    expect(names('time')).toEqual(['09:00', '12:00', '15:00', '18:00', 'Своё время', 'Без времени', 'Отмена']);
    expect(quickView('own', d, c).text).toContain('Напишите время, например 14:30');
    expect(names('edit', { ...d, time: '09:00' })).toEqual(['Текст', 'День', 'Время', '← Назад']);
  });
});

describe('окно (#5723, #5724)', () => {
  it('кнопки знают номер окна; текст читается и из самого окна', () => {
    const w = askWhat({ heard: 'Найди последнее', id: '42' });
    expect(w.markup.inline_keyboard.flat().map((b) => ('callback_data' in b ? b.callback_data : ''))).toEqual(['b:tq:42', 'b:qs:42', 'b:qe:42', 'b:qm:42']);
    expect(heardFrom(w.text)).toBe('Найди последнее');
    expect(heardFrom(askWhat({ heard: 'а'.repeat(1200) }).text)).toBeNull();
    expect(heardFrom('Что сделать из этого сообщения?')).toBeNull();
  });
  it('о чём было закрытое окно', () => {
    expect(windowTitle({ kind: 'ask', heard: 'текст' })).toBe('«текст»');
    expect(windowTitle({ kind: 'ask', msg: {} })).toBe('Голосовое');
    expect(windowTitle({ kind: 'sticker', text: 'Позвонить' })).toBe('Стикер: «Позвонить»');
    expect(windowTitle({ title: 'Договор' })).toBe('Задача: «Договор»');
  });
  it('ссылка из ответа — кнопкой, а не пустой строкой', () => {
    const t = 'Нашёл: лид от Анны.\n\n[Открыть сообщение](https://app.qevo.one/chat/3#m1)';
    expect(linksOf(t)).toEqual([{ title: 'Открыть сообщение', url: 'https://app.qevo.one/chat/3#m1' }]);
    expect(plain(t)).toBe('Нашёл: лид от Анны.');
    expect(plain('- пункт\n- [Договор](/task/5) готов')).toBe('- пункт\n- Договор готов');
  });
  it('разметка бота — обычным текстом', () => expect(plain('## Итог\n**Лид** [Иван](/x) `a`')).toBe('Итог\nЛид Иван a'));
});
