import { leadDeadline, leadDescription, leadTitle, normEmail, normPhone, spamReason } from './lead-rules';

const msk = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' }).format(d);

describe('#5268: доска лидов — правила', () => {
  it('срок: +15 минут в рабочее время, вечером и в выходной — 09:15 рабочего дня', () => {
    expect(msk(leadDeadline(new Date('2026-12-15T08:00:00Z')))).toBe('2026-12-15 11:15'); // вт 11:00 МСК
    expect(msk(leadDeadline(new Date('2026-12-15T16:00:00Z')))).toBe('2026-12-16 09:15'); // вт 19:00
    expect(msk(leadDeadline(new Date('2026-12-15T04:00:00Z')))).toBe('2026-12-15 09:15'); // вт 07:00
    expect(msk(leadDeadline(new Date('2026-12-19T09:00:00Z')))).toBe('2026-12-21 09:15'); // сб → пн
  });
  it('один человек — одна карточка: почта и телефон в одной форме', () => {
    expect(normEmail(' Ivan@Mail.RU ')).toBe('ivan@mail.ru');
    expect(normEmail('не почта')).toBeNull();
    expect(normPhone('8 (999) 123-45-67')).toBe('79991234567');
    expect(normPhone('+7 999 123 45 67')).toBe('79991234567');
    expect(normPhone('9991234567')).toBe('79991234567');
    expect(normPhone('123')).toBeNull();
  });
  it('название и поля карточки по шаблону ТЗ', () => {
    expect(leadTitle({ name: 'Иван', company: 'Ромашка', email: 'i@r.ru' })).toBe('Иван — Ромашка');
    expect(leadTitle({ email: 'i@r.ru' })).toBe('i@r.ru');
    // #5444 п. 8a: без имени — «контакт — форма»
    expect(leadTitle({ telegram: '@ivan', phone: '79990000000', form: 'Квиз «План переезда»' })).toBe('@ivan — Квиз «План переезда»');
    expect(leadTitle({ phone: '79990000000', form: 'Демо' })).toBe('79990000000 — Демо');
    expect(leadTitle({ name: 'Иван', email: 'i@r.ru', form: 'Демо' })).toBe('Иван');
    expect(leadTitle({})).toBe('Новый лид');
    const d = leadDescription({ email: 'i@r.ru', source: 'Регистрация в приложении', utm: { utm_source: 'yandex', yclid: 'TEST' }, partner: 'P1', spaceTenantId: '150', consent: { given: true, at: new Date('2026-12-15T08:00:00Z') }, at: new Date('2026-12-15T08:00:00Z') });
    expect(d).toContain('Метки: utm_source=yandex; yclid=TEST; партнёр=P1');
    expect(d).toContain('Пространство: #150');
    expect(d).toContain('Согласие на обработку данных: да, 15.12.2026');
    expect(d).toContain('Дата и время заявки: 15.12.2026, 11:00 (МСК)');
  });
  it('спам: ловушка, нет контакта, ссылки', () => {
    expect(spamReason({ website: 'x', email: 'a@b.ru' })).toBe('trap');
    expect(spamReason({ name: 'Иван' })).toBe('no_contact');
    expect(spamReason({ email: 'a@b.ru', message: 'http://a http://b http://c' })).toBe('links');
    expect(spamReason({ phone: '+79991234567', message: 'Хотим демо' })).toBeNull();
  });
});

describe('#5307: тестовые регистрации', () => {
  it('слово «тест»/«test» отдельно — тест; фамилия «Тестова» — нет', () => {
    const { looksTest } = jest.requireActual('./lead-rules');
    expect(looksTest('test5039-mxoy5vw8')).toBe(true);
    expect(looksTest('Тест Проверка')).toBe(true);
    expect(looksTest('ТЕСТ #5039 регистрация')).toBe(true);
    expect(looksTest('Анна Тестова', 'Ромашка')).toBe(false);
    expect(looksTest('ivan.petrov', 'ООО Вектор')).toBe(false);
  });
});
