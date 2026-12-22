import { asksToStop, ChainFacts, chainText, looksLikeOrder, nextMessage, secondVariant } from './tg-chain-rules';

const T0 = new Date('2026-12-01T10:00:00Z');
const after = (h: number) => new Date(T0.getTime() + h * 3_600_000);
const base: ChainFacts = {
  name: 'Анна Петрова', linkedAt: T0, steps: [], lastSentAt: null, verified: true, loggedIn: true, named: true,
  colleague: false, firstTask: false, owner: true, trialEndsAt: after(14 * 24), paid: false, firstPaidAt: null,
};
const step = (f: Partial<ChainFacts>, h: number) => { const m = nextMessage({ ...base, ...f }, after(h)); return m ? m.step + (m.variant ?? '') : null; };

describe('цепочка Telegram-бота (#5461)', () => {
  it('без имени: Т1 «Здравствуйте!», остальные — без обращения', () => {
    expect(chainText('t1', null, 'Анна Петрова')).toMatch(/^Здравствуйте, Анна! Это Евгения из команды Qevo\./);
    expect(chainText('t1', null, null)).toMatch(/^Здравствуйте! Это Евгения/);
    expect(chainText('t3', null, 'Анна')).toMatch(/^Анна, это Евгения из Qevo\./);
    expect(chainText('t3', null, null)).toMatch(/^Это Евгения из Qevo\./);
  });

  it('Т1 сразу после подключения; давно подключившим цепочку не начинаем', () => {
    expect(step({}, 0.01)).toBe('t1');
    expect(step({}, 2)).toBeNull();
  });

  it('Т2 — по шагу человека; сделал всё — не пишем', () => {
    expect(secondVariant({ ...base, named: false })).toBe('a');
    expect(secondVariant({ ...base, loggedIn: false })).toBe('a');
    expect(secondVariant(base)).toBe('b');
    expect(secondVariant({ ...base, verified: false })).toBeNull();
    expect(secondVariant({ ...base, colleague: true })).toBe('c');
    expect(secondVariant({ ...base, colleague: true, firstTask: true })).toBeNull();
    expect(step({ steps: ['t1'], lastSentAt: T0 }, 23)).toBeNull();
    expect(step({ steps: ['t1'], lastSentAt: T0 }, 24)).toBe('t2b');
  });

  it('Т3 через 3 дня, Т4 через 7; не чаще одного в сутки', () => {
    expect(step({ steps: ['t1', 't2'], lastSentAt: after(24) }, 71)).toBeNull();
    expect(step({ steps: ['t1', 't2'], lastSentAt: after(24) }, 72)).toBe('t3');
    expect(step({ steps: ['t1', 't2'], lastSentAt: after(60) }, 72)).toBeNull();
    expect(step({ steps: ['t1', 't2', 't3'], lastSentAt: after(72) }, 168)).toBe('t4');
    expect(step({ steps: ['t1'], lastSentAt: T0 }, 24 * 40)).toBeNull();
  });

  it('Т5 — за 2 дня до конца пробного, только владельцу и только без оплаты', () => {
    const f = { steps: ['t1', 't2', 't3', 't4'], lastSentAt: after(168) };
    expect(step(f, 12 * 24 - 1)).toBeNull();
    expect(step(f, 12 * 24)).toBe('t5');
    expect(step(f, 13 * 24)).toBeNull();
    expect(step({ ...f, owner: false }, 12 * 24)).toBeNull();
    expect(step({ ...f, paid: true }, 12 * 24)).toBeNull();
    // бота подключили поздно: Т3 уступает место Т5, чтобы не опоздать
    expect(step({ steps: ['t1', 't2'], lastSentAt: after(24), trialEndsAt: after(72 + 60) }, 72)).toBeNull();
  });

  it('Т6 — через 7 дней после оплаты', () => {
    const f = { steps: ['t1', 't2', 't3', 't4'], lastSentAt: after(168), paid: true, firstPaidAt: after(240) };
    expect(step(f, 240 + 167)).toBeNull();
    expect(step(f, 240 + 168)).toBe('t6');
  });

  it('«не пишите» останавливает, обычный ответ — нет', () => {
    for (const s of ['Стоп', '/stop', 'не пишите мне больше', 'Отпишите меня', 'не надо мне писать']) expect(asksToStop(s)).toBe(true);
    for (const s of ['Команда продаж, 12 человек', 'Не пишется комментарий в задаче', 'Стоп-лист товаров не хватает']) expect(asksToStop(s)).toBe(false);
  });

  it('поручение боту — не ответ Евгении', () => {
    for (const s of ['Дима, подготовь отчёт к пятнице', 'Поставь задачу Ане', 'напомните завтра', '/task отчёт']) expect(looksLikeOrder(s)).toBe(true);
    for (const s of ['Для отдела продаж', 'Не хватает отчётов', 'Анна, у нас строительная компания', 'Проверяем пока']) expect(looksLikeOrder(s)).toBe(false);
  });
});
