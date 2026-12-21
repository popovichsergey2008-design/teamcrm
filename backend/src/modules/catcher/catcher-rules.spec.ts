import { addWorkdays, parseDue } from './catcher-dates';
import { detectAgreements, isAck } from './catcher-rules';

const tz = 'Europe/Moscow';
// среда, 9 декабря 2026, 12:00 по Москве
const wed = new Date('2026-12-09T09:00:00Z');
const local = (d: Date | undefined) => d && new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(d);
const due = (text: string, now = wed) => local(parseDue(text, now, tz)?.at);

describe('#5228 Б2: сроки по таблице ТЗ', () => {
  it('сегодня, до конца дня, после обеда', () => {
    expect(due('сделаю сегодня')).toBe('2026-12-09 18:00');
    expect(due('до конца дня')).toBe('2026-12-09 18:00');
    expect(due('подготовлю КП после обеда')).toBe('2026-12-09 15:00');
  });
  it('завтра и завтра утром', () => {
    expect(due('сделаю отчёт завтра')).toBe('2026-12-10 18:00');
    expect(due('завтра утром')).toBe('2026-12-10 10:00');
  });
  it('к пятнице: ближайшая; пятница после 18:00 — следующая', () => {
    expect(due('скинь макет к пятнице')).toBe('2026-12-11 18:00');
    expect(due('до пятницы', new Date('2026-12-11T10:00:00Z'))).toBe('2026-12-11 18:00');
    expect(due('к пятнице', new Date('2026-12-11T16:00:00Z'))).toBe('2026-12-18 18:00');
  });
  it('до конца недели и на следующей неделе (не уверен)', () => {
    expect(due('до конца недели')).toBe('2026-12-11 18:00');
    const next = parseDue('на следующей неделе', wed, tz);
    expect(local(next?.at)).toBe('2026-12-18 18:00');
    expect(next?.uncertain).toBe(true);
  });
  it('через 2 дня, через неделю — через границу месяца', () => {
    expect(due('через 2 дня')).toBe('2026-12-11 18:00');
    expect(due('через неделю')).toBe('2026-12-16 18:00');
    expect(due('через неделю', new Date('2026-12-28T09:00:00Z'))).toBe('2027-01-04 18:00');
  });
  it('к 15-му и до 15 декабря: прошло — следующий месяц', () => {
    expect(due('к 15-му')).toBe('2026-12-15 18:00');
    expect(due('к 5-му')).toBe('2027-01-05 18:00');
    expect(due('до 15 декабря')).toBe('2026-12-15 18:00');
  });
  it('в течение 10 рабочих дней — по производственному календарю, через выходные и праздники', () => {
    expect(due('в течение 10 рабочих дней')).toBe('2026-12-23 18:00');
    // с 28.12: 29, 30 декабря; 31.12 и 1–8 января нерабочие → 11, 12…
    expect(due('в течение 3 рабочих дней', new Date('2026-12-28T09:00:00Z'))).toBe('2027-01-11 18:00');
    expect(addWorkdays(2026, 12, 11, 1)).toMatchObject({ y: 2026, m: 12, d: 14 });
  });
  it('срока нет', () => {
    expect(parseDue('скинь макет', wed, tz)).toBeNull();
  });
});

const members = [
  { id: '1', name: 'Евгения Петрова' },
  { id: '2', name: 'Василий Иванов' },
  { id: '3', name: 'Сергей Попов' },
  { id: '4', name: 'Сергей Смирнов' },
];
const ctx = { authorId: '1', members, dm: false, now: wed, tz };

describe('#5228 Б1, Б3: договорённость, исполнитель, название', () => {
  it('примеры договорённостей из ТЗ', () => {
    const a = detectAgreements('Вась, скинь макет к пятнице', ctx);
    expect(a).toHaveLength(1);
    expect(a[0].assigneeId).toBe('2');
    expect(a[0].title).toBe('Скинуть макет');
    expect(local(a[0].due?.at)).toBe('2026-12-11 18:00');

    const self = detectAgreements('сделаю отчёт завтра', ctx);
    expect(self[0]).toMatchObject({ assigneeId: '1', self: true, title: 'Сделать отчёт' });

    expect(detectAgreements('смету тогда до четверга, ок?', ctx)[0]?.title).toBe('Смета');
    expect(detectAgreements('подготовлю КП после обеда', ctx)[0]?.title).toBe('Подготовить КП');
  });
  it('не договорённость: вопрос, прошлое, условное, реакция', () => {
    expect(detectAgreements('а кто делал макет?', ctx)).toEqual([]);
    expect(detectAgreements('сделал, отправил вчера', ctx)).toEqual([]);
    expect(detectAgreements('может, сделаем к пятнице', ctx)).toEqual([]);
    expect(detectAgreements('если будет время, скину завтра', ctx)).toEqual([]);
    expect(detectAgreements('посмотрим', ctx)).toEqual([]);
    expect(detectAgreements('ахах', ctx)).toEqual([]);
  });
  it('два Сергея — выбор, никого по умолчанию', () => {
    const a = detectAgreements('Серёжа, проверь сайт до конца дня', ctx);
    expect(a[0].assigneeId).toBeNull();
    expect(a[0].candidates.sort()).toEqual(['3', '4']);
    expect(a[0].uncertain).toBe(true);
  });
  it('поручение без имени и срока — плашка с «кому?» (#5323); в личке — собеседнику', () => {
    const g = detectAgreements('скинь макет', ctx);
    expect(g).toHaveLength(1);
    expect(g[0].assigneeId).toBeNull();
    const dm = detectAgreements('скинь макет', { ...ctx, members: members.slice(0, 2), dm: true });
    expect(dm[0].assigneeId).toBe('2');
  });
  it('строгий режим: нужен и человек, и срок', () => {
    expect(detectAgreements('сделаю отчёт', { ...ctx, strict: true })).toEqual([]);
    expect(detectAgreements('Вась, скинь макет к пятнице', { ...ctx, strict: true })).toHaveLength(1);
  });
  it('две договорённости в одном сообщении', () => {
    expect(detectAgreements('Вась, скинь макет к пятнице. А я подготовлю КП завтра.', ctx)).toHaveLength(2);
  });
  it('«Ок, сделаю» — ответ исполнителя', () => {
    expect(isAck('Ок, сделаю')).toBe(true);
    expect(isAck('принял')).toBe(true);
    expect(isAck('сделаю отчёт и пришлю вечером всем в чат')).toBe(false);
  });
});

describe('#5228: доработки по тестовому набору 14.12', () => {
  const dm = { ...ctx, members: members.slice(0, 2), dm: true };
  it('поручение вопросом во втором лице', () => {
    const a = detectAgreements('Вась, сделаешь сегодня отчёт?', ctx);
    expect(a[0]).toMatchObject({ assigneeId: '2', title: 'Сделать отчёт' });
  });
  it('«можешь сегодня выложить» — слово между модальным и глаголом', () => {
    expect(detectAgreements('можешь сегодня выложить статьи', dm)[0]?.assigneeId).toBe('2');
  });
  it('своё — не поручение; ссылка на задачу — уже задача; длинный отчёт — нет', () => {
    expect(detectAgreements('надо отъехать в больничку', dm)).toEqual([]);
    // #5323 (№11, 99): просьба со ссылкой на задачу — договорённость; название — из просьбы, не из ссылки
    expect(detectAgreements('Привет можешь тут правки сделать [#4644 Нужно выложить статьи · QEVO](https://app.qevo.one/projects/130/task/4644)', dm)[0]?.title).toBe('Сделать тут правки');
    expect(detectAgreements('поставил задачу [#4644 Нужно выложить статьи · QEVO](https://app.qevo.one/projects/130/task/4644)', dm)).toEqual([]);
    expect(detectAgreements(`отчет за 25 ноября ${'проверка и правка текстов, замена анкоров и т.п. '.repeat(9)} нужно писать новости 5 шт к пятнице`, ctx).length).toBe(0);
  });
});

describe('#5228: тестовый набор 14.12, второй проход', () => {
  it('цитата — не поручение; «через час» — от сейчас', () => {
    expect(detectAgreements('вообще-то, в некоторых вопросах стоит в ответе "напиши сам"', ctx)).toEqual([]);
    expect(due('закончу через час')).toBe('2026-12-09 13:00');
    expect(due('скину через полчаса')).toBe('2026-12-09 12:30');
  });
});

describe('#5244: время по поясу автора', () => {
  const omsk = 'Asia/Omsk'; // МСК+3
  const inOmsk = (d: Date | undefined) => d && new Intl.DateTimeFormat('sv-SE', { timeZone: omsk, dateStyle: 'short', timeStyle: 'short' }).format(d);
  it('«завтра утром» у человека на МСК+3 — 10:00 по его часам', () => {
    expect(inOmsk(parseDue('Завтра утром подготовлю КП', wed, omsk)?.at)).toBe('2026-12-10 10:00');
  });
  it('«по мск» — по Москве, в каком бы поясе ни был автор', () => {
    expect(local(parseDue('завтра в 10 по мск', wed, omsk)?.at)).toBe('2026-12-10 10:00');
    expect(local(parseDue('завтра утром по Москве', wed, omsk)?.at)).toBe('2026-12-10 10:00');
  });
});

describe('#5316: ложные плашки', () => {
  const dm = { ...ctx, members: members.slice(0, 2), dm: true };
  it('«напиши да», «скажи привет» — не поручение', () => {
    expect(detectAgreements('напиши да', dm)).toEqual([]);
    expect(detectAgreements('Вась, скажи привет', ctx)).toEqual([]);
    expect(detectAgreements('ну напиши что-нибудь', dm)).toEqual([]);
  });
  it('настоящее поручение остаётся', () => {
    expect(detectAgreements('напиши договор до пятницы', dm)[0]?.title).toBe('Написать договор');
  });
});

describe('#5323: разметка 200 сообщений', () => {
  const at = (q: string, c = ctx) => detectAgreements(q, c)[0];
  it('поручение с упоминанием, в том числе без глагола', () => {
    expect(at('@Василий надо еще чат бот на сайте починить же')?.assigneeId).toBe('2');
    expect(at('@Василий надо подтверждение почты при регистрации')?.title).toBe('Подтверждение почты при регистрации');
  });
  it('просьба без имени: «проверь», «можете скинуть»', () => {
    expect(at('и проверь последние тз по сайту')?.title).toBe('Проверить последние тз по сайту');
    expect(at('а картинку можете скинуть')).toBeTruthy();
  });
  it('свои обещания со сроком', () => {
    expect(at('я в течение дня их закрою')?.self).toBe(true);
    expect(at('сегодня буду делать пачками')?.self).toBe(true);
  });
  it('срок словами и время', () => {
    expect(due('Подготовить баннер, срок до воскресенья')).toBe('2026-12-13 18:00');
    expect(due('сделаю через 20 минут')).toBe('2026-12-09 12:20');
    expect(due('скинь до завтра 10:00')).toBe('2026-12-10 10:00'); // #5416 п. 3
  });
  it('не договорённость: «надо бы», «надо было», условие «если»', () => {
    expect(at('Надо бы сделать гиперссылку')).toBeUndefined();
    expect(at('пару раз надо было браузер перезагрузить')).toBeUndefined();
    expect(at('если да то ключ нужен Глебу тогда скинуть')).toBeUndefined();
  });
});
