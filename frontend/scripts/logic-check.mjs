#!/usr/bin/env node
/**
 * Проверки чистой логики фронтенда без браузера и без тест-раннера.
 *
 * Зачем так: во фронте нет ни одной зависимости, и тащить vitest с jsdom ради трёх
 * модулей дорого. А проверять их надо — это ровно те места, которые ошибаются молча:
 * разбор адреса (ссылка на задачу открывается не туда), порядок в командной строке
 * (совпадение есть, но уехало вниз и человек решил, что не нашлось), кэш (показывает
 * вчерашние данные или, наоборот, ходит в сеть на каждый чих).
 *
 * Модули собираются esbuild'ом (он и так стоит вместе с vite) и проверяются обычным
 * node:assert. UI сюда не входит — его проверяют глазами и e2e бэкенда.
 *
 * Запуск: npm run check (в CI — рядом с линтером).
 */
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'node_modules', '.cache', 'logic-check');

async function load(rel) {
  const outfile = join(OUT, rel.replace(/[\\/]/g, '_') + '.mjs');
  await build({
    entryPoints: [join(ROOT, 'src', rel)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'error',
  });
  return import(pathToFileURL(outfile).href);
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

// ── адреса ────────────────────────────────────────────────────────────────────
test('разбор и сборка адреса совпадают в обе стороны', async () => {
  const { parsePath, buildPath } = await load('lib/router.ts');
  const routes = [
    ['/focus', { section: 'focus' }],
    ['/focus/inbox', { section: 'focus', view: 'inbox' }],
    ['/calendar', { section: 'calendar' }],
    ['/tasks', { section: 'tasks' }],
    ['/tasks/delegated', { section: 'tasks', view: 'delegated' }],
    ['/projects', { section: 'projects' }],
    ['/projects/p1', { section: 'projects', projectId: 'p1' }],
    ['/projects/p1/task/t2', { section: 'projects', projectId: 'p1', taskId: 't2' }],
    ['/chat', { section: 'chat' }],
    ['/chat/meetings', { section: 'chat', view: 'meetings' }],
    ['/chat/c9', { section: 'chat', chatId: 'c9' }],
    ['/radar', { section: 'radar' }],
    ['/support', { section: 'support' }],
    ['/settings', { section: 'settings' }],
    ['/settings/integrations', { section: 'settings', tab: 'integrations' }],
    ['/profile', { section: 'profile' }],
  ];
  for (const [path, expected] of routes) {
    assert.deepEqual(parsePath(path), expected, `разбор ${path}`);
    assert.equal(buildPath(parsePath(path)), path, `сборка ${path}`);
  }

  // старый адрес календаря разослан в письмах-приглашениях и лежит в закладках:
  // он обязан открывать новый раздел, а не выкидывать в «Фокус дня»
  assert.deepEqual(parsePath('/focus/calendar'), { section: 'calendar' }, 'старая ссылка на календарь');
  assert.equal(buildPath({ section: 'calendar' }), '/calendar');
});

test('мусорный адрес не роняет приложение, а открывает фокус', async () => {
  const { parsePath } = await load('lib/router.ts');
  for (const p of ['/', '/nope', '/projects/p1/task', '/chat//', '//']) {
    assert.ok(parsePath(p).section, `нет раздела для ${p}`);
  }
  assert.equal(parsePath('/nope').section, 'focus');
});

test('идентификатор со слэшем и кириллицей переживает круг', async () => {
  const { parsePath, buildPath } = await load('lib/router.ts');
  const route = { section: 'projects', projectId: 'a/b', taskId: 'зада ча' };
  assert.deepEqual(parsePath(buildPath(route)), route);
});

// ── порядок в командной строке ────────────────────────────────────────────────
test('совпадение в начале названия выше, чем внутри слова', async () => {
  const { score, norm } = await load('lib/palette-match.ts');
  assert.equal(score('Маркетинг', 'мар'), 0);
  assert.equal(score('Запуск маркетинга', 'мар'), 1);
  assert.equal(score('Ремарки по договору', 'мар'), 2);
  assert.equal(score('Проект «Маркетинг»', 'мар'), 1);
  assert.equal(score('Бухгалтерия', 'мар'), null);
  assert.equal(score('Всё о ёлках', 'все о ел'), 0, 'ё и е должны считаться одинаковыми');
  assert.equal(score('Что угодно', '   '), 0, 'пустой запрос пропускает всё');
  assert.equal(norm('  ЁЖИК '), 'ежик');

  const sorted = ['Ремарки по договору', 'Запуск маркетинга', 'Маркетинг']
    .map((t) => ({ t, r: score(t, 'мар') }))
    .sort((a, b) => a.r - b.r || a.t.localeCompare(b.t, 'ru'))
    .map((x) => x.t);
  assert.deepEqual(sorted, ['Маркетинг', 'Запуск маркетинга', 'Ремарки по договору']);
});

// ── быстрые команды ───────────────────────────────────────────────────────────
test('команда находится по обрывку фразы и по синониму', async () => {
  const { findCommands, matchCommand, COMMANDS } = await load('lib/commands.ts');
  const byKind = (q, manager = true) => findCommands(q, manager).map((c) => c.kind);

  assert.ok(byKind('не бесп').includes('focus-deep-hour'), 'обрывок фразы должен срабатывать');
  assert.ok(byKind('dnd').includes('focus-deep-hour'), 'синоним тоже');
  assert.ok(byKind('обед').includes('focus-break'));
  assert.ok(byKind('созвон').includes('focus-call'));
  assert.ok(byKind('кто свободен').includes('who-free'));
  assert.ok(byKind('тёмная').includes('theme-dark'), 'ё в запросе не должна мешать');
  assert.ok(byKind('темная').includes('theme-dark'), 'и её отсутствие тоже');
  assert.ok(byKind('просроч').includes('my-overdue'));
  assert.ok(byKind('сводка').includes('day-summary'));

  assert.deepEqual(byKind('щщщ'), [], 'бессмыслица не должна что-то находить');
  assert.deepEqual(byKind('а'), [], 'одна буква — это ещё не запрос');

  // команда руководителя рядовому сотруднику не показывается
  assert.ok(byKind('под риском', true).includes('at-risk'));
  assert.ok(!byKind('под риском', false).includes('at-risk'), 'сотрудник не должен видеть чужой экран');

  // у каждой команды есть слова-зацепки и она находится по собственному названию
  for (const c of COMMANDS) {
    assert.ok(c.words.length > 0, `у команды ${c.kind} нет слов-зацепок`);
    assert.ok(matchCommand(c, c.title), `команда ${c.kind} не находится по своему названию`);
  }
});

test('строка Ctrl K: фраза-задача и «позвони …» (#4807 §5, п. 2)', async () => {
  const { findCommands, looksLikeTask, callTarget } = await load('lib/commands.ts');
  const kinds = (q) => findCommands(q, false).map((c) => c.kind);
  assert.ok(looksLikeTask('поставь задачу Сергею до пятницы'));
  assert.ok(looksLikeTask('напомни Глебу про смету'));
  assert.ok(looksLikeTask('Задача: сверстать главную'));
  assert.ok(!looksLikeTask('задача'), 'одно слово — ещё не постановка');
  assert.ok(!looksLikeTask('отчёт по продажам'), 'поиск не становится задачей');
  assert.equal(callTarget('позвони Сергею'), 'Сергею');
  assert.equal(callTarget('созвон с Анной'), 'Анной');
  assert.equal(callTarget('отчёт'), null);
  assert.ok(kinds('позвон').includes('start-call'));
  assert.ok(kinds('входящ').includes('open-inbox'));
  assert.ok(kinds('новая зад').includes('new-task'));
  assert.ok(kinds('голосом').includes('voice-task'));
  assert.ok(kinds('созвон').includes('focus-call'), 'статус «на созвоне» по-прежнему находится');
});

// ── часовые пояса ─────────────────────────────────────────────────────────────
test('пояса считаются и подписываются как в системных настройках', async () => {
  const { offsetMinutes, formatOffset, listTimezones, browserTimezone } = await load('lib/timezones.ts');

  // Москва круглый год +3: перевода часов там нет с 2014-го
  assert.equal(offsetMinutes('Europe/Moscow', new Date('2026-01-15T12:00:00Z')), 180, 'зимой');
  assert.equal(offsetMinutes('Europe/Moscow', new Date('2026-07-15T12:00:00Z')), 180, 'летом');
  assert.equal(offsetMinutes('UTC', new Date('2026-01-15T12:00:00Z')), 0);

  // А в Берлине перевод есть — и список обязан показывать действующее смещение
  const winter = offsetMinutes('Europe/Berlin', new Date('2026-01-15T12:00:00Z'));
  const summer = offsetMinutes('Europe/Berlin', new Date('2026-07-15T12:00:00Z'));
  assert.equal(winter, 60);
  assert.equal(summer, 120, 'летнее время в Европе должно учитываться');

  // Индия и Непал — не целые часы; из-за них нельзя считать смещение в часах
  assert.equal(offsetMinutes('Asia/Kolkata', new Date('2026-01-15T12:00:00Z')), 330);
  assert.equal(offsetMinutes('Asia/Kathmandu', new Date('2026-01-15T12:00:00Z')), 345);

  // Западное полушарие — отрицательное смещение с типографским минусом в подписи
  assert.ok(offsetMinutes('America/New_York', new Date('2026-01-15T12:00:00Z')) < 0);
  assert.equal(formatOffset(180), '+03:00');
  assert.equal(formatOffset(0), '+00:00');
  assert.equal(formatOffset(345), '+05:45');
  assert.equal(formatOffset(-300), '−05:00');

  // Неизвестный пояс не роняет экран настроек
  assert.equal(offsetMinutes('Нет/Такого', new Date()), 0);

  const list = listTimezones(new Date('2026-01-15T12:00:00Z'));
  assert.ok(list.length > 20, 'список должен быть полным, а не из десятка городов');
  assert.ok(list.some((z) => z.id === 'Europe/Moscow'), 'Москва обязана быть в списке');
  assert.ok(list.find((z) => z.id === 'Europe/Moscow').label.startsWith('Москва'), 'подпись начинается с города');
  assert.ok(list.find((z) => z.id === 'Europe/Moscow').label.endsWith('(UTC+3)'), 'сдвиг — в конце, одинаково везде (#5494)');
  assert.ok(list.some((z) => z.label.includes('Берлин')), 'города мира находятся по-русски');
  // порядок по смещению: список читают сверху вниз и ищут глазами свой сдвиг
  for (let i = 1; i < list.length; i++) {
    assert.ok(list[i].offset >= list[i - 1].offset, 'список должен идти по возрастанию смещения');
  }
  assert.ok(typeof browserTimezone() === 'string' && browserTimezone().length > 0);
});

// ── кэш ───────────────────────────────────────────────────────────────────────
test('кэш схлопывает одновременные запросы и уважает срок годности', async () => {
  const { cached, dropCache } = await load('lib/cache.ts');
  let calls = 0;
  const fetchOne = () => { calls++; return Promise.resolve('A'); };

  const [a, b] = await Promise.all([cached('k', fetchOne), cached('k', fetchOne)]);
  assert.equal(calls, 1, 'одновременные запросы должны схлопнуться в один');
  assert.equal(a, b, 'оба получают один результат');

  await cached('k', fetchOne);
  assert.equal(calls, 1, 'повтор внутри срока годности не идёт в сеть');

  await cached('k', fetchOne, 0);
  assert.equal(calls, 2, 'после истечения срока запрос повторяется');

  await cached('focus:mine', fetchOne);
  await cached('radar', fetchOne);
  const before = calls;
  dropCache('focus:');
  await cached('radar', fetchOne);
  assert.equal(calls, before, 'сброс по префиксу не должен трогать чужую ветку');
  await cached('focus:mine', fetchOne);
  assert.equal(calls, before + 1, 'своя ветка после сброса перечитывается');

  dropCache();
  await cached('radar', fetchOne);
  assert.equal(calls, before + 2, 'полный сброс очищает всё');
});

test('неудачный запрос не кэшируется', async () => {
  const { cached } = await load('lib/cache.ts');
  let fails = 0;
  const boom = () => { fails++; return Promise.reject(new Error('нет сети')); };
  await cached('bad', boom).catch(() => undefined);
  await cached('bad', boom).catch(() => undefined);
  assert.equal(fails, 2, 'иначе одна сетевая ошибка залипала бы на весь срок годности');
});

test('звук молчит, когда его выключили или когда «не беспокоить»', async () => {
  // Браузера здесь нет: подменяем ровно то, чем пользуется модуль, и считаем ноты.
  let notes = 0;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  class FakeCtx {
    state = 'running';
    currentTime = 0;
    resume() {}
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() {
      notes++;
      return { type: '', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
    }
    get destination() { return {}; }
  }
  globalThis.window = { AudioContext: FakeCtx, addEventListener() {}, removeEventListener() {} };

  const sound = await load('lib/sound.ts');

  assert.deepEqual(sound.soundPrefs(), { messages: true, calls: true }, 'по умолчанию звук включён');

  sound.playMessageChime();
  assert.equal(notes, 2, 'сигнал о сообщении — две ноты');

  sound.setSoundPref('messages', false);
  notes = 0;
  sound.playMessageChime();
  assert.equal(notes, 0, 'выключенный сигнал не звучит');

  sound.setSoundPref('messages', true);
  sound.setDoNotDisturb(true);
  notes = 0;
  sound.playMessageChime();
  sound.startRingtone();
  assert.equal(notes, 0, '«не беспокоить» глушит и сигнал, и звонок');

  sound.setDoNotDisturb(false);
  notes = 0;
  sound.startRingtone();
  const afterFirst = notes;
  assert.ok(afterFirst > 0, 'звонок звучит сразу, а не через период повтора');
  sound.startRingtone(); // второй вызов не должен наслаивать второй звонок поверх первого
  assert.equal(notes, afterFirst, 'повторный старт звонка ничего не добавляет');
  sound.stopRingtone();

  delete globalThis.window;
  delete globalThis.localStorage;
});

test('календарь: срочное, важное и просроченное отличаются', async () => {
  const { dueMark, DUE_LABEL } = await load('lib/calendar-grid.ts');
  const now = new Date(2026, 8, 8, 12, 0);
  const at = (d, over = {}) => ({ deadline_at: d.toISOString(), ...over });

  // порядок проверок и есть смысл: сделанное молчит, просроченное важнее приоритета
  assert.equal(dueMark(at(new Date(2026, 8, 1), { closed_at: '2026-09-02T10:00:00Z', priority: 'urgent' }), now), 'done');
  assert.equal(dueMark(at(new Date(2026, 8, 7), { priority: 'low' }), now), 'overdue');
  assert.equal(dueMark(at(new Date(2026, 8, 9), { priority: 'urgent' }), now), 'urgent');
  assert.equal(dueMark(at(new Date(2026, 8, 9), { priority: 'high' }), now), 'high');
  assert.equal(dueMark(at(new Date(2026, 8, 9), { priority: 'normal' }), now), 'normal');
  assert.equal(dueMark(at(new Date(2026, 8, 9)), now), 'normal', 'без приоритета — обычный срок');

  // у каждой метки есть подпись: цвет один ничего не объясняет тем, кто его не различает
  for (const key of ['done', 'overdue', 'urgent', 'high', 'normal']) {
    assert.ok(DUE_LABEL[key], `нет подписи для метки ${key}`);
  }
});

test('календарь раскладывает события по дням и колонкам', async () => {
  const g = await load('lib/calendar-grid.ts');

  // неделя начинается с понедельника: у нас рабочая неделя, а не американская
  const wed = new Date(2026, 7, 26, 15, 0); // среда, 26 августа 2026
  assert.equal(g.startOfWeek(wed).getDay(), 1, 'неделя должна начинаться с понедельника');
  assert.equal(g.daysOf('week', wed).length, 7);
  assert.equal(g.daysOf('day', wed).length, 1);
  assert.equal(g.daysOf('month', wed).length % 7, 0, 'месяц отдаёт целые недели, иначе сетка кривая');

  const days = g.daysOf('week', wed);

  // событие через полночь обязано быть видно в ОБОИХ днях, а не исчезнуть из вчерашнего
  const overnight = { id: '1', title: 'ночная', startsAt: new Date(2026, 7, 26, 23, 0).toISOString(), endsAt: new Date(2026, 7, 27, 1, 0).toISOString() };
  const parts = g.splitByDay(overnight, days);
  assert.equal(parts.length, 2, 'событие через полночь режется на два дня');
  assert.ok(parts[0].continuesTo && parts[1].continuesFrom, 'обе части знают о продолжении');
  assert.ok(parts[0].top + parts[0].height <= 1.0001, 'первая часть не вылезает за сутки');
  assert.ok(Math.abs(parts[1].top) < 1e-9, 'вторая часть начинается с полуночи');

  // событие вне окна не показывается вовсе
  const far = { id: '2', title: 'через месяц', startsAt: new Date(2026, 8, 26, 10, 0).toISOString(), endsAt: new Date(2026, 8, 26, 11, 0).toISOString() };
  assert.equal(g.splitByDay(far, days).length, 0);

  // пятиминутная встреча не должна стать невидимой полоской
  const tiny = { id: '3', title: 'пять минут', startsAt: new Date(2026, 7, 26, 10, 0).toISOString(), endsAt: new Date(2026, 7, 26, 10, 5).toISOString() };
  assert.ok(g.splitByDay(tiny, days)[0].height >= 0.02);

  // два события на одно время встают рядом, а не друг на друга
  const a = { id: 'a', title: 'A', startsAt: new Date(2026, 7, 26, 10, 0).toISOString(), endsAt: new Date(2026, 7, 26, 11, 0).toISOString() };
  const b = { id: 'b', title: 'B', startsAt: new Date(2026, 7, 26, 10, 30).toISOString(), endsAt: new Date(2026, 7, 26, 11, 30).toISOString() };
  const c = { id: 'c', title: 'C', startsAt: new Date(2026, 7, 26, 12, 0).toISOString(), endsAt: new Date(2026, 7, 26, 13, 0).toISOString() };
  const laid = g.layoutDay([a, b, c].flatMap((e) => g.splitByDay(e, [days[2]])));
  const byId = Object.fromEntries(laid.map((s) => [s.event.id, s]));
  assert.equal(byId.a.columns, 2, 'пересекающиеся события делят день на две колонки');
  assert.notEqual(byId.a.column, byId.b.column, 'наложенные события в разных колонках');
  assert.equal(byId.c.columns, 1, 'непересекающееся событие занимает всю ширину');

  // 20.11.2026: короткие встречи без пересечения по времени — друг под другом на всю ширину, а не узкими столбиками
  const at = (h, m, len) => ({ id: `${h}${m}`, title: 'x', startsAt: new Date(2026, 7, 26, h, m).toISOString(), endsAt: new Date(2026, 7, 26, h, m + len).toISOString() });
  const shorts = g.layoutDay([at(9, 20, 2), at(9, 31, 5), at(9, 43, 2)].flatMap((e) => g.splitByDay(e, [days[2]])));
  assert.ok(shorts.every((s) => s.columns === 1), 'короткие непересекающиеся — по одной колонке');
  assert.ok(shorts[1].top >= shorts[0].top + shorts[0].height - 1e-9, 'следующая — под предыдущей, без наезда');

  // выходные и праздники — по настройке организации
  const work = { weekendDays: [0, 6], holidays: ['2026-08-26'] };
  assert.ok(g.isDayOff(new Date(2026, 7, 29), work), 'суббота — выходной');
  assert.ok(g.isDayOff(new Date(2026, 7, 26), work), 'праздник — выходной, даже если это среда');
  assert.ok(!g.isDayOff(new Date(2026, 7, 27), work), 'обычный четверг — рабочий');

  assert.equal(g.timeToFraction('09:00'), 0.375);
  assert.equal(g.timeToFraction('мусор'), 0);
});

test('упоминания: подсказка открывается по делу, а разбор не выдумывает людей', async () => {
  const m = await load('lib/mentions.ts');
  const team = [
    { id: '1', fullName: 'Иван Петров' },
    { id: '2', fullName: 'Иван' },
    { id: '3', fullName: 'Ольга Ким' },
  ];

  // подсказка: @ в начале слова — да, внутри адреса почты — нет
  assert.deepEqual(m.activeQuery('привет @Ив', 10), { start: 7, query: 'Ив' });
  assert.equal(m.activeQuery('mail@teamsmrt.com', 17), null, 'адрес почты не упоминание');

  // #5564: адрес info@qevo.one внутри текста — не обращение к боту, сообщение уходит в переписку
  for (const t of ['Письмо пришло с info@qevo.one, контакт @ivan', 'ник @qevo_test_1', 'см. @qevo.one', 'карточка «@ivan — Квиз»']) {
    assert.equal(m.callsBot(t), false, t);
  }
  for (const t of ['@QEVO-бот что осталось?', 'спроси (@бот)', '@ии итог', '@AI', 'ну что, @qevo, успеем?', '@ai-помощник, план']) {
    assert.equal(m.callsBot(t), true, t);
    assert.equal(m.callsBot(t), true, `${t} — повторно`);
  }
  assert.equal(m.withoutBotCall('@QEVO-бот что осталось?'), 'что осталось?');
  assert.equal(m.withoutBotCall('@бот'), '@бот');
  assert.equal(m.activeQuery('@Иван Петров сделал всё и ушёл', 30), null, 'предложение — уже не поиск');

  // ищем по любой части имени, а не только по началу
  assert.deepEqual(m.suggest(team, 'петров').map((u) => u.id), ['1']);
  assert.equal(m.suggest(team, '').length, 3, 'пустой запрос — вся команда');

  // разбор: длинное имя выигрывает у короткого, посторонний @ остаётся текстом
  const parts = m.withMentions('@Иван Петров, посмотрите. Цена @2000', team);
  assert.deepEqual(parts[0], { name: 'Иван Петров' }, 'совпасть должно длинное имя');
  assert.ok(parts.slice(1).every((p) => typeof p === 'string'), '@2000 — не человек');

  // стёртое имя не зовёт: человек передумал
  assert.deepEqual(m.stillMentioned(['1', '3'], 'спасибо, @Иван Петров', team), ['1']);
});

test('праздники: фиксированные даты по ТК, без переносов и без дублей', async () => {
  const h = await load('lib/holidays.ts');

  const y = h.ruHolidays(2026);
  const dates = y.map((x) => x.date);
  assert.equal(dates.length, 14, 'нерабочих праздничных дней по статье 112 — четырнадцать');
  assert.ok(dates.includes('2026-01-07'), 'Рождество');
  assert.ok(dates.includes('2026-02-23'), 'День защитника Отечества');
  assert.ok(dates.includes('2026-11-04'), 'День народного единства');
  assert.equal(new Set(dates).size, dates.length, 'дублей быть не должно');
  // переносы не выдумываем: их правительство утверждает отдельно на каждый год
  assert.ok(!dates.includes('2026-01-09'), 'перенесённых дней в списке нет');

  // подстановка не вытирает то, что владелец внёс руками
  const merged = h.mergeHolidays(['2026-05-04', '2026-01-01'], dates);
  assert.ok(merged.includes('2026-05-04'), 'ручной перенос остался');
  assert.equal(merged.filter((d) => d === '2026-01-01').length, 1, 'повтор не задвоился');
  assert.deepEqual(merged, [...merged].sort(), 'список отсортирован');

  assert.equal(h.humanDate('2026-01-01'), '1 января 2026');
  assert.equal(h.humanDate('мусор'), 'мусор');

  // неделя начинается с понедельника, воскресенье — последнее
  assert.deepEqual(h.WEEK_DAYS.map((d) => d.value), [1, 2, 3, 4, 5, 6, 0]);
});

test('напоминания: подписи, своё время и защита от дублей', async () => {
  const r = await load('lib/reminders.ts');

  assert.equal(r.reminderLabel(0), 'в момент начала', 'ноль — это начало, а не «за 0 минут»');
  assert.equal(r.reminderLabel(5), 'за 5 мин');
  assert.equal(r.reminderLabel(60), 'за 1 ч');
  assert.equal(r.reminderLabel(90), 'за 1 ч 30 мин');
  assert.equal(r.reminderLabel(1440), 'за 1 дн.');
  assert.equal(r.reminderLabel(1500), 'за 1 дн. 1 ч');

  assert.equal(r.toMinutes(2, 'hours'), 120);
  assert.equal(r.toMinutes(1, 'days'), 1440);
  assert.ok(Number.isNaN(r.toMinutes(-5, 'minutes')), 'отрицательное время не принимаем');

  // добавление своего значения
  assert.deepEqual(r.addReminder([15, 60], 45), [15, 45, 60], 'встаёт по возрастанию');
  assert.deepEqual(r.addReminder([15, 60], 15), [15, 60], 'дубль не добавляется');
  assert.deepEqual(r.addReminder([15], 99999), [15], 'дальше двух недель не напоминаем');
  const full = [0, 5, 15, 60, 120, 1440];
  assert.deepEqual(r.addReminder(full, 30), full, 'больше шести напоминаний не набирается');

  // в форме своё значение показывается наравне со стандартными
  const rows = r.reminderRows([5, 45, 60], [0, 5, 15, 60, 1440]);
  assert.deepEqual(rows.map((x) => x.minutes), [0, 5, 15, 45, 60, 1440]);
  assert.equal(rows.find((x) => x.minutes === 45).custom, true);
  assert.equal(rows.find((x) => x.minutes === 15).custom, false);
});

test('#5206: окно «Фильтры» не уходит под боковое меню и за правый край', async () => {
  const { shiftInside } = await load('lib/popover.ts');
  assert.equal(shiftInside(60, 400, 268, 1272), 208, 'кнопка у левого края — сдвигаем вправо');
  assert.equal(shiftInside(700, 1040, 268, 1272), 0, 'помещается — не трогаем');
  assert.equal(shiftInside(1000, 1340, 268, 1272), -68, 'вылезло вправо — сдвигаем влево');
  assert.equal(shiftInside(20, 420, 8, 352), -12, 'шире области — левый край остаётся виден');
});

test('меню сообщения раскрывается вниз, когда сверху места нет, и не уезжает за край', async () => {
  const { placePopover } = await load('lib/popover.ts');

  // Ветка обсуждения: первое сообщение у самого верха панели. Раньше меню
  // раскрывалось вверх и обрезалось прокруткой — со стороны «ничего не работает».
  const top = placePopover({ left: 900, top: 90, bottom: 118 }, 264, 1440);
  assert.equal(top.up, false, 'сверху 90 пикселей — на меню в 264 их не хватит');
  assert.equal(top.y, 124, 'раскрываемся вниз от нижнего края кнопки');

  // Середина ленты: места сверху достаточно — ведём себя как привычные мессенджеры.
  const mid = placePopover({ left: 300, top: 600, bottom: 628 }, 264, 1440);
  assert.equal(mid.up, true);
  assert.equal(mid.y, 594, 'точка привязки — верх кнопки, всплывашка уходит выше');

  // Маленький набор смайлов помещается там, где меню уже нет.
  assert.equal(placePopover({ left: 300, top: 90, bottom: 118 }, 48, 1440).up, true);

  // Узкое окно и кнопка у правого края: меню прижимается, но не вылезает.
  const edge = placePopover({ left: 1380, top: 600, bottom: 628 }, 264, 1440);
  assert.equal(edge.x, 1440 - 232 - 8, 'прижали к правому краю с отступом');
  assert.ok(edge.x + 232 <= 1440, 'за границу окна не вышли');

  // Совсем узкий экран: левый отступ важнее прижатия вправо.
  assert.equal(placePopover({ left: 4, top: 600, bottom: 628 }, 264, 320).x, 8);
});

test('черта «непрочитанные»: перед первым новым чужим, своё не считается', async () => {
  const { firstUnreadId } = await load('lib/unread-line.ts');
  const feed = [
    { id: 1, author_id: 7 }, { id: 2, author_id: 5 }, { id: 3, author_id: 7 },
    { id: 4, author_id: 5 }, { id: 5, author_id: 5 },
  ];
  // Сервер считает непрочитанными чужие после отметки «был здесь»: 2 → это 4 и 5.
  assert.equal(firstUnreadId(feed, 2, 7), '4');
  assert.equal(firstUnreadId(feed, 1, 7), '5');
  assert.equal(firstUnreadId(feed, 3, 7), '2', 'своё сообщение (3) между чужими не в счёт');
  assert.equal(firstUnreadId(feed, 0, 7), null, 'нечего выделять — черты нет');
  assert.equal(firstUnreadId(feed, 99, 7), '2', 'непрочитанного больше, чем видно, — всё чужое новое');
  assert.equal(firstUnreadId([{ id: 1, author_id: 7 }], 5, 7), null, 'в ленте только своё — черты нет');
  assert.equal(firstUnreadId(feed, 2, '7'), '4', 'id приходят и строками, и числами');
});

test('вставка из Word и с сайта: списки и абзацы доезжают до сообщения', async () => {
  const { htmlToMd, mdToHtml } = await load('lib/rich-text.ts');

  // игрушечный DOM: браузера здесь нет, а разбор обязан быть проверяемым
  const text = (v) => ({ nodeType: 3, nodeName: '#text', textContent: v, childNodes: [] });
  const el = (name, kids = [], attrs = {}) => ({
    nodeType: 1, nodeName: name.toUpperCase(), textContent: null, childNodes: kids,
    getAttribute: (k) => attrs[k] ?? null,
  });

  /*
    Так выглядит буфер после копирования из Word: абзацы <p>, маркированный список,
    жирный внутри строки и мусорные стили. Всё лишнее разбор игнорирует, смысл —
    сохраняет.
  */
  const word = el('body', [
    el('p', [text('Что нужно сделать:')], { style: 'mso-margin-top-alt:auto' }),
    el('ul', [
      el('li', [text('собрать смету')]),
      el('li', [el('b', [text('согласовать')]), text(' с клиентом')]),
    ]),
    el('p', [text('Срок — пятница.')]),
  ]);
  const md = htmlToMd(word);
  // перед списком пустая строка не нужна: список и так открывает свой блок,
  // а лишний перенос дал бы в переписке дыру на ровном месте
  assert.equal(md, 'Что нужно сделать:\n- собрать смету\n- **согласовать** с клиентом\n\nСрок — пятница.');

  // и обратно: в переписке это список, а не стена слов
  const html = mdToHtml(md);
  assert.ok(html.includes('<ul><li>собрать смету</li>'), 'список остаётся списком');
  assert.ok(html.includes('<strong>согласовать</strong>'), 'жирный остаётся жирным');
  assert.ok(html.includes('<p>Срок — пятница.</p>'), 'абзац отделён от списка');

  // перенос строки внутри абзаца не теряется и не удваивается
  assert.equal(mdToHtml('первая\nвторая'), '<p>первая<br>вторая</p>');

  // #4609: в переписке пустые строки между абзацами остаются строками, по краям — нет
  const gap = '<p class="md-gap"><br></p>';
  assert.equal(mdToHtml('\nПривет\n\n\nссылка 1\n\nссылка 2\n\n', { keepBlank: true }), `<p>Привет</p>${gap}${gap}<p>ссылка 1</p>${gap}<p>ссылка 2</p>`);
  assert.equal(mdToHtml('итог:\n\n- раз\n- два', { keepBlank: true }), `<p>итог:</p>${gap}<ul><li>раз</li><li>два</li></ul>`);
  assert.equal(mdToHtml('Привет\n\nпока'), '<p>Привет</p><p>пока</p>', 'без keepBlank — как раньше');

  // #1559: буфер Google Таблиц — стиль ячейки не текст
  const sheets = el('body', [
    el('google-sheets-html-origin', [
      el('style', [text('<!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}-->')]),
      el('span', [text('Изистом Новосибирск')]),
    ]),
  ]);
  assert.equal(htmlToMd(sheets), 'Изистом Новосибирск');
  const { cleanPastedText } = await load('lib/rich-text.ts');
  assert.equal(cleanPastedText('<!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}-->Изистом Новосибирск'), 'Изистом Новосибирск');
});

test('описание задачи: разметка → HTML и обратно, без потерь и без мусора', async () => {
  const { mdToHtml, htmlToMd, inlineToHtml } = await load('lib/rich-text.ts');

  // плоский текст старых задач проходит как был: абзацы, переводы строк, ссылки
  assert.equal(mdToHtml('Сделать макет\nдо пятницы'), '<p>Сделать макет<br>до пятницы</p>');
  assert.equal(mdToHtml('Первый\n\nВторой'), '<p>Первый</p><p>Второй</p>');
  assert.ok(mdToHtml('см. teamsmrt.com/projects/1').includes('<a href="https://teamsmrt.com/projects/1"'), 'голый адрес — ссылка');
  assert.ok(mdToHtml('позвать @Сергей Попович').includes('<span class="msg-mention">@Сергей Попович</span>'));

  // форматирование с панели редактора
  assert.equal(inlineToHtml('**жирно** и *курсив* и ~~нет~~'), '<strong>жирно</strong> и <em>курсив</em> и <s>нет</s>');
  assert.equal(inlineToHtml('5 * 3 * 2'), '5 * 3 * 2', 'звёздочки в арифметике — не курсив');
  assert.equal(inlineToHtml('a*b*c'), 'a*b*c', 'звёздочки внутри слова — не курсив');
  assert.equal(inlineToHtml('[макет](https://figma.com/x)'), '<a href="https://figma.com/x" target="_blank" rel="noreferrer">макет</a>');
  assert.equal(inlineToHtml('[x](javascript:alert(1))'), '[x](javascript:alert(1))', 'опасная схема ссылкой не становится');
  assert.equal(inlineToHtml('<b>не тег</b>'), '&lt;b&gt;не тег&lt;/b&gt;', 'HTML из текста — экранируется, а не исполняется');

  assert.equal(mdToHtml('# Заголовок\nтекст'), '<h2>Заголовок</h2><p>текст</p>');
  assert.equal(mdToHtml('- один\n- два\n\n1. раз\n2) два'), '<ul><li>один</li><li>два</li></ul><ol><li>раз</li><li>два</li></ol>');
  assert.equal(mdToHtml('![Снимок 1](/api/files/12)'), '<p><img data-file-id="12" alt="Снимок 1"></p>', 'картинка без src: файл за авторизацией');
  assert.equal(mdToHtml('![x](/api/files/../../etc)'), '<p>![x](/api/files/../../etc)</p>', 'картинка — только по номеру файла');

  // обратно из DOM редактора — на игрушечном дереве, без браузера
  const text = (v) => ({ nodeType: 3, nodeName: '#text', textContent: v, childNodes: [] });
  const el = (name, kids = [], attrs = {}) => ({
    nodeType: 1, nodeName: name.toUpperCase(), textContent: null, childNodes: kids,
    getAttribute: (k) => attrs[k] ?? null,
  });
  const root = el('div', [
    text('Первая строка '), el('b', [text('жирно')]),
    el('div', [el('br')]),
    el('div', [text('вторая')]),
    el('h2', [text('Раздел')]),
    el('ul', [el('li', [text('один')]), el('li', [el('i', [text('два')])])]),
    el('div', [el('img', [], { 'data-file-id': '12', alt: 'Снимок' })]),
    el('div', [el('a', [text('макет')], { href: 'https://figma.com/x' })]),
    el('div', [el('a', [text('https://x.ru/a')], { href: 'https://x.ru/a' })]),
    el('div', [el('span', [text('цвет из Word')], { style: 'color:red' })]),
  ]);
  assert.equal(
    htmlToMd(root),
    // пустой div — это Enter дважды: пустая строка между абзацами остаётся
    'Первая строка **жирно**\n\nвторая\n# Раздел\n\n- один\n- *два*\n\n![Снимок](/api/files/12)\n[макет](https://figma.com/x)\nhttps://x.ru/a\nцвет из Word',
  );

  // круг: то, что ушло в базу, показывается тем же, чем было
  const md = '# План\n\n- **срочно** сделать\n- посмотреть [макет](https://figma.com/x)\n\n![Снимок](/api/files/3)';
  assert.equal(
    mdToHtml(md),
    '<h2>План</h2><ul><li><strong>срочно</strong> сделать</li><li>посмотреть <a href="https://figma.com/x" target="_blank" rel="noreferrer">макет</a></li></ul><p><img data-file-id="3" alt="Снимок"></p>',
  );
});

test('подпись времени у сообщения: сегодня, вчера, дата, год только чужой', async () => {
  const { stampLabel } = await load('lib/chat-text.ts');
  const now = new Date(2026, 8, 14, 12, 0);
  assert.equal(stampLabel(new Date(2026, 8, 14, 20, 34).toISOString(), now), 'сегодня 20:34');
  assert.equal(stampLabel(new Date(2026, 8, 13, 9, 5).toISOString(), now), 'вчера 09:05');
  assert.equal(stampLabel(new Date(2026, 8, 2, 18, 0).toISOString(), now), '2 сентября 18:00');
  assert.ok(stampLabel(new Date(2025, 11, 30, 10, 0).toISOString(), now).includes('2025'), 'прошлый год — с годом');
  assert.ok(!stampLabel(new Date(2026, 0, 3, 10, 0).toISOString(), now).includes('2026'), 'этот год — без года');
});

test('присутствие: мит важнее «занят», «занят» важнее «в сети», «был N минут назад» — только не в сети', async () => {
  const { presenceKind, presenceLabel, agoLabel } = await load('lib/presence.ts');
  const now = new Date(2026, 8, 14, 12, 0);

  assert.equal(presenceKind({ online: true }), 'online');
  assert.equal(presenceKind({ online: true, status: 'busy' }), 'busy', 'поставил «занят» нарочно — важнее факта «в сети»');
  assert.equal(presenceKind({ online: false, status: 'away' }), 'away');
  assert.equal(presenceKind({ online: true, status: 'busy', onCall: true }), 'meeting', 'мит — факт, важнее пожелания');
  assert.equal(presenceKind({ online: false }), 'offline');

  assert.equal(presenceLabel({ online: true }), 'в сети');
  assert.equal(presenceLabel({ online: false, lastSeenAt: new Date(2026, 8, 14, 11, 48) }, now), 'был(а) 12 мин назад');
  assert.equal(presenceLabel({ online: false }), 'не в сети', 'ни разу не заходил — так и говорим');
  assert.equal(presenceLabel({ online: true, lastSeenAt: new Date(2026, 8, 14, 11, 48) }, now), 'в сети', 'в сети — «был N минут назад» врал бы');

  assert.equal(agoLabel(new Date(2026, 8, 14, 11, 59, 40), now), 'только что');
  assert.equal(agoLabel(new Date(2026, 8, 14, 9, 0), now), '3 ч назад');
  assert.equal(agoLabel(new Date(2026, 8, 13, 23, 0), now), 'вчера');
  assert.equal(agoLabel(new Date(2026, 8, 5, 23, 0), now), '5 сентября');
});

test('виды задач на доске: делаю, помогаю, поручил, наблюдаю', async () => {
  const { filterBoard, countMatching, realPosition, filterActive } = await load('lib/board-filter.ts');
  // t1 — моя работа, t2 — я поставил другому, t3 — чужая целиком, t4 — я и поставил, и делаю
  const columns = [
    { id: 'c1', name: 'В работе', tasks: [
      { id: 't1', assignee_id: '7', created_by: '9' },
      { id: 't2', assignee_id: '9', created_by: '7' },
    ] },
    { id: 'c2', name: 'Проверка', tasks: [{ id: 't3', assignee_id: '9', created_by: '9' }] },
    { id: 'c3', name: 'Готово', tasks: [{ id: 't4', assignee_id: '7', created_by: '7' }] },
  ];
  const me = (mode, creatorId) => ({ userId: '7', mode, creatorId });

  // «Делаю» и «Помогаю» — РАЗНЫЕ виды: исполнитель отвечает за результат,
  // соисполнитель помогает. В одной куче человек не видел, где с него спросят.
  const withCo = [{ id: 'c', name: 'x', tasks: [{ id: 't9', assignee_id: '9', created_by: '9', co_assignees: [{ userId: '7' }] }] }];
  assert.equal(countMatching(withCo, me('helping')), 1, 'соисполнитель находит свою помощь');
  assert.equal(countMatching(withCo, me('doing')), 0, 'но исполнителем от этого не становится');
  assert.equal(countMatching(withCo, me('delegated')), 0, 'и постановщиком тоже');
  assert.equal(countMatching(withCo, me('both')), 1, '«вся моя работа» помощь включает');

  const withWatch = [{ id: 'c', name: 'x', tasks: [{ id: 't8', assignee_id: '9', created_by: '9', watchers: [{ userId: '7' }] }] }];
  assert.equal(countMatching(withWatch, me('watching')), 1);
  assert.equal(countMatching(withWatch, me('doing')), 0, 'наблюдатель ничего не делает');
  // #1545: «Мои задачи» — всё, где я участвую, наблюдение тоже
  assert.equal(countMatching(withWatch, me('both')), 1, 'в «Мои задачи» наблюдаемое попадает');

  // «Делаю» и «Поручил» — разные списки, и это главное различие
  assert.deepEqual(
    filterBoard(columns, me('doing')).flatMap((c) => c.tasks.map((t) => t.id)),
    ['t1', 't4'],
  );
  assert.deepEqual(
    filterBoard(columns, me('delegated')).flatMap((c) => c.tasks.map((t) => t.id)),
    ['t2', 't4'],
  );
  // «Вся моя работа» — обе роли разом, без дублей
  assert.deepEqual(
    filterBoard(columns, me('both')).flatMap((c) => c.tasks.map((t) => t.id)),
    ['t1', 't2', 't4'],
  );

  // «Только в работе» отсекает завершённое и работает вместе с любым видом
  const withDone = [{ id: 'c', name: 'x', tasks: [
    { id: 'open', assignee_id: '7' },
    { id: 'done', assignee_id: '7', closed_at: '2026-09-01T10:00:00Z' },
  ] }];
  assert.equal(countMatching(withDone, { userId: '7', mode: 'doing' }), 2);
  assert.equal(countMatching(withDone, { userId: '7', mode: 'doing', inWorkOnly: true }), 1);
  assert.equal(countMatching(withDone, { userId: '7', mode: 'off', inWorkOnly: true }), 1, 'работает и без выбранного вида');
  assert.equal(filterActive({ mode: 'off', inWorkOnly: true }), true, '«только в работе» — тоже фильтр');

  // Постановщик работает независимо от исполнителя: всё, что человек раздал
  assert.deepEqual(
    filterBoard(columns, { userId: '7', mode: 'off', creatorId: '9' }).flatMap((c) => c.tasks.map((t) => t.id)),
    ['t1', 't3'],
  );
  // ...и сужает выбор вместе с режимом, а не вместо него
  assert.deepEqual(
    filterBoard(columns, me('doing', '9')).flatMap((c) => c.tasks.map((t) => t.id)),
    ['t1'],
  );

  // список: пустые колонки не показываем; доска: колонки остаются, иначе бросать некуда
  assert.deepEqual(filterBoard(columns, me('doing')).map((c) => c.id), ['c1', 'c3']);
  assert.deepEqual(filterBoard(columns, me('doing'), true).map((c) => c.id), ['c1', 'c2', 'c3']);

  assert.equal(countMatching(columns, me('doing')), 2);
  assert.equal(countMatching(columns, me('delegated')), 2);
  assert.equal(countMatching(columns, me('both')), 3, 'задача, где я и постановщик, и исполнитель, — одна');
  assert.equal(countMatching(columns, { userId: '42', mode: 'both' }), 0, 'чужой человек не находит своих');
  // id приходят и строкой, и числом; задача без исполнителя ничья
  assert.equal(countMatching([{ id: 'c', name: 'x', tasks: [{ id: 't', assignee_id: 7 }] }], me('doing')), 1);
  assert.equal(countMatching([{ id: 'c', name: 'x', tasks: [{ id: 't', assignee_id: null }] }], me('doing')), 0);
  assert.equal(countMatching([{ id: 'c', name: 'x', tasks: [{ id: 't', created_by: null }] }], me('delegated')), 0);

  assert.equal(filterActive({ mode: 'off' }), false);
  assert.equal(filterActive({ mode: 'off', creatorId: '9' }), true, 'выбранный постановщик — тоже фильтр');
  assert.equal(filterActive({ mode: 'delegated' }), true);

  // перенос при фильтре: индекс среди видимых → настоящее место в полной колонке
  const full = [
    { id: 'a', assignee_id: '9' },
    { id: 'b', assignee_id: '7' },
    { id: 'c', assignee_id: '9' },
    { id: 'd', assignee_id: '7' },
  ];
  const opts = { userId: '7', mode: 'doing' };
  assert.equal(realPosition(full, opts, 0), 1, 'выше своей первой — на её место');
  assert.equal(realPosition(full, opts, 1), 3, 'между своими — на место второй своей, а не в начало');
  assert.equal(realPosition(full, opts, 2), 4, 'ниже последней своей — в конец колонки');
  assert.equal(realPosition([], opts, 0), 0, 'пустая колонка');
  assert.equal(realPosition([{ id: 'x', assignee_id: '9' }], opts, 0), 1, 'видимых нет — в конец');
});

test('личный порядок меню: переставили, спрятали, пережили обновление системы', async () => {
  const { applyOrder, applyHidden, isHidden, moveItem, toggleHidden, PROTECTED } = await load('lib/menu-order.ts');
  const items = ['focus', 'calendar', 'projects', 'chat', 'radar', 'settings'].map((section) => ({ section }));
  const keys = (list) => list.map((i) => i.section);

  // без настройки — исходный порядок
  assert.deepEqual(keys(applyOrder(items)), ['focus', 'calendar', 'projects', 'chat', 'radar', 'settings']);

  // человек поставил переписку первой
  const prefs = { order: ['chat', 'projects', 'focus'] };
  assert.deepEqual(
    keys(applyOrder(items, prefs)),
    ['chat', 'projects', 'focus', 'calendar', 'radar', 'settings'],
    'разделы, которых нет в сохранённом порядке, встают в конец, а не пропадают',
  );

  // в настройке остался раздел, которого больше нет в системе
  assert.deepEqual(
    keys(applyOrder(items, { order: ['inbox', 'chat'] })),
    ['chat', 'focus', 'calendar', 'projects', 'radar', 'settings'],
    'исчезнувший раздел не ломает список',
  );

  // скрытие
  const hiddenPrefs = { hidden: ['radar'] };
  assert.deepEqual(keys(applyHidden(items, hiddenPrefs)), ['focus', 'calendar', 'projects', 'chat', 'settings']);
  assert.equal(isHidden('radar', hiddenPrefs), true);
  assert.equal(isHidden('chat', hiddenPrefs), false);

  // системный раздел спрятать нельзя — иначе из интерфейса не выбраться
  assert.deepEqual(PROTECTED, ['settings']);
  assert.deepEqual(toggleHidden([], 'settings'), []);
  assert.deepEqual(keys(applyHidden(items, { hidden: ['settings'] })).includes('settings'), true);

  // перестановка возвращает ПОЛНЫЙ порядок: сохранять «дельту» нельзя
  assert.deepEqual(moveItem(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 'a', 2), ['b', 'c', 'a']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 'a', 99), ['b', 'c', 'a'], 'за пределы списка не уезжает');
  assert.deepEqual(moveItem(['a', 'b'], 'x', 0), ['a', 'b'], 'неизвестный пункт ничего не двигает');

  assert.deepEqual(toggleHidden(['radar'], 'radar'), [], 'повторное нажатие возвращает раздел');
});

// ── свёрнутый созвон ──────────────────────────────────────────────────────────
test('в свёрнутом окне видно того, кто говорит', async () => {
  const { miniOrder, initials, loudest, miniNote, callTime } = await load('lib/call-mini.ts');
  const p = (id, over = {}) => ({ id, name: id, hasVideo: false, isSelf: false, ...over });

  const people = [p('me', { isSelf: true, hasVideo: true }), p('a'), p('b', { hasVideo: true }), p('ai', { isAi: true })];
  // говорящий впереди всех, своё лицо — последним: место тратится на собеседников
  assert.deepEqual(miniOrder(people, 'a').map((x) => x.id), ['a', 'b', 'ai', 'me']);
  // без говорящего вперёд выходит тот, у кого включена камера
  assert.deepEqual(miniOrder(people, null).map((x) => x.id), ['b', 'a', 'ai', 'me']);
  // «говорю я» окно не переворачивает: смотреть на себя незачем
  assert.deepEqual(miniOrder(people, 'me')[0].id, 'b');
  assert.equal(miniOrder(people, null, 2).length, 2, 'больше плиток, чем влезает, не отдаём');
  assert.equal(miniOrder([p('one')], null).length, 1);

  assert.equal(initials('Сергей Попович'), 'СП');
  assert.equal(initials('Борис'), 'Б');
  assert.equal(initials('Иван Петров (гость)'), 'ИП', 'пометка в скобках в инициалы не идёт');
  assert.equal(initials('  '), '?', 'пустое имя не должно рисовать пустой кружок');

  // порог отсекает шум, иначе «говорящим» становится вентилятор
  assert.equal(loudest({ a: 0.01, b: 0.02 }, 0.045), null);
  assert.equal(loudest({ a: 0.01, b: 0.2 }, 0.045), 'b');
  // прежний говорящий держится на стыке фраз: иначе плитки мигают
  assert.equal(loudest({ a: 0.19, b: 0.2 }, 0.045, 'a'), 'a');
  assert.equal(loudest({ a: 0.05, b: 0.3 }, 0.045, 'a'), 'b', 'заметно громче — переключаемся');
  assert.equal(loudest({ a: 0.01 }, 0.045, 'a'), null, 'замолчавший говорящим не остаётся');

  assert.equal(miniNote(1, false), 'вы одни');
  assert.equal(miniNote(3, true), 'на связи: 3 · идёт запись');

  // часы на кнопке возврата: убранный созвон только ими и виден
  assert.equal(callTime(0), '0:00');
  assert.equal(callTime(64), '1:04');
  assert.equal(callTime(3600 + 7 * 60 + 4), '1:07:04');
  assert.equal(callTime(-5), '0:00', 'часы не идут назад даже при кривом времени системы');
});

// ── потоки собеседников ───────────────────────────────────────────────────────
test('новый показ экрана вытесняет прежний показ того же человека', async () => {
  const { mergeTrack, currentScreen } = await load('lib/call-mini.ts');
  const t = (consumerId, userId, over = {}) => ({ consumerId, userId, kind: 'video', screen: false, ...over });

  // тот же поток пришёл дважды (пауза и возврат) — в списке остаётся один
  assert.deepEqual(mergeTrack([t('c1', 'u1')], t('c1', 'u1')).map((x) => x.consumerId), ['c1']);

  // ГЛАВНОЕ: второй показ экрана того же человека убирает застрявший первый,
  // иначе на сцену попадала мёртвая дорожка и все видели чёрный прямоугольник
  const after = mergeTrack(
    [t('cam', 'u1'), t('scr1', 'u1', { screen: true }), t('scr9', 'u2', { screen: true })],
    t('scr2', 'u1', { screen: true }),
  );
  assert.deepEqual(after.map((x) => x.consumerId), ['cam', 'scr9', 'scr2']);
  assert.equal(currentScreen(after).consumerId, 'scr2', 'на сцене самый свежий показ');

  // камеру показ экрана не трогает: это разные дорожки одного человека
  const withCam = mergeTrack(after, t('cam2', 'u1'));
  assert.equal(withCam.filter((x) => x.userId === 'u1' && !x.screen).length, 2);

  assert.equal(currentScreen([t('c1', 'u1'), { ...t('a', 'u2'), kind: 'audio', screen: true }]), null,
    'звук показом экрана не считается');
});

// ── вложения в переписке ──────────────────────────────────────────────────────
test('скриншот из буфера получает имя с датой, картинка узнаётся по расширению', async () => {
  const { screenshotName, isAnonymousClipboardName, isImageName, isPlayableName, humanSize } = await load('lib/attachments.ts');

  assert.equal(screenshotName(new Date(2026, 8, 2, 14, 33, 7), 'image/png'), 'Снимок 2026-09-02 14-33-07.png');
  assert.equal(screenshotName(new Date(2026, 0, 5, 9, 4, 1), 'image/jpeg'), 'Снимок 2026-01-05 09-04-01.jpg');
  assert.equal(screenshotName(new Date(2026, 0, 5, 9, 4, 1), 'image/непонятно').endsWith('.png'), true);

  // переименовываем только безымянное из буфера
  assert.equal(isAnonymousClipboardName('image.png'), true);
  assert.equal(isAnonymousClipboardName(''), true);
  assert.equal(isAnonymousClipboardName(null), true);
  assert.equal(isAnonymousClipboardName('смета за август.pdf'), false);
  assert.equal(isAnonymousClipboardName('Снимок экрана 2026-09-01.png'), false, 'своё имя не трогаем');

  assert.equal(isImageName('a.PNG'), true);
  // клипы играют в ленте, документы скачиваются: webm двусмыслен, и голосовое
  // отличается говорящим именем — ошибиться в сторону видео безопаснее (оно со звуком)
  assert.equal(isPlayableName('Голосовое 03.09.2026.webm'), 'audio');
  assert.equal(isPlayableName('Запись экрана 03.09.2026.webm'), 'video');
  assert.equal(isPlayableName('отчёт.pdf'), null);
  assert.equal(isPlayableName('разговор.mp3'), 'audio');
  assert.equal(isPlayableName('демо.mp4'), 'video');
  assert.equal(isImageName('отчёт.pdf'), false);
  assert.equal(isImageName('без-расширения'), false);

  assert.equal(humanSize(900), '900 Б');
  assert.equal(humanSize(348 * 1024), '348 КБ');
  assert.equal(humanSize(3 * 1024 * 1024), '3.0 МБ');
});

// ── текст сообщения ───────────────────────────────────────────────────────────
test('разбор сообщения: упоминания, ссылки, склейка подряд идущих', async () => {
  const { splitMessage, dayLabel, sameGroup } = await load('lib/chat-text.ts');

  const kinds = (t) => splitMessage(t).map((p) => `${p.kind}:${p.value}`);
  assert.deepEqual(kinds('@Сергей Попович глянь'), ['mention:@Сергей Попович', 'text: глянь']);
  assert.deepEqual(kinds('@Сергей глянь'), ['mention:@Сергей', 'text: глянь'], 'вторым словом со строчной имя не продолжается');
  assert.deepEqual(kinds('см. https://teamsmrt.com/x.'), ['text:см. ', 'link:https://teamsmrt.com/x', 'text:.'],
    'точка в конце принадлежит фразе, а не адресу');
  assert.deepEqual(kinds('без ничего'), ['text:без ничего']);
  assert.deepEqual(kinds(''), []);
  assert.deepEqual(kinds('почта a@b.ru'), ['text:почта a@b.ru'], 'адрес почты упоминанием не считается');

  // Ссылку вставляют как придётся: со схемой, с www и просто доменом. Кликается всё.
  assert.deepEqual(kinds('открой teamsmrt.com/projects/130'), ['text:открой ', 'link:teamsmrt.com/projects/130']);
  assert.deepEqual(kinds('www.example.com'), ['link:www.example.com']);
  // ...но голый домен без пути ссылкой не считается — иначе ими станут «т.д.» и «5.5»
  assert.deepEqual(kinds('и т.д. в 5.5 раза'), ['text:и т.д. в 5.5 раза']);

  const { hrefOf } = await load('lib/chat-text.ts');
  assert.equal(hrefOf('https://a.ru/x'), 'https://a.ru/x');
  // без схемы href считается адресом ВНУТРИ приложения — дописываем протокол
  assert.equal(hrefOf('teamsmrt.com/x'), 'https://teamsmrt.com/x');

  // #1588: «Скопировать ссылку» — все адреса сообщения, без повторов, со схемой
  const { linksIn } = await load('lib/chat-text.ts');
  assert.deepEqual(linksIn('смотри [макет](https://figma.com/f/1) и qevo.one/tasks, ещё https://figma.com/f/1.'),
    ['https://figma.com/f/1', 'https://qevo.one/tasks']);
  assert.deepEqual(linksIn('без ссылок, т.д.'), []);

  const now = new Date(2026, 8, 2, 12, 0);
  assert.equal(dayLabel(new Date(2026, 8, 2, 9, 0).toISOString(), now), 'Сегодня');
  assert.equal(dayLabel(new Date(2026, 8, 1, 9, 0).toISOString(), now), 'Вчера');
  assert.equal(dayLabel(new Date(2026, 7, 20, 9, 0).toISOString(), now), '20 августа');

  const at = (h, m) => new Date(2026, 8, 2, h, m).toISOString();
  assert.equal(sameGroup({ author_id: 1, created_at: at(10, 0) }, { author_id: 1, created_at: at(10, 5) }), true);
  assert.equal(sameGroup({ author_id: 1, created_at: at(10, 0) }, { author_id: 1, created_at: at(10, 30) }), false, 'через полчаса — другой заход');
  assert.equal(sameGroup({ author_id: 1, created_at: at(10, 0) }, { author_id: 2, created_at: at(10, 1) }), false);
  assert.equal(sameGroup({ author_id: 1, is_ai: true, created_at: at(10, 0) }, { author_id: 1, created_at: at(10, 1) }), false,
    'ответ ИИ с сообщением человека не склеивается, даже если автор записан тот же');
  assert.equal(sameGroup(undefined, { author_id: 1, created_at: at(10, 0) }), false);
});

// ── упоминания в задаче ───────────────────────────────────────────────────────
test('подсказка «@» ставит вперёд участников задачи и подписывает их роли', async () => {
  const { orderMentions, roleOf } = await load('lib/task-mentions.ts');
  const team = [
    { id: 'ai', fullName: 'AI-помощник', hint: 'знает эту задачу' },
    { id: '1', fullName: 'Аня Посторонняя' },
    { id: '2', fullName: 'Борис Постановщик' },
    { id: '3', fullName: 'Витя Исполнитель' },
    { id: '4', fullName: 'Гриша Соисполнитель' },
    { id: '5', fullName: 'Дима Наблюдатель' },
  ];
  const people = {
    meId: '3', assigneeId: '3', creatorId: '2',
    participants: [{ user_id: '4', role: 'co_assignee' }, { user_id: '5', role: 'watcher' }],
  };

  // пишет ИСПОЛНИТЕЛЬ: помощник, постановщик, соисполнитель, наблюдатель, остальные
  assert.deepEqual(orderMentions(team, people).map((u) => u.id), ['ai', '2', '4', '5', '1']);
  assert.equal(orderMentions(team, people).some((u) => u.id === '3'), false, 'себя звать незачем');
  assert.deepEqual(
    orderMentions(team, people).map((u) => u.hint),
    ['знает эту задачу', 'Постановщик', 'Соисполнитель', 'Наблюдатель', undefined],
  );

  // пишет ПОСТАНОВЩИК: первым исполнитель
  const asCreator = { ...people, meId: '2' };
  assert.deepEqual(orderMentions(team, asCreator).map((u) => u.id), ['ai', '3', '4', '5', '1']);

  // человек со стороны: сначала исполнитель, потом постановщик
  const asOutsider = { ...people, meId: '1' };
  assert.deepEqual(orderMentions(team, asOutsider).map((u) => u.id), ['ai', '3', '2', '4', '5']);

  assert.equal(roleOf('3', people), 'assignee');
  assert.equal(roleOf('5', people), 'watcher');
  assert.equal(roleOf('1', people), null);

  // задача без исполнителя и без участников — список не должен разваливаться
  const bare = orderMentions(team, { meId: '1' });
  assert.deepEqual(bare.map((u) => u.id), ['ai', '2', '3', '4', '5']);
});

// ── напоминания о сообщениях ──────────────────────────────────────────────────
test('«напомнить мне»: вечер не предлагается ночью, подписи по-человечески', async () => {
  const { remindOptions, remindLabel } = await load('lib/remind-times.ts');

  const day = new Date(2026, 8, 3, 10, 0);   // утро рабочего дня
  const keys = remindOptions(day).map((o) => o.key);
  assert.deepEqual(keys, ['hour', 'evening', 'tomorrow', 'week']);

  // в 23:40 «сегодня вечером» означало бы «через двадцать минут» — вариант убираем
  const night = new Date(2026, 8, 3, 23, 40);
  assert.deepEqual(remindOptions(night).map((o) => o.key), ['hour', 'tomorrow', 'week']);
  const tomorrow = remindOptions(night).find((o) => o.key === 'tomorrow');
  assert.equal(tomorrow.at.getDate(), 4, 'завтра — это следующий день, а не сегодня');
  assert.equal(tomorrow.at.getHours(), 9);

  // все варианты строго в будущем: сервер прошедшее время не примет
  for (const o of remindOptions(day)) assert.equal(o.at.getTime() > day.getTime(), true, o.key);

  assert.equal(remindLabel(new Date(2026, 8, 3, 18, 0), day), 'сегодня в 18:00');
  assert.equal(remindLabel(new Date(2026, 8, 4, 9, 0), day), 'завтра в 09:00');
  assert.equal(remindLabel(new Date(2026, 8, 10, 9, 0), day), '10 сентября в 09:00');
});

// ── реестр задач ──────────────────────────────────────────────────────────────
test('реестр: пустые фильтры не уезжают в запрос, страницы не теряют края', async () => {
  const m = await load('lib/task-registry-view.ts');
  const { registryQuery, pageWindow, rangeLabel, activeFilterCount, endOfTodayIso, EMPTY_FILTERS } = m;

  const now = new Date(2026, 8, 3, 14, 30);

  // сервер отклоняет незнакомые и пустые значения (forbidNonWhitelisted):
  // «priority=» это не «без фильтра», а ответ 400
  const plain = registryQuery(EMPTY_FILTERS, now);
  assert.equal(plain.includes('priority='), false);
  assert.equal(plain.includes('projectId='), false);
  assert.equal(plain.includes('due='), false, 'срок «любой» — это отсутствие фильтра');
  assert.equal(plain.includes('sort='), false, 'сортировка по умолчанию не нужна в адресе');
  assert.equal(plain.includes('page='), false, 'первая страница — не параметр');
  // Без хвоста в адресе — мои задачи (заказчик, #1570, 16.10); все задачи компании — /tasks/all.
  assert.equal(plain.includes('scope=all'), true, 'пустые фильтры — все задачи, роли сужают');
  assert.equal(m.toScope(undefined), 'doing,delegated,helping,watching', '/tasks без хвоста — мои задачи');
  assert.equal(m.toScope('all'), 'all', '/tasks/all — все задачи компании');
  assert.equal(m.toScope('doing'), 'doing', 'у роли хвост свой');
  assert.equal(m.toScope('mine'), 'doing', 'старая ссылка живёт');
  assert.equal(plain.includes('dayEnd='), true, 'без границы суток «просрочено» считается по серверу');

  const full = registryQuery({
    ...EMPTY_FILTERS, scope: 'delegated', q: '  макет  ', projectId: '12',
    assigneeId: 'none', priority: 'high', due: 'overdue', sort: 'project', inWork: false, page: 3,
  }, now);
  const q = new URLSearchParams(full);
  assert.equal(q.get('scope'), 'delegated');
  assert.equal(q.get('q'), 'макет', 'поиск обрезается по краям');
  assert.equal(q.get('assigneeId'), 'none');
  assert.equal(q.get('closed'), '1', 'сняли «В работе» — просим у сервера всё, включая архив');
  assert.equal(q.get('page'), '3');

  // граница суток — конец дня у ЧЕЛОВЕКА, а не «сейчас»
  const end = new Date(endOfTodayIso(now));
  assert.equal(end.getHours(), 23);
  assert.equal(end.getDate(), 3);

  assert.equal(activeFilterCount(EMPTY_FILTERS), 0, 'срез фильтром не считается');
  assert.equal(activeFilterCount({ ...EMPTY_FILTERS, q: 'a', inWork: false, due: 'week' }), 3);

  // окно страниц: края доступны всегда, разрыв обозначен нулём
  assert.deepEqual(pageWindow(1, 1), [1]);
  assert.deepEqual(pageWindow(1, 3), [1, 2, 3]);
  assert.deepEqual(pageWindow(5, 9), [1, 0, 4, 5, 6, 0, 9]);
  assert.deepEqual(pageWindow(2, 9), [1, 2, 3, 0, 9], 'рядом с началом разрыв не нужен');
  assert.deepEqual(pageWindow(9, 9), [1, 0, 8, 9]);

  assert.equal(rangeLabel(1, 50, 137), '1–50 из 137');
  assert.equal(rangeLabel(3, 50, 137), '101–137 из 137', 'последняя страница не врёт про 150');
  assert.equal(rangeLabel(1, 50, 0), 'ничего не найдено');
});

// ── напоминания секретаря ─────────────────────────────────────────────────────
test('напоминания: группы без пустых, превью не из сводки, красным — только горящее', async () => {
  const { groupPings, pingPreview, urgentPings } = await load('lib/pings-view.ts');

  const items = [
    { id: '1', kind: 'due_soon', text: 'Срок через 1 день: «Задача на Сергея»' },
    { id: '2', kind: 'digest', text: 'Сводка дня:\n• одно\n• два' },
    { id: '3', kind: 'overdue', text: 'Срок прошёл 12 ч назад: «Голосовой поиск»' },
    { id: '4', kind: 'stuck_review', text: 'Висит на проверке третий день' },
  ];

  const groups = groupPings(items);
  assert.deepEqual(groups.map((g) => g.title), ['Сводка', 'Просрочено', 'Зависло на проверке', 'Скоро срок']);
  for (const g of groups) assert.equal(g.items.length > 0, true, `пустая группа ${g.title}`);

  // новый вид с сервера не должен пропадать с экрана молча
  const withNew = groupPings([...items, { id: '5', kind: 'whatever_new', text: 'Новый повод' }]);
  assert.equal(withNew[withNew.length - 1].title, 'Прочее');
  assert.equal(withNew[withNew.length - 1].items[0].id, '5');

  // сводка многострочная: в одну строку от неё остаётся обрывок — берём дело
  assert.equal(pingPreview(items).startsWith('Срок через 1 день'), true);
  // если кроме сводки ничего нет, показываем её, схлопнув переносы
  assert.equal(pingPreview([items[1]]).includes('\n'), false);
  // длинный текст обрезается с многоточием, а не рвёт строку
  const long = pingPreview([{ id: '9', kind: 'overdue', text: 'я'.repeat(300) }], 20);
  assert.equal(long.length, 20);
  assert.equal(long.endsWith('…'), true);

  // красным горит просроченное и зависшее, сводка и «скоро срок» — нет
  assert.equal(urgentPings(items), 2);
  assert.equal(urgentPings([items[1], items[0]]), 0);
  assert.equal(pingPreview([]), '', 'пустой список не роняет строку');
});

// ── мигание вкладки ───────────────────────────────────────────────────────────
test('вкладка мигает только о новом и называет самое весомое', async () => {
  const { tabAlertMessage } = await load('lib/tab-alert.ts');

  // первый замер молчит: иначе вкладка мигала бы при каждом открытии приложения
  assert.equal(tabAlertMessage(null, { tasks: 3, chats: 5 }), null);

  const was = { tasks: 1, news: 0, calendar: 0, decide: 0, chats: 2 };
  assert.equal(tabAlertMessage(was, { ...was, tasks: 2 }), 'Новое в задачах');
  assert.equal(tabAlertMessage(was, { ...was, chats: 3 }), 'Новое сообщение');
  assert.equal(tabAlertMessage(was, { ...was, news: 1 }), 'Новое объявление');
  assert.equal(tabAlertMessage(was, { ...was, calendar: 1 }), 'Приглашение на встречу');

  // выросло два счётчика сразу — называем то, что требует действия
  assert.equal(tabAlertMessage(was, { ...was, tasks: 2, chats: 9 }), 'Новое в задачах');
  assert.equal(tabAlertMessage(was, { ...was, decide: 1, news: 1 }), 'Ждёт вашего решения');

  // разобрал накопившееся — это не повод мигать
  assert.equal(tabAlertMessage(was, { ...was, tasks: 0, chats: 0 }), null);
  assert.equal(tabAlertMessage(was, was), null);
});

test('память о доске: сутки, своя организация, «Все проекты» забывают', async () => {
  /*
    Кук в node нет, поэтому подменяем `document.cookie` простейшей заглушкой: она
    хранит значение и уважает `max-age=0`. Проверяем не браузер, а наши правила —
    привязку к организации и забывание по просьбе человека.
  */
  let jar = '';
  globalThis.document = {
    get cookie() { return jar; },
    set cookie(v) {
      const [pair, ...attrs] = v.split('; ');
      const dead = attrs.some((a) => a.toLowerCase() === 'max-age=0');
      const name = pair.split('=')[0];
      const rest = jar.split('; ').filter((c) => c && !c.startsWith(`${name}=`));
      jar = dead ? rest.join('; ') : [...rest, pair].join('; ');
    },
  };

  const { rememberProject, lastProject, forgetProject } = await load('lib/last-project.ts');

  // пусто — возвращать некуда
  assert.equal(lastProject('7'), null);

  rememberProject('7', '130');
  assert.equal(lastProject('7'), '130');
  // чужая организация: вернуть человека в чужой проект хуже, чем не вернуть никуда
  assert.equal(lastProject('8'), null);
  // без организации или без проекта не запоминаем вовсе
  rememberProject(undefined, '131');
  rememberProject('7', null);
  assert.equal(lastProject('7'), '130');

  // «Все проекты» — человек попросил список
  forgetProject();
  assert.equal(lastProject('7'), null);
});

test('цитата внутри сообщения: находится сквозь переносы, не находится целиком и не выдумывается', async () => {
  const { findFragment } = await load('lib/quote-mark.ts');

  const text = ['Первый абзац про сроки.', 'Второй абзац  про бюджет и людей.', 'Третий.'].join('\n');
  // обычный кусок
  assert.deepEqual(findFragment(text, 'абзац про бюджет'), { start: 31, end: 48 });
  // цитата с одинарным пробелом, в тексте — двойной: пробелы не мешают
  assert.deepEqual(findFragment(text, 'Второй абзац про бюджет'), { start: 24, end: 48 });
  // цитата, пересекающая перенос строки
  assert.ok(findFragment(text, 'сроки. Второй'));
  // регистр не важен: человек мог править цитату
  assert.ok(findFragment(text, 'ПЕРВЫЙ АБЗАЦ'));
  // цитата равна всему сообщению — сообщение и так подсвечено, второй слой не нужен
  assert.equal(findFragment(text, text), null);
  // чужой текст и пустая цитата — ничего
  assert.equal(findFragment(text, 'про деньги'), null);
  assert.equal(findFragment(text, '   '), null);
  // спецсимволы в цитате — не регулярка
  assert.ok(findFragment('Цена (руб.) — 100', '(руб.)'));
});

test('мост платформы: режим сборки по умолчанию web, ОС узнаётся по user-agent', async () => {
  const { buildKind, detectOs } = await load('platform/browser.ts');
  // вне Vite окружения нет — режим web, а не падение
  assert.equal(buildKind(), 'web');
  assert.equal(detectOs('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/605'), 'ios');
  assert.equal(detectOs('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/141'), 'android');
  assert.equal(detectOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141'), 'desktop');
  assert.equal(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605'), 'desktop');
  assert.equal(detectOs('SomethingElse/1.0'), 'other');
});

test('блокировка приложения: политика читается с запасом, «пора запирать» считается по минутам', async () => {
  const { readLockPolicy, shouldLock, DEFAULT_LOCK_POLICY } = await load('lib/app-lock.ts');
  const mem = (v) => ({ getItem: () => v });
  assert.equal(readLockPolicy(mem(null)), DEFAULT_LOCK_POLICY);
  assert.equal(readLockPolicy(mem('мусор')), DEFAULT_LOCK_POLICY);
  assert.equal(readLockPolicy(mem('off')), 'off');
  const now = 10 * 60_000;
  assert.equal(shouldLock('off', 0, now), false);
  assert.equal(shouldLock('5', null, now), false);           // в фон не уходили
  assert.equal(shouldLock('immediately', now - 1, now), true);
  assert.equal(shouldLock('5', now - 4 * 60_000, now), false); // четыре минуты — рано
  assert.equal(shouldLock('5', now - 5 * 60_000, now), true);
  assert.equal(shouldLock('15', now - 5 * 60_000, now), false);
});

test('конфиг оболочки: сравнение версий, вердикт об обновлении, политика организации не мягче своей', async () => {
  const { compareVersions, updateVerdict, effectiveLockPolicy, isFormerApp } = await load('lib/mobile-config.ts');
  assert.equal(isFormerApp('team.anthill.app'), true); // #5667: прежнее имя пакета
  assert.equal(isFormerApp('one.qevo.app'), false);
  assert.equal(isFormerApp(null), false);
  assert.ok(compareVersions('1.2.0', '1.10.0') < 0);   // по числам, а не по строкам
  assert.equal(compareVersions('1.0 (3)', '1.0'), 3);  // сборка в скобках — тоже число
  assert.equal(compareVersions('', '1.0') < 0, true);
  const rel = { latestNative: '1.4.0', minimumNative: '1.2.0', apkUrl: 'u', sha256: 's', force: true };
  assert.equal(updateVerdict('1.4.0', rel), 'none');
  assert.equal(updateVerdict('1.3.0', rel), 'available');
  assert.equal(updateVerdict('1.1.9', rel), 'required');
  assert.equal(updateVerdict('1.1.9', { ...rel, force: false }), 'available'); // без force не запираем
  assert.equal(updateVerdict(null, rel), 'none');
  assert.equal(updateVerdict('1.0', null), 'none');
  assert.equal(effectiveLockPolicy('15', '5'), '5');
  assert.equal(effectiveLockPolicy('1', '5'), '1');
  assert.equal(effectiveLockPolicy('off', 'immediately'), 'immediately');
  assert.equal(effectiveLockPolicy('5', undefined), '5');
});

test('теги: пока не подтвердили — задача не создаётся, «без тегов» подтверждают отдельно', async () => {
  const { tagsReady, confirmTags, pendingTagCount, EMPTY_TAGS } = await load('lib/tags.ts');
  const on = { aiTagging: true, requireConfirmation: true, whoCanCreate: 'all' };
  assert.equal(tagsReady(on, EMPTY_TAGS), false);
  assert.equal(tagsReady(on, { ...EMPTY_TAGS, tagIds: ['1'] }), false);          // выбрали, но не подтвердили
  assert.equal(tagsReady(on, { ...EMPTY_TAGS, tagIds: ['1'], confirmed: true }), true);
  assert.equal(tagsReady(on, { ...EMPTY_TAGS, confirmedWithoutTags: true }), true);
  // Организация выключила разметку — ничего подтверждать не нужно.
  assert.equal(tagsReady({ ...on, aiTagging: false }, EMPTY_TAGS), true);
  assert.equal(tagsReady(null, EMPTY_TAGS), true);

  // «Подтвердить у всех»: пустой набор превращается именно в «без тегов», а не в «подтверждено».
  assert.deepEqual(confirmTags({ ...EMPTY_TAGS, tagIds: ['2'] }), { tagIds: ['2'], suggested: [], confirmed: true, confirmedWithoutTags: false });
  assert.deepEqual(confirmTags(EMPTY_TAGS), { tagIds: [], suggested: [], confirmed: false, confirmedWithoutTags: true });

  // Сколько задач пакета ещё ждут подтверждения — это число видно на кнопке.
  assert.equal(pendingTagCount(on, [EMPTY_TAGS, { ...EMPTY_TAGS, confirmedWithoutTags: true }]), 1);
  assert.equal(pendingTagCount({ ...on, requireConfirmation: false }, [EMPTY_TAGS, EMPTY_TAGS]), 0);
});

test('сортировка реестра по заголовку: А→Я, Я→А, обычный порядок', async () => {
  const { nextSortState, sortMark, EMPTY_FILTERS, registryQuery } = await load('lib/task-registry-view.ts');
  let cur = { sort: EMPTY_FILTERS.sort, dir: EMPTY_FILTERS.dir };
  cur = nextSortState(cur, 'title');
  assert.deepEqual(cur, { sort: 'title', dir: 'asc' });
  assert.equal(sortMark(cur, 'title'), 'asc');
  assert.equal(sortMark(cur, 'project'), null);        // чужой столбец стрелку не рисует
  cur = nextSortState(cur, 'title');
  assert.deepEqual(cur, { sort: 'title', dir: 'desc' });
  cur = nextSortState(cur, 'title');
  assert.deepEqual(cur, { sort: EMPTY_FILTERS.sort, dir: 'asc' });  // третий клик — как было
  // Нажали по другому столбцу — начинаем с А→Я, а не продолжаем чужое направление.
  cur = nextSortState({ sort: 'title', dir: 'desc' }, 'project');
  assert.deepEqual(cur, { sort: 'project', dir: 'asc' });
  // Направление уезжает на сервер только когда оно не обычное.
  const q = (f) => registryQuery({ ...EMPTY_FILTERS, ...f }, new Date('2026-09-23T10:00:00'));
  assert.ok(!q({}).includes('dir='));
  assert.ok(q({ sort: 'title', dir: 'desc' }).includes('sort=title'));
  assert.ok(q({ sort: 'title', dir: 'desc' }).includes('dir=desc'));
});

test('предложение обновиться: обязательное всегда, обычное — снова через час после «Позже»', async () => {
  const { shouldOfferUpdate, UPDATE_SNOOZE_MS } = await load('lib/mobile-config.ts');
  const rel = { latestNative: '1.9', minimumNative: '1.0', apkUrl: 'u', sha256: 's', force: false };
  const now = 1_000_000;
  const snoozed = now + UPDATE_SNOOZE_MS;
  assert.equal(shouldOfferUpdate('available', rel, null, now), true);                        // не откладывали (или новый запуск)
  assert.equal(shouldOfferUpdate('available', rel, snoozed, now + 1), false);                // только что нажал «Позже»
  assert.equal(shouldOfferUpdate('available', rel, snoozed, now + UPDATE_SNOOZE_MS), true);  // прошёл час
  assert.equal(shouldOfferUpdate('required', rel, snoozed, now), true);                      // без обязательного не работает
  assert.equal(shouldOfferUpdate('none', rel, null, now), false);
  assert.equal(shouldOfferUpdate('available', null, null, now), false);                      // сервер не сказал о выпуске
});

test('черновики чатов: свои у каждого чата, пустой стирает, старые вытесняются', async () => {
  const { readDraft, writeDraft, clearDraft } = await load('lib/chat-drafts.ts');
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  writeDraft('chat:1', 'привет', storage);
  writeDraft('task:7', 'готово', storage);
  assert.equal(readDraft('chat:1', storage), 'привет');
  assert.equal(readDraft('task:7', storage), 'готово');
  assert.equal(readDraft('chat:2', storage), '');
  writeDraft('chat:1', '   ', storage);           // пустой = стереть
  assert.equal(readDraft('chat:1', storage), '');
  clearDraft('task:7', storage);
  assert.equal(readDraft('task:7', storage), '');
  for (let i = 0; i < 60; i++) writeDraft(`chat:${i}`, `текст ${i}`, storage);
  assert.equal(readDraft('chat:0', storage), '');   // вытеснен: держим 50
  assert.equal(readDraft('chat:59', storage), 'текст 59');
  // битое хранилище — не падение, а пустой черновик
  const broken = { getItem: () => '{oops', setItem: () => undefined };
  assert.equal(readDraft('chat:1', broken), '');
});

test('роутер: ветка чата — своим путём /chat/:id/thread/:root', async () => {
  const { parsePath, buildPath } = await load('lib/router.ts');
  assert.deepEqual(parsePath('/chat/88/thread/1234'), { section: 'chat', chatId: '88', threadId: '1234' });
  assert.equal(buildPath({ section: 'chat', chatId: '88', threadId: '1234' }), '/chat/88/thread/1234');
  assert.deepEqual(parsePath('/chat/88'), { section: 'chat', chatId: '88' });
});

// ── офлайн-очередь (волна 9) ──────────────────────────────────────────────────
test('офлайн-очередь: исход записи — ушла/повторить/провал/конфликт', async () => {
  const { applyOutcome } = await load('lib/offline-queue.ts');
  const q = (id, status = 'pending') => ({ id, method: 'POST', path: '/x', label: id, createdAt: '', status });
  const items = [q('a'), q('b'), q('c')];
  assert.deepEqual(applyOutcome(items, 'b', { kind: 'sent' }).map((c) => c.id), ['a', 'c'], 'ушла — вычёркиваем');
  assert.equal(applyOutcome(items, 'b', { kind: 'retry' }), items, 'нет сети — ничего не трогаем');
  const failed = applyOutcome(items, 'b', { kind: 'failed', error: 'Нет прав' });
  assert.equal(failed[1].status, 'failed');
  assert.equal(failed[1].error, 'Нет прав');
  assert.equal(failed[0].status, 'pending', 'соседей не задело');
  const conflict = applyOutcome(items, 'c', { kind: 'conflict', error: 'Уже изменили', current: { version: 7 }, fields: ['title'] });
  assert.equal(conflict[2].status, 'conflict');
  assert.deepEqual(conflict[2].conflict, { current: { version: 7 }, fields: ['title'] });
});

test('офлайн-очередь: сводка и текст полосы — склонения и приоритет', async () => {
  const { summarize, queueBanner } = await load('lib/offline-queue.ts');
  const q = (id, status) => ({ id, method: 'POST', path: '/x', label: id, createdAt: '', status });
  const s = summarize([q('1', 'pending'), q('2', 'pending'), q('3', 'failed'), q('4', 'conflict')]);
  assert.deepEqual(s, { pending: 2, failed: 1, conflict: 1, total: 4 });
  assert.equal(queueBanner(true, summarize([])), null, 'нечего показывать — полосы нет');
  assert.equal(queueBanner(false, summarize([])), 'Нет сети · изменения сохранятся и отправятся позже');
  assert.equal(queueBanner(false, summarize([q('1', 'pending')])), 'Нет сети · 1 изменение ожидает отправки');
  assert.equal(queueBanner(false, summarize([q('1', 'pending'), q('2', 'pending')])), 'Нет сети · 2 изменения ожидают отправки');
  const five = Array.from({ length: 5 }, (_, i) => q(String(i), 'pending'));
  assert.equal(queueBanner(false, summarize(five)), 'Нет сети · 5 изменений ожидают отправки');
  const eleven = Array.from({ length: 11 }, (_, i) => q(String(i), 'pending'));
  assert.equal(queueBanner(false, summarize(eleven)), 'Нет сети · 11 изменений ожидают отправки', '11 — не «1 изменение»');
  assert.equal(queueBanner(true, summarize([q('1', 'pending')])), 'Отправляем 1 изменение…');
  // конфликт важнее провала, провал важнее отправки: сначала то, что требует человека
  assert.equal(queueBanner(true, s), 'Есть изменения, столкнувшиеся с чужими: 1');
  assert.equal(queueBanner(true, summarize([q('1', 'pending'), q('3', 'failed')])), 'Не отправилось: 1');
});

// ── контекст обращения в службу заботы (волна 10) ─────────────────────────────
test('контекст обращения: человеку показывают, что уйдёт, — с оболочкой и устройством', async () => {
  const { describeContext } = await load('lib/support-context.ts');
  assert.deepEqual(
    describeContext({ route: 'projects', entityType: 'task', entityId: '15', browser: 'Chrome 141', os: 'Windows 10/11' }),
    ['раздел: projects', 'задача: 15', 'Chrome 141', 'Windows 10/11'],
  );
  assert.deepEqual(
    describeContext({ platform: 'capacitor', nativeVersion: '1.2 (7)', device: 'Samsung SM-A52 · android 14', os: 'Android', lastError: 'x' }),
    ['приложение 1.2 (7)', 'Samsung SM-A52 · android 14', 'Android', 'последняя ошибка на экране'],
  );
  // сайт в телефоне — без «приложение», но с устройством
  assert.deepEqual(describeContext({ platform: 'mobile-web', device: 'iPhone · Safari 17' }), ['iPhone · Safari 17']);
});

// ── правки по задачам 1349–1374 ────────────────────────────────────────────────
test('меню сообщения не уезжает за нижний край экрана (задача #1365)', async () => {
  const { placePopover } = await load('lib/popover.ts');
  const H = 364; // реакции плюс девять пунктов — обычное меню своего сообщения
  // клик в середине экрана: места сверху хватает — раскрываем вверх, как раньше
  const mid = placePopover({ left: 100, top: 500, bottom: 520 }, H, 1200, 232, 800);
  assert.equal(mid.up, true);
  assert.ok(mid.y - H >= 8, 'верх меню не выше края экрана');
  // клик у самого низа: вниз не помещается — сдвигаем так, чтобы поместилось целиком
  const low = placePopover({ left: 100, top: 300, bottom: 320 }, H, 1200, 232, 560);
  const top = low.up ? low.y - H : low.y;
  assert.ok(top >= 8, `верх ${top} внутри экрана`);
  assert.ok(top + H <= 560 - 8, `низ ${top + H} внутри экрана 560`);
  // короткое меню у верхнего края раскрывается вниз и тоже помещается
  const high = placePopover({ left: 100, top: 20, bottom: 40 }, 120, 1200, 232, 800);
  assert.equal(high.up, false);
  assert.ok(high.y + 120 <= 800 - 8);
  // без высоты окна поведение прежнее — старые вызовы не трогаем
  assert.deepEqual(placePopover({ left: 100, top: 500, bottom: 520 }, H, 1200), { x: 100, y: 494, up: true });
});

test('вставка из буфера достаётся верхнему открытому слою (задача #1367)', async () => {
  const { topmostIsMine } = await load('lib/paste-scope.ts');
  const chat = { id: 'chat' };
  const modal = { id: 'modal' };
  assert.equal(topmostIsMine([], null), true, 'слоёв нет — вставка наша');
  assert.equal(topmostIsMine([chat], chat), true, 'открыт только чат');
  assert.equal(topmostIsMine([chat, modal], chat), false, 'поверх чата окно задачи — молчим');
  assert.equal(topmostIsMine([chat, modal], modal), true, 'окно задачи сверху — вставка его');
  assert.equal(topmostIsMine([modal], null), false, 'наш слой не нашёлся, а чужой открыт');
});

test('вставка в чужое поле ввода не достаётся чату (задача #1367)', async () => {
  const { pasteInForeignField } = await load('lib/paste-scope.ts');
  // подделка DOM: у элемента есть closest и contains — этого правилу достаточно
  const mk = (matches, inside) => ({
    closest: (sel) => (matches ? { sel, mark: 'field' } : null),
    contains: () => inside,
  });
  const chat = { contains: (f) => f?.mark === 'mine' };
  // вставили в описание задачи (поле вне области чата) — не наше
  assert.equal(pasteInForeignField(mk(true, false), chat), true);
  // вставили в подпись к вложению (наше поле) — обрабатываем
  const myField = { closest: () => ({ mark: 'mine' }), contains: () => true };
  assert.equal(pasteInForeignField(myField, chat), false);
  // вставили мимо полей (по ленте) — обрабатываем, так и работает Ctrl+V из любого места
  assert.equal(pasteInForeignField(mk(false, false), chat), false);
  // цели нет вовсе — не мешаем себе работать
  assert.equal(pasteInForeignField(null, chat), false);
});

// ── доска: лента колонок едет за карточкой ────────────────────────────────────
test('лента колонок едет к краю, останавливается у конца и не дёргается', async () => {
  const { edgeScrollStep } = await load('lib/board-dnd.ts');
  // лента шириной 1000 (от 0 до 1000), прокрутить можно на 2000, полоса 100, скорость 20
  const base = { start: 0, end: 1000, scroll: 500, maxScroll: 2000, zone: 100, maxSpeed: 20 };

  // середина — стоим
  assert.equal(edgeScrollStep({ ...base, pointer: 500 }), 0);
  // у правого края — едем вправо, у самого края на полной скорости
  assert.ok(edgeScrollStep({ ...base, pointer: 950 }) > 0);
  assert.equal(edgeScrollStep({ ...base, pointer: 1000 }), 20);
  // ЗА краем (карточку утащили за пределы видимого) — тоже полная скорость
  assert.equal(edgeScrollStep({ ...base, pointer: 1400 }), 20);
  // у левого края — едем влево
  assert.equal(edgeScrollStep({ ...base, pointer: 0 }), -20);
  assert.ok(edgeScrollStep({ ...base, pointer: 50 }) < 0);
  // ближе к границе полосы — медленнее: у крайней колонки нужна точность
  assert.ok(Math.abs(edgeScrollStep({ ...base, pointer: 910 })) < Math.abs(edgeScrollStep({ ...base, pointer: 990 })));

  // доехали до конца — стоим, а не упираемся с ненулевой скоростью
  assert.equal(edgeScrollStep({ ...base, pointer: 1000, scroll: 2000 }), 0);
  assert.equal(edgeScrollStep({ ...base, pointer: 0, scroll: 0 }), 0);
  // последний кадр доводит ровно до края, а не перелетает
  assert.equal(edgeScrollStep({ ...base, pointer: 1000, scroll: 1995 }), 5);
  assert.equal(edgeScrollStep({ ...base, pointer: 0, scroll: 3 }), -3);
  // прокручивать нечего — ленту не трогаем
  assert.equal(edgeScrollStep({ ...base, pointer: 1000, scroll: 0, maxScroll: 0 }), 0);
});

test('своим переносом считаем только карточку и колонку', async () => {
  const { isBoardDrag, TASK_DND, COL_DND } = await load('lib/board-dnd.ts');
  assert.equal(isBoardDrag({ types: [TASK_DND, 'text/plain'] }), true);
  assert.equal(isBoardDrag({ types: [COL_DND] }), true);
  // выделенный на странице текст и файл с рабочего стола лентой не двигают
  assert.equal(isBoardDrag({ types: ['text/plain'] }), false);
  assert.equal(isBoardDrag({ types: ['Files'] }), false);
  assert.equal(isBoardDrag(null), false);
});

// ── приглашения списком ───────────────────────────────────────────────────────
test('почты вынимаются из того, что человек вставил, в любом виде', async () => {
  const { parseEmails } = await load('lib/emails.ts');

  // столбец из таблицы, список через запятую и «Имя <адрес>» — всё это обычная вставка
  assert.deepEqual(parseEmails('petr@company.ru\nolga@company.ru'), ['petr@company.ru', 'olga@company.ru']);
  assert.deepEqual(parseEmails('a@b.ru, c@d.ru;  e@f.ru'), ['a@b.ru', 'c@d.ru', 'e@f.ru']);
  assert.deepEqual(parseEmails('Пётр <petr@company.ru>'), ['petr@company.ru']);

  // повтор и регистр — это один и тот же человек, звать его дважды незачем
  assert.deepEqual(parseEmails('A@B.ru\na@b.ru'), ['a@b.ru']);

  // мусор адресом не считаем
  assert.deepEqual(parseEmails('просто текст без почты'), []);
  assert.deepEqual(parseEmails('петр@почта'), []);
  assert.deepEqual(parseEmails(''), []);
});

test('на аватаре без фото — две буквы: у групп и каналов тоже, а не «#»', async () => {
  const { initialsOf } = await load('lib/initials.ts');
  assert.equal(initialsOf('Boris Chest'), 'BC');
  assert.equal(initialsOf('TEAM PRO'), 'TP');
  assert.equal(initialsOf('Константин'), 'Ко');
  assert.equal(initialsOf('ОТЧЕТЫ'), 'От');
  // предлоги второй буквой не берём
  assert.equal(initialsOf('Группа по разработке СРМ'), 'ГР');
  assert.equal(initialsOf('чат для гостя'), 'ЧГ');
  // знаки в начале слова пропускаем до буквы
  assert.equal(initialsOf('#общий канал'), 'ОК');
  assert.equal(initialsOf('Склад — рабочий'), 'СР');
  assert.equal(initialsOf(''), '?');
  assert.equal(initialsOf(null), '?');
});

test('Enter в чате отправляет, Shift/Ctrl+Enter переносит строку, и после диктовки тоже', async () => {
  const { enterAction } = await load('lib/enter-key.ts');
  const k = (o) => ({ key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...o });
  assert.equal(enterAction(k({})), 'send');
  assert.equal(enterAction(k({ shiftKey: true })), 'newline');
  assert.equal(enterAction(k({ ctrlKey: true })), 'newline');
  assert.equal(enterAction(k({ metaKey: true })), 'newline', 'Cmd+Enter на Mac');
  assert.equal(enterAction(k({ ctrlKey: true, shiftKey: true })), 'newline');
  // голосовой ввод Windows и IME: браузер отдаёт «Process», клавишу видно по code
  assert.equal(enterAction(k({ key: 'Process', keyCode: 229 })), 'send', 'Enter после диктовки — отправить');
  assert.equal(enterAction(k({ key: 'Process', keyCode: 229, code: 'NumpadEnter' })), 'send');
  assert.equal(enterAction(k({ key: 'Process', keyCode: 229, code: 'KeyA' })), null, 'другие клавиши во время диктовки не трогаем');
  assert.equal(enterAction(k({ key: 'a', code: 'KeyA', keyCode: 65 })), null);
  assert.equal(enterAction(k({ altKey: true })), null);
});

test('тишина: свой стикер и упоминание проходят в «Занят», в фокусе и на созвоне — тихо (#5537)', async () => {
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const { isPersonalEvent, quietFor, setStatusQuiet, setQuietSource } = await load('lib/quiet.ts');
  const quiet = (key) => quietFor({ personal: isPersonalEvent(key) });
  setStatusQuiet('personal');
  assert.deepEqual(['sticker.reminder', 'sticker.digest', 'task.mention', 'task.commented'].map(quiet), [false, false, false, true]);
  setStatusQuiet('all'); assert.equal(quiet('sticker.reminder'), true);
  setStatusQuiet('none'); setQuietSource('session', true); assert.equal(quiet('sticker.reminder'), true);
  setQuietSource('session', false); assert.equal(quiet('task.commented'), false);
});

// ── звук, вибрация и движение действий (ТЗ-23) ───────────────────────────────
test('эффекты: задача закрыта — звук, касание и «щелчок» карточки; пачка — один сигнал', async () => {
  const { decide } = await load('lib/feedback-rules.ts');
  const base = {
    prefs: { haptics: true, ai: true, celebration: true, minimal: false },
    soundOn: true, focusSoundOn: true, quiet: false, reducedMotion: false, sinceSame: 99999, sinceSound: 99999, hasEl: true,
  };
  assert.deepEqual(decide('task.completed', base), { sound: 'ui_success', haptic: 'light', motion: 'pop' });
  // пятая задача из пачки через 50 мс: ни звука, ни вибрации — только движение своей карточки
  assert.deepEqual(decide('task.completed', { ...base, sinceSame: 50, sinceSound: 50 }), { motion: 'pop' });
  // разные события подряд: второй звук раньше 300 мс не играет, касание — да
  assert.deepEqual(decide('task.approved', { ...base, sinceSound: 120 }), { haptic: 'success', motion: 'pop' });
  for (const ev of ['task.saved', 'news.published', 'poll.voted', 'action.confirmed', 'warning', 'focus.started']) {
    assert.ok(decide(ev, base).sound, `${ev} — со звуком (#1523)`);
  }
  // создание — только касание (§16), звук не всегда
  assert.equal(decide('task.created', base).sound, 'ui_click', 'создание задачи — щелчок (#1523)');
  assert.equal(decide('task.moved', base).sound, 'ui_click', 'перенос по доске — щелчок (#1523)');
});

test('эффекты: тишина, свои выключатели, «минимальные», reduced motion', async () => {
  const { decide } = await load('lib/feedback-rules.ts');
  const base = {
    prefs: { haptics: true, ai: true, celebration: true, minimal: false },
    soundOn: true, focusSoundOn: true, quiet: false, reducedMotion: false, sinceSame: 99999, sinceSound: 99999, hasEl: true,
  };
  assert.equal(decide('task.completed', { ...base, quiet: true }).sound, undefined, 'в глубоком фокусе звуков нет');
  assert.equal(decide('focus.completed', { ...base, quiet: true }).sound, 'focus_complete', 'конец фокуса звучит сквозь тишину');
  assert.equal(decide('focus.completed', { ...base, focusSoundOn: false }).sound, undefined, 'у конца фокуса свой выключатель');
  assert.equal(decide('task.completed', { ...base, soundOn: false }).sound, undefined, 'звук выключен на устройстве');
  assert.equal(decide('task.completed', { ...base, prefs: { ...base.prefs, haptics: false } }).haptic, undefined);
  assert.deepEqual(decide('milestone', { ...base, prefs: { ...base.prefs, minimal: true } }), {}, '«минимальные эффекты» — ничего');
  assert.equal(decide('postcall.ready', { ...base, reducedMotion: true }).motion, undefined, 'reduced motion — без свечения');
  assert.equal(decide('postcall.ready', { ...base, prefs: { ...base.prefs, ai: false } }).motion, 'pop', 'без акцентов ИИ — простой «щелчок»');
  // праздничные выключены — веха звучит обычным «готово» и без искр
  assert.deepEqual(decide('milestone', { ...base, prefs: { ...base.prefs, celebration: false } }), { sound: 'ui_success', haptic: 'success', motion: 'pop' });
  assert.equal(decide('error', { ...base, hasEl: false }).motion, undefined, 'нет элемента — нет движения');
});

test('забота на экране блокировки: текст хода работы дословно, 100% — «Готово»', async () => {
  const { careNotification } = await load('platform/native-logic.ts');
  assert.deepEqual(
    careNotification({ engineer: 'Михаил', text: 'переносит базу клиентов', percent: 85, minutesLeft: 2 }),
    { title: 'Служба заботы', text: 'Инженер Михаил переносит базу клиентов: готово 85% (осталось 2 мин). Пришлем тихий пуш по готовности', percent: 85, done: false },
  );
  assert.equal(careNotification({ engineer: 'Михаил', text: 'настраивает', percent: 40 }).text, 'Инженер Михаил настраивает: готово 40%. Пришлем тихий пуш по готовности');
  assert.equal(careNotification({ percent: 140 }).done, true);
  assert.equal(careNotification({ engineer: 'Ольга', text: 'перенесла базу', percent: 100 }).title, 'Готово');
  assert.equal(careNotification({ percent: -5, minutesLeft: 0.4 }).text, 'Инженер: готово 0% (осталось 1 мин). Пришлем тихий пуш по готовности');
});

test('обновление по воздуху: какой бандл качать', async () => {
  const { shouldFetchBundle, compareVersionKeys } = await load('platform/native-logic.ts');
  const m = { version: '2026.10.22.1430-abc1234', minNative: '1.50', url: 'https://qevo.one/app/bundle/qevo-web.zip', sha256: 'a'.repeat(64) };
  const st = { running: '2026.10.22.0900-0000000', native: '1.50', bad: [], pending: null, stable: null };
  assert.equal(shouldFetchBundle(m, st), true);
  assert.equal(shouldFetchBundle(m, { ...st, running: m.version }), false, 'уже идёт');
  assert.equal(shouldFetchBundle(m, { ...st, pending: m.version }), false, 'уже скачан');
  assert.equal(shouldFetchBundle(m, { ...st, bad: [m.version] }), false, 'помечен битым');
  assert.equal(shouldFetchBundle(m, { ...st, native: '1.49' }), false, 'оболочка старше minNative');
  assert.equal(shouldFetchBundle(m, { ...st, running: '2026.10.23.0100-fffffff' }), false, 'старее того, что идёт');
  assert.equal(shouldFetchBundle({ ...m, mandatory: true }, { ...st, running: '2026.10.23.0100-fffffff' }), true, 'обязательный откат');
  assert.equal(shouldFetchBundle({ ...m, url: 'https://evil.example/x.zip' }, st), false, 'чужой домен');
  assert.equal(shouldFetchBundle({ ...m, url: 'http://qevo.one/x.zip' }, st), false, 'без https');
  assert.equal(shouldFetchBundle(m, { ...st, running: 'dev' }), true);
  assert.ok(compareVersionKeys('2026.10.22.1430-abc', '2026.10.22.0959-fff') > 0);
  assert.equal(compareVersionKeys('2026.10.22.1430-abc1234', '2026.10.22.1430-9999999'), 0, 'хеш в сравнение не входит');
});

// ── первый запуск: Qevo-бот (#4620) ───────────────────────────────────────────
test('первая задача от Qevo-бота: срок с часом и название без срока', async () => {
  const { phraseDeadline, phraseTitle, nameSuggestions, taskSuggestions } = await load('components/welcome/phrase.ts');
  const now = new Date(2026, 9, 22, 10, 0); // чт 22.10, 10:00
  const at = (iso) => { const d = new Date(iso); return [d.getDate(), d.getHours(), d.getMinutes()]; };
  // пример из документа: день дал разбор команды («завтра»), час — фраза
  assert.deepEqual(at(phraseDeadline('Подготовить план встречи завтра к 15:00', '2026-10-23', now)), [23, 15, 0]);
  assert.deepEqual(at(phraseDeadline('Позвонить поставщику к 9', null, now)), [23, 9, 0], 'час прошёл — завтра');
  assert.deepEqual(at(phraseDeadline('Отчёт в 16 часов', null, now)), [22, 16, 0]);
  assert.deepEqual(at(phraseDeadline('Сдать отчёт', '2026-10-24', now)), [24, 18, 0], 'без часа — 18:00');
  assert.equal(phraseDeadline('Разбить работу в 3 этапа', null, now), null, '«в 3 этапа» — не время');
  assert.equal(phraseDeadline('Купить бумагу', null, now), null);
  assert.equal(phraseTitle('Подготовить план встречи завтра к 15:00'), 'Подготовить план встречи');
  assert.equal(phraseTitle('сдать отчёт до пятницы'), 'Сдать отчёт');
  assert.equal(phraseTitle('Разбить работу в 3 этапа'), 'Разбить работу в 3 этапа');
  assert.equal(phraseTitle('завтра'), 'Завтра', 'от названия ничего не осталось — оставляем как сказано');
  // #5594: названия и примеры — под сферу: у стройки сметы, а не «контент-план»
  for (const s of ['business', 'it', 'services', 'personal', 'custom']) {
    assert.equal(nameSuggestions(s).length, 3);
    assert.equal(taskSuggestions(s).length, 3);
  }
  assert.ok(taskSuggestions('services')[0].includes('смету'));
  assert.equal(nameSuggestions('personal')[0], 'Мои задачи на неделю');
});

test('Qevo-бот #4632: «Назад»/«Вперёд» по шагам, проект один — правится, а не создаётся второй', async () => {
  const f = await load('components/welcome/flow.ts');
  assert.equal(f.QUESTIONS, 3, 'обещаем три вопроса — столько и есть');
  let s = f.initial();
  assert.equal(f.canBack(s), false, 'с первого шага назад некуда');
  assert.equal(f.canForward(s), false, 'вперёд — только по отвеченному');
  s = { ...s, sphere: 'business', step: 2 };
  s = { ...s, name: 'Альфа', step: 3 };
  s = { ...s, team: false };
  assert.equal(f.sync(s), 'create', 'проекта нет — создаём');
  assert.equal('projectId' in f.starterBody(s), false);
  const p = { projectId: '7', name: 'Альфа', columns: [{ id: 'c1', name: 'Сделать' }], taskIds: ['t1', 't2'] };
  s = f.built(s, p);
  assert.equal(f.keyOf(s), 'task', 'задачи ещё нет — после вопросов ставим её');
  assert.equal(f.sync(s), null, 'ответы те же — запрос не нужен');
  // назад к названию, новое имя — вперёд через третий шаг
  s = f.back(f.back(s));
  assert.equal(f.keyOf(s), 'name');
  assert.equal(f.canForward(s), true, 'ответ уже есть — можно вперёд, не отвечая заново');
  s = { ...s, name: 'Альфабет', step: 3 };
  assert.equal(f.sync(s), 'update', 'поменял название — правим тот же проект');
  assert.equal(f.starterBody(s).projectId, '7', 'в запросе id проекта: сервер переименует, а не создаст');
  s = f.built(s, { ...p, name: 'Альфабет', taskIds: [] });
  assert.equal(s.project.projectId, '7');
  assert.equal(f.sync(s), null);
  // передумал «один → с командой»
  assert.equal(f.sync({ ...s, team: true }), 'update');
  // #5594: первая задача уже есть — забираем её в проект и второй не просим
  const q = { ...f.initial(), step: 3, sphere: 'services', name: 'Ремонт', team: true, first: { id: '55', title: 'Смета', projectName: 'Первый проект' } };
  assert.equal(f.starterBody(q).taskId, '55');
  assert.equal(f.keyOf(f.built(q, p)), 'ask');
  assert.equal(f.keyOf(f.back(f.built(q, p))), 'team', '«Назад» — к вопросам, мимо шага задачи');
  assert.equal('taskId' in f.starterBody({ ...q, keepFirst: true }), false, '«Не переносить» — задача остаётся на месте');
  assert.equal(f.keyOf(f.built({ ...q, keepFirst: true }, p)), 'task');
  // шаг задачи: вперёд — только когда задача поставлена
  s = { ...s, step: f.at('task') };
  assert.equal(f.canForward(s), false);
  s = { ...s, task: '99' };
  assert.equal(f.canForward(s), true);
  s = { ...s, step: f.at('ask') };
  assert.equal(f.canForward(s), false, 'последний шаг');
  // сохранённое место: чужое — с начала; без проекта дальше третьего — не пускаем
  assert.equal(f.restore(null), null);
  assert.equal(f.restore({ v: 2, step: 3 }), null);
  assert.equal(f.restore({ v: 1, step: 9 }), null);
  assert.equal(f.restore({ v: 1, step: 5, name: 'X', sphere: 'it', team: true, project: null }).step, 3);
  assert.equal(f.restore({ ...s, mini: true }).mini, true);
  // сохранено с прежними семью шагами — «Данные о проекте» и «направления» стали задачей или концом
  assert.equal(f.keyOf(f.restore({ ...s, lv: 2, step: 4, task: null })), 'task');
  assert.equal(f.keyOf(f.restore({ ...s, lv: 2, step: 7 })), 'ask');
  assert.equal(f.keyOf(f.restore({ ...s, lv: undefined, step: 6 })), 'ask');
});

// ── ТЗ-34 (#4620): Отдел заботы ────────────────────────────────────────────────
test('забота: время ответа живое, без данных — норма 30 сек (#4779, п. 7)', async () => {
  const { careShort, careLong, careTooltip, careHeadline } = await load('lib/care-rules.ts');
  const now = { kind: 'now', minutes: null };
  assert.equal(careShort(now, null), '30 сек', 'медианы нет — норма');
  assert.equal(careShort(now, 24), '24 сек');
  assert.equal(careShort(now, 200), '3 мин');
  assert.equal(careShort({ kind: 'queue', minutes: [4, 6] }, 30), '4–6 мин', 'очередь — честные минуты');
  assert.equal(careShort({ kind: 'offline', minutes: null }, 30), '', 'никого нет — времени не обещаем');
  assert.equal(careLong(21), '21 секунду');
  assert.equal(careLong(null), '30 секунд');
  assert.equal(careTooltip(null), 'Qevo: Помощь быстрее мысли. Живой инженер ответит за 30 секунд и решит любой вопрос по задачам, проектам и команде');
  assert.equal(careHeadline(now, 24), 'Отдел заботы Qevo на связи • Среднее время ответа сейчас: 24 сек');
});

test('забота: строка прогресса дословно, на экране — задача с номером', async () => {
  const { progressLine, screenPhrase } = await load('lib/care-rules.ts');
  assert.equal(
    progressLine({ engineer: 'Максим Петров', text: 'переносит ваши 120 задач и создает папки проектов', percent: 85, minutesLeft: 2 }),
    'Инженер Максим переносит ваши 120 задач и создает папки проектов: готово 85% (осталось 2 мин). Пришлем тихий пуш по готовности',
  );
  assert.equal(progressLine({ engineer: 'Анна', text: 'переносит задачи', percent: 100, minutesLeft: 0 }), 'Инженер Анна переносит задачи: готово 100%.');
  assert.equal(screenPhrase('task', '402', undefined, 'projects'), 'Видим открытую задачу №402.');
  assert.equal(screenPhrase('project', '5', 'Наём', 'projects'), 'Видим открытый проект «Наём».');
  assert.equal(screenPhrase(undefined, undefined, undefined, 'calendar'), 'Видим ваш экран «Календарь».');
});

test('забота: заминка — три нажатия впустую или две неудачные записи, не чаще раза в 10 минут', async () => {
  const { createStallDetector, stallText, STALL_COOLDOWN_MS } = await load('lib/care-rules.ts');
  const d = createStallDetector();
  assert.equal(d.tap('b1', 'Сохранить', true, 0), null);
  assert.equal(d.tap('b1', 'Сохранить', true, 300), null);
  const s = d.tap('b1', 'Сохранить', true, 600);
  assert.equal(s?.kind, 'rage');
  assert.equal(stallText(s, 'Максим Петров'), 'Привет! Я Максим из Отдела заботы Qevo. Вижу, кнопка «Сохранить» не срабатывает. Давайте я сделаю это за вас за 30 секунд?');
  // сразу снова — пауза 10 минут
  d.tap('b2', 'x', true, 700); d.tap('b2', 'x', true, 800);
  assert.equal(d.tap('b2', 'x', true, 900), null, 'не чаще раза в 10 минут');
  // нажатия, после которых экран менялся, — не заминка
  const e = createStallDetector();
  e.tap('b', 'x', true, 0); e.tap('b', 'x', false, 100);
  assert.equal(e.tap('b', 'x', true, 200), null);
  // медленные нажатия — не «ярость»
  const f = createStallDetector();
  f.tap('b', 'x', true, 0); f.tap('b', 'x', true, 1000);
  assert.equal(f.tap('b', 'x', true, 2000), null);
  // две неудачные записи по одному адресу за две минуты
  const g = createStallDetector();
  assert.equal(g.fail('PATCH', '/api/tasks/12', 500, 0), null);
  assert.equal(g.fail('GET', '/api/tasks/12', 500, 10), null, 'чтение — не попытка сохранить');
  const save = g.fail('PATCH', '/api/tasks/13', 422, 60_000);
  assert.equal(save?.kind, 'save');
  assert.match(stallText(save, null), /^Привет! Я из Отдела заботы Qevo\. Вижу, задача не сохраняется\./);
  // файл к задаче — свой текст; «из-за формата» — только когда сервер так ответил
  const h = createStallDetector();
  const file = h.fail('POST', '/api/tasks/5/files', 415, 0);
  assert.equal(stallText(file, 'Максим'), 'Привет! Я Максим из Отдела заботы Qevo. Вижу, файл не прикрепляется к задаче из-за формата. Давайте я сконвертирую и прикреплю его за вас за 30 секунд?');
  assert.equal(h.fail('POST', '/api/tasks/5/files', 500, STALL_COOLDOWN_MS - 1), null);
  assert.equal(h.fail('POST', '/api/tasks/5/files', 500, STALL_COOLDOWN_MS + 1)?.format, false);
});

test('забота: встряхивание — три сильных рывка подряд, а не шаг и не одно падение', async () => {
  const { createShakeDetector } = await load('lib/care-rules.ts');
  const d = createShakeDetector();
  assert.equal(d.sample(3, 2, 1, false, 0), false, 'ходьба');
  assert.equal(d.sample(20, 0, 0, false, 0), false);
  assert.equal(d.sample(20, 0, 0, false, 50), false, 'один рывок — один пик');
  assert.equal(d.sample(-20, 0, 0, false, 300), false);
  assert.equal(d.sample(20, 0, 0, false, 600), true, 'встряхнули');
  assert.equal(d.sample(20, 0, 0, false, 700), false, 'сразу второй раз — нет');
  const g = createShakeDetector();
  // с тяжестью: в покое 9.8 — не рывок
  assert.equal(g.sample(0, 0, 9.81, true, 0), false);
});

test('забота #4636: островок и окно прижимаются в видимую область, клик — не перетаскивание', async () => {
  const { clampOffset, isDrag, keyNudge, parseOffset, ZERO } = await load('lib/care-drag.ts');
  const ins = { top: 4, right: 4, bottom: 4, left: 4 };
  // островок справа снизу на 1366×768: без сдвига стоит где стоял
  const pill = { x: 1100, y: 712, w: 196, h: 38 };
  assert.deepEqual(clampOffset(ZERO, pill, { w: 1366, h: 768 }, ins), ZERO);
  // утащили влево вверх за край — прижали к полю
  assert.deepEqual(clampOffset({ dx: -2000, dy: -2000 }, pill, { w: 1366, h: 768 }, ins), { dx: -1096, dy: -708 });
  // окно уменьшили: запомненный сдвиг вправо-вниз больше не помещается — у края, не за ним
  assert.deepEqual(clampOffset({ dx: 300, dy: 300 }, pill, { w: 1024, h: 600 }, ins), { dx: -276, dy: -154 });
  // нижние вкладки телефона — не заезжаем под них
  const bub = { x: 303, y: 539, w: 60, h: 60 };
  assert.deepEqual(clampOffset({ dx: 0, dy: 200 }, bub, { w: 375, h: 667 }, { ...ins, bottom: 60 }), { dx: 0, dy: 8 });
  // окно выше экрана — прижато к верху: шапка, за которую тянут, всегда видна
  assert.deepEqual(clampOffset({ dx: 0, dy: 50 }, { x: 900, y: 100, w: 420, h: 900 }, { w: 1366, h: 768 }, ins), { dx: 0, dy: -96 });
  assert.equal(Object.is(clampOffset({ dx: -0.2, dy: 0 }, pill, { w: 1366, h: 768 }, ins).dx, -0), false, 'без «-0»');
  // порог: дрогнула рука на 4 px — это клик
  assert.equal(isDrag(3, 3), false);
  assert.equal(isDrag(4, 3), true);
  // клавиатура
  assert.deepEqual(keyNudge('ArrowLeft', false), { dx: -10, dy: 0 });
  assert.deepEqual(keyNudge('ArrowDown', true), { dx: 0, dy: 40 });
  assert.equal(keyNudge('Home', false), 'reset');
  assert.equal(keyNudge('Enter', false), null);
  // сохранённое: мусор — на место по умолчанию
  assert.deepEqual(parseOffset('{"dx":-120.4,"dy":-40}'), { dx: -120, dy: -40 });
  assert.deepEqual(parseOffset('{"x":1}'), ZERO);
  assert.deepEqual(parseOffset('не json'), ZERO);
  assert.deepEqual(parseOffset(null), ZERO);
});

test('автопостановка #4615: чипы срока — сегодня, завтра, послезавтра, через неделю, свой', async () => {
  const { chipDate, chipFor, effectiveDeadline, DEADLINE_CHIPS } = await load('lib/auto-task.ts');
  assert.deepEqual(DEADLINE_CHIPS.map((c) => c.label), ['Сегодня', 'Завтра', 'Послезавтра', 'Через неделю']);
  const now = new Date(2026, 9, 30, 23, 40); // 30 октября, поздний вечер — месяц кончается
  assert.equal(chipDate('today', now), '2026-10-30');
  assert.equal(chipDate('tomorrow', now), '2026-10-31');
  assert.equal(chipDate('after', now), '2026-11-01');
  assert.equal(chipDate('week', now), '2026-11-06');
  // срок прозвучал во фразе — чип выбран сам; не совпал с готовым — «Свой срок»
  assert.equal(chipFor('2026-10-31', now), 'tomorrow');
  assert.equal(chipFor('2026-11-06T15:00:00.000Z', now), 'week');
  assert.equal(chipFor('2026-12-15', now), 'custom');
  assert.equal(chipFor(null, now), null);
  // выбранный чипом срок главнее услышанного; не трогали — услышанный
  assert.equal(effectiveDeadline('2026-11-02', '2026-10-31', true), '2026-10-31');
  assert.equal(effectiveDeadline('2026-11-02', '2026-10-31', false), '2026-11-02');
  assert.equal(effectiveDeadline(null, null, false), null);
});

// ── чаты после обрыва связи (#4634) ─────────────────────────────────────────────
test('догрузка хвоста чата: без дублей, без дыр, правки с сервера главнее', async () => {
  const { mergeTail } = await load('lib/chat-sync.ts');
  const m = (id, min, body = '') => ({ id, created_at: `2026-10-22T10:${String(min).padStart(2, '0')}:00.000Z`, body });
  const ids = (l) => l.map((x) => String(x.id));
  // на экране 1..3, сервер отдаёт 2..5 (id числом — с экрана строки): 1 сохраняется, дублей нет
  const prev = [m('1', 1), m('2', 2), m('3', 3, 'старое')];
  const out = mergeTail(prev, [m(2, 2), m(3, 3, 'правка'), m(4, 4), m(5, 5)]);
  assert.deepEqual(ids(out), ['1', '2', '3', '4', '5']);
  assert.equal(out[2].body, 'правка');
  // удалённое за обрыв пропадает, пришедшее по сокету позже хвоста — остаётся
  assert.deepEqual(ids(mergeTail([m('1', 1), m('2', 2), m('3', 3), m('9', 9)], [m('1', 1), m('3', 3)])), ['1', '3', '9']);
  // пропущено больше страницы: хвост не пересёкся с экраном — только хвост, без дыры
  assert.deepEqual(ids(mergeTail([m('1', 1), m('2', 2)], [m('7', 7), m('8', 8)])), ['7', '8']);
  // пустые случаи
  assert.deepEqual(ids(mergeTail([], [m('1', 1)])), ['1']);
  assert.deepEqual(ids(mergeTail([m('1', 1)], [])), ['1']);
  // повторная догрузка тем же хвостом ничего не меняет
  const twice = mergeTail(out, [m(2, 2), m(3, 3, 'правка'), m(4, 4), m(5, 5)]);
  assert.deepEqual(ids(twice), ids(out));
});

test('сокет: просроченный access-токен видно до подключения', async () => {
  const { tokenStale } = await load('lib/token-exp.ts');
  const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ sub: '1', exp })).toString('base64url')}.s`;
  const now = Date.UTC(2026, 9, 22, 12, 0, 0);
  assert.equal(tokenStale(jwt(now / 1000 - 60), now), true);   // истёк минуту назад
  assert.equal(tokenStale(jwt(now / 1000 + 10), now), true);   // истекает через 10 с — тоже обновить
  assert.equal(tokenStale(jwt(now / 1000 + 600), now), false);
  assert.equal(tokenStale(null, now), false);
  assert.equal(tokenStale('мусор', now), false);
});

test('показ экрана: кто говорил последним — первым в полосе (#4622)', async () => {
  const { promoteSpeaker, orderBySpeech } = await load('lib/speaking.ts');
  let o = [];
  o = promoteSpeaker(o, 'b'); o = promoteSpeaker(o, 'd'); o = promoteSpeaker(o, 'b');
  assert.deepEqual(o, ['b', 'd']);
  assert.deepEqual(orderBySpeech(['a', 'b', 'c', 'd', 'e'], (x) => x, o), ['b', 'd', 'a', 'c', 'e'], 'молчавшие — на своих местах после говоривших');
  assert.deepEqual(orderBySpeech(['a', 'c'], (x) => x, o), ['a', 'c'], 'ушедший говорящий порядок не ломает');
});

test('выделение сообщений: порядок, права, копирование (#4640)', async () => {
  const { toggleSel, rangeSel, orderedSel } = await load('lib/chat-select.ts');
  const { canDeleteAll, selCopyText } = await load('lib/chat-select-actions.ts');
  let s = toggleSel(null, '5'); s = toggleSel(s, '3');
  assert.deepEqual(s, ['5', '3']);
  assert.equal(toggleSel(toggleSel(s, '5'), '3'), null, 'снят последний — режим выключается');
  assert.deepEqual(rangeSel(['1'], ['1', '2', '3', '4'], '4', '2'), ['1', '2', '3', '4'], 'Shift — диапазон в обе стороны, к выбранному');
  assert.deepEqual(rangeSel(['3'], ['1', '2', '3', '4'], '2', '4'), ['3', '2', '4']);
  assert.deepEqual(rangeSel(null, ['1', '2'], null, '2'), ['2'], 'без опоры — как обычный щелчок');
  const at = (h, mi) => new Date(2026, 9, 23, h, mi).toISOString();
  const msgs = [
    { id: 10, created_at: at(12, 5), author_id: 1, author_name: 'Анна', body: 'позже' },
    { id: 7, created_at: at(9, 3), author_id: 2, author_name: 'Пётр', body: '', files: [{ name: 'a.png' }] },
    { id: 8, created_at: at(9, 3), author_id: 1, is_ai: false, author_name: 'Анна', body: ' раньше ', forwarded_author: 'Ира' },
    { id: 11, created_at: at(13, 0), author_id: 1, body: 'не выбрано' },
  ];
  const ord = orderedSel(msgs, ['10', '8', '7']);
  assert.deepEqual(ord.map((m) => m.id), [7, 8, 10], 'по времени, при равном — по id');
  assert.equal(canDeleteAll(ord, 1), false, 'среди выбранных чужое');
  assert.equal(canDeleteAll(ord.filter((m) => m.author_id === 1), '1'), true);
  assert.equal(canDeleteAll([], 1), false);
  assert.equal(selCopyText(ord),
    'Пётр, [23.10.2026 09:03]\n[a.png]\n\nАнна, [23.10.2026 09:03]\n[Переслано от Ира]\nраньше\n\nАнна, [23.10.2026 12:05]\nпозже');
});

// ── «Предложить ответ» в задаче подсвечен, когда ждут меня (#4639) ─────────────
test('awaitsMyReply: вопрос или обращение после моего последнего сообщения', async () => {
  const { awaitsMyReply } = await load('lib/task-ai-reply.ts');
  const me = ['1', 'Борис Честный'];
  assert.equal(awaitsMyReply([{ author_id: 2, body: 'Получится до вечера?' }], ...me), true, 'вопрос');
  assert.equal(awaitsMyReply([{ author_id: 2, body: '@Борис, глянь' }], ...me), true, 'упоминание по имени');
  assert.equal(awaitsMyReply([{ author_id: 2, body: 'ок', reply_author: 'Борис Честный' }], ...me), true, 'ответ на моё');
  assert.equal(awaitsMyReply([{ author_id: 2, body: 'Залил на тест' }], ...me), false, 'просто сообщение');
  assert.equal(awaitsMyReply([{ author_id: 2, body: 'Когда?' }, { author_id: 1, body: 'Завтра' }], ...me), false, 'уже ответил');
  assert.equal(awaitsMyReply([{ author_id: 1, body: 'Готово?' }, { author_id: 2, body: 'Ответ?', is_ai: true }], ...me), false, 'ИИ и мои не в счёт');
});

// ── поле на экране и на сервере (#4652, #4645) ─────────────────────────────────
test('срок в карточке следует за сервером, если его не правили (#4652)', async () => {
  const { followServer } = await load('lib/local-edits.ts');
  // «Сделал»: сервер перенёс срок, поле человек не трогал — показываем новый
  assert.equal(followServer('2026-10-19T17:00', '2026-10-19T17:00', '2026-10-28T17:00'), '2026-10-28T17:00');
  // человек набрал свой срок — обновление его не затирает
  assert.equal(followServer('2026-11-02T10:00', '2026-10-19T17:00', '2026-10-28T17:00'), '2026-11-02T10:00');
  /*
    Корень бага: сравнение шло с ref, который к моменту вызова updater'а уже указывал на
    НОВЫЙ срок. Поле со старым сроком выглядело «правленым», и «Сохранить» возвращал его.
  */
  let ref = '2026-10-19T17:00';
  const late = (cur) => followServer(cur, ref, '2026-10-28T17:00');
  ref = '2026-10-28T17:00';
  assert.equal(late('2026-10-19T17:00'), '2026-10-19T17:00', 'так было: прошлое значение читали после перезаписи');
  const prev = '2026-10-19T17:00';
  const fixed = (cur) => followServer(cur, prev, '2026-10-28T17:00');
  assert.equal(fixed('2026-10-19T17:00'), '2026-10-28T17:00', 'так стало: прошлое значение снято до перезаписи');
});

test('черновик из сообщения: правки человека поверх событий сервера (#4645)', async () => {
  const { overServer, settleEdits } = await load('lib/local-edits.ts');
  const server = { title: 'ИИ', description: 'от ИИ', checklist: ['a'], status: 'ready' };
  // событие черновика пришло, пока человек правит описание — набранное остаётся
  assert.deepEqual(overServer(server, { description: 'моё' }), { ...server, description: 'моё' });
  assert.deepEqual(overServer(server, {}), server);
  // ответ на отправку снимает отправленное
  assert.deepEqual(settleEdits({ description: 'моё', title: 'т' }, { description: 'моё' }), { title: 'т' });
  // пока шёл запрос, поле правили ещё раз — правка остаётся
  assert.deepEqual(settleEdits({ description: 'моё2' }, { description: 'моё' }), { description: 'моё2' });
  // чек-лист сравнивается по содержимому
  assert.deepEqual(settleEdits({ checklist: ['a', 'b'] }, { checklist: ['a', 'b'] }), {});
  // разложенные поручения — массив объектов, тоже по содержимому (иначе правка «висит» вечно)
  const split = [{ title: 'Тарифы', assigneeId: '9', deadline: null }];
  assert.deepEqual(settleEdits({ split }, { split: split.map((x) => ({ ...x })) }), {});
  assert.deepEqual(settleEdits({ split: [{ ...split[0], title: 'Тарифы!' }] }, { split }), { split: [{ ...split[0], title: 'Тарифы!' }] });
});

test('черновики задач: несколько, свои, старый переносится, пустой не хранится (#4668)', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.window = { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
  const base = {
    kind: 'form', projectId: '1', columnId: '2', columnName: 'К', description: '', assigneeId: '', managerId: '',
    priority: 'normal', deadline: '', estimate: '', directions: [], requiresApproval: true,
  };
  const now = Date.now();
  // черновик до #4668 — без id, один на браузер
  store.set('teamcrm.taskDraft', JSON.stringify({ ...base, userId: '7', title: 'старый', savedAt: new Date(now - 3000).toISOString() }));
  const d = await load('lib/task-draft.ts');
  assert.equal(d.listDrafts('7').length, 1, 'старый черновик не теряется');
  assert.ok(d.listDrafts('7')[0].id, 'и получает свой id');
  assert.equal(store.has('teamcrm.taskDraft'), false);

  d.saveDraft({ ...base, id: 'a', userId: '7', title: 'первая', savedAt: new Date(now - 2000).toISOString() });
  d.saveDraft({ ...base, id: 'b', userId: '7', title: '', text: 'голосом: позвонить', kind: 'quick', savedAt: new Date(now - 1000).toISOString() });
  d.saveDraft({ ...base, id: 'c', userId: '8', title: 'чужая', savedAt: new Date(now).toISOString() });
  const mine = d.listDrafts('7');
  assert.deepEqual(mine.map((x) => x.id).slice(0, 2), ['b', 'a'], 'свежие сверху, чужих нет');
  assert.equal(d.draftLabel(mine[0]), 'голосом: позвонить', 'у быстрой — фраза вместо названия');
  // всё стёрли — черновик пропадает, а не висит пустым
  d.saveDraft({ ...base, id: 'a', userId: '7', title: '  ', savedAt: new Date(now).toISOString() });
  assert.equal(d.listDrafts('7').some((x) => x.id === 'a'), false);
  d.removeDraft('b');
  assert.equal(d.listDrafts('7').some((x) => x.id === 'b'), false);
  // старше 30 дней не показываем
  d.saveDraft({ ...base, id: 'old', userId: '9', title: 'давно', savedAt: new Date(now - 31 * 86400e3).toISOString() });
  assert.equal(d.listDrafts('9').length, 0);
  // #5121: запись без текста — черновик только первый час, и подпись говорит, что это запись
  d.saveDraft({ ...base, id: 'v1', userId: '10', title: '', kind: 'quick', voiceJobId: 'job1', savedAt: new Date(now - 5 * 60e3).toISOString() });
  d.saveDraft({ ...base, id: 'v2', userId: '10', title: '', kind: 'quick', voiceJobId: 'job2', savedAt: new Date(now - 3 * 3600e3).toISOString() });
  d.saveDraft({ ...base, id: 'f1', userId: '10', title: '', kind: 'quick', fileNames: ['макет.png'], savedAt: new Date(now - 3 * 3600e3).toISOString() });
  assert.deepEqual(d.listDrafts('10').map((x) => x.id).sort(), ['f1', 'v1'], 'старая запись без текста — не черновик, файлы — черновик');
  assert.equal(d.draftLabel(d.listDrafts('10').find((x) => x.id === 'v1')), 'голосовая запись — расшифровывается');
  assert.equal(d.draftLabel(d.listDrafts('10').find((x) => x.id === 'f1')), 'файлы: макет.png');
  delete globalThis.window;
  delete globalThis.localStorage;
});

// ── Инфоцентр проекта (#4659) ─────────────────────────────────────────────────
test('Инфоцентр: бейдж «ИИ обновил» склоняет и молчит о нулях', async () => {
  const h = await load('lib/hub.ts');
  assert.equal(h.addedSummary({ decisions: 2, links: 1, files: 0, contacts: 0, notes: 0 }), '+2 решения, +1 ссылка');
  assert.equal(h.addedSummary({ decisions: 5, links: 11, files: 21, contacts: 3, notes: 1 }), '+5 решений, +11 ссылок, +21 файл, +3 контакта, +1 заметка');
  assert.equal(h.addedSummary({ decisions: 0, links: 0, files: 0, contacts: 0, notes: 0 }), '');
  assert.equal(h.addedSummary(null), '');
  assert.equal(h.addedTotal({ decisions: 2, links: 1 }), 3);
});

test('Инфоцентр: значок по категории, без неё — по виду записи', async () => {
  const h = await load('lib/hub.ts');
  assert.equal(h.itemIcon({ kind: 'link', category: 'design' }), 'edit');
  assert.equal(h.itemIcon({ kind: 'link', category: 'repo' }), 'folder');
  assert.equal(h.itemIcon({ kind: 'link', category: 'site' }), 'monitor');
  assert.equal(h.itemIcon({ kind: 'file', category: null }), 'paperclip');
  assert.equal(h.itemIcon({ kind: 'file', category: 'brand' }), 'image');
  assert.equal(h.itemIcon({ kind: 'contact', category: null }), 'user');
  assert.equal(h.itemIcon({ kind: 'link', category: 'неизвестная' }), 'link');
  assert.equal(h.categoryLabel('knowledge', 'spec'), 'ТЗ и спецификации');
  assert.equal(h.categoryLabel('passport', 'нет такой'), '');
});

test('Инфоцентр: в мини-карточке сначала закреплённые, потом свежие', async () => {
  const h = await load('lib/hub.ts');
  const items = [
    { id: 'a', pinned: false, createdAt: '2026-10-20T10:00:00Z' },
    { id: 'b', pinned: true, createdAt: '2026-10-01T10:00:00Z' },
    { id: 'c', pinned: false, createdAt: '2026-10-25T10:00:00Z' },
    { id: 'd', pinned: false, createdAt: '2026-10-22T10:00:00Z' },
  ];
  assert.deepEqual(h.shortlist(items, 3).map((x) => x.id), ['b', 'c', 'd']);
  assert.equal(items[0].id, 'a', 'исходный список не трогаем');
});

test('Инфоцентр: ссылки только http(s), категория угадывается по адресу и имени файла', async () => {
  const h = await load('lib/hub.ts');
  assert.equal(h.safeHref('javascript:alert(1)'), null);
  assert.equal(h.safeHref(' https://figma.com/x '), 'https://figma.com/x');
  assert.equal(h.normalizeUrl('figma.com/file/1'), 'https://figma.com/file/1');
  assert.equal(h.normalizeUrl('javascript:alert(1)'), null);
  assert.equal(h.normalizeUrl('mailto:a@b.ru'), null);
  assert.equal(h.normalizeUrl('просто текст'), null);
  assert.deepEqual(h.guessLinkCategory('https://www.figma.com/file/1'), { section: 'knowledge', category: 'design' });
  assert.deepEqual(h.guessLinkCategory('https://github.com/org/repo'), { section: 'knowledge', category: 'repo' });
  assert.deepEqual(h.guessLinkCategory('https://api.site.ru/swagger/index.html'), { section: 'knowledge', category: 'api' });
  assert.deepEqual(h.guessLinkCategory('https://docs.google.com/document/d/1'), { section: 'knowledge', category: 'doc' });
  assert.deepEqual(h.guessLinkCategory('https://t.me/qevo_news'), { section: 'passport', category: 'social' });
  assert.deepEqual(h.guessLinkCategory('https://t.me/qevo_bot'), { section: 'passport', category: 'bot' });
  assert.deepEqual(h.guessLinkCategory('https://site.ru/admin/login'), { section: 'passport', category: 'admin' });
  assert.equal(h.guessFileCategory('ТЗ на сайт v2.docx'), 'spec');
  assert.equal(h.guessFileCategory('Брендбук QEVO.pdf'), 'brand');
  assert.equal(h.guessFileCategory('logo.svg'), 'brand');
  assert.equal(h.guessFileCategory('Регламент выгрузки.pdf'), 'regulation');
  assert.equal(h.guessFileCategory('отчёт.xlsx'), 'doc');
  assert.equal(h.hostOf('https://www.figma.com/a'), 'figma.com');
  assert.equal(h.hostOf('не адрес'), '');
});

test('Инфоцентр: откуда взял ИИ и кто запускает сбор', async () => {
  const h = await load('lib/hub.ts');
  assert.equal(h.originPath({ type: 'meeting', id: '7' }), '/meetings/7');
  assert.equal(h.originPath({ type: 'chat_message', id: '9', chatId: '3' }), '/chat/3?m=9');
  assert.equal(h.originPath({ type: 'task', id: '5', projectId: '2' }), '/projects/2/task/5');
  assert.equal(h.originPath(null), null);
  assert.equal(h.originLabel({ type: 'meeting', id: '1' }), 'из созвона');
  assert.equal(h.originLabel({ type: 'task', id: '1' }), 'из задачи');
  assert.equal(h.originPath({ type: 'chat', id: '3' }), '/chat/3');
  assert.equal(h.canCollect('manager', '1', null), true);
  assert.equal(h.canCollect('member', '1', '1'), true);
  assert.equal(h.canCollect('member', '1', '2'), false);
});

// ── запуск ────────────────────────────────────────────────────────────────────
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// ── доска #4798/#4799 ─────────────────────────────────────────────────────────
test('доска: роли — ИЛИ, быстрые условия — И, «Ждут моего решения» и «Срок сегодня»', async () => {
  const { countMatching, filterBoard } = await load('lib/board-filter.ts');
  const { DEFAULT_QUERY, toFilter, resetConditions, showAll, normalize } = await load('lib/board-query.ts');
  const now = new Date(2026, 10, 6, 12, 0);
  const today = new Date(2026, 10, 6, 18, 0).toISOString();
  const yesterday = new Date(2026, 10, 5, 18, 0).toISOString();
  const cols = [
    { id: 'w', name: 'В работе', stage_type: 'work', tasks: [
      { id: '1', assignee_id: '7', created_by: '9', deadline_at: today },
      { id: '2', assignee_id: '9', created_by: '9', co_assignees: [{ userId: '7' }], deadline_at: yesterday },
      { id: '3', assignee_id: '9', created_by: '9', is_blocked: true, blocker: { helper_id: '7' } },
    ] },
    { id: 't', name: 'На тестировании', stage_type: 'testing', tasks: [
      { id: '4', assignee_id: '9', created_by: '7', deadline_at: yesterday },
      { id: '5', assignee_id: '9', created_by: '9', reviewer_id: '7' },
      { id: '6', assignee_id: '9', created_by: '7', reviewer_id: '8' },
    ] },
    { id: 'd', name: 'Готово', stage_type: 'done', tasks: [
      { id: '7', assignee_id: '9', created_by: '7', approval_state: 'pending' },
      { id: '8', assignee_id: '7', created_by: '9', closed_at: yesterday },
    ] },
  ];
  const ids = (o) => filterBoard(cols, { now, ...o }).flatMap((c) => c.tasks.map((t) => t.id));
  const f = (patch) => ({ ...toFilter(normalize({ ...DEFAULT_QUERY, ...patch }), '7'), now });

  // «Делаю» + «Помогаю» — ИЛИ
  assert.deepEqual(ids(f({ roles: ['doing', 'helping'] })), ['1', '2', '8']);
  // «Поручил» сам по себе в «Ждут моего решения» не попадает — только сданная работа, где решать мне
  assert.deepEqual(ids(f({ scope: 'all', quick: ['decide'] })), ['4', '5', '7'], 'сдано, решаю я (проверяющий или постановщик без проверяющего)');
  assert.ok(!ids(f({ scope: 'all', quick: ['decide'] })).includes('6'), 'назначен другой проверяющий — решаю не я');
  // «Срок сегодня» — только сегодняшняя дата; просроченная не входит
  assert.deepEqual(ids(f({ scope: 'all', quick: ['today'] })), ['1']);
  // «Просроченные» — у исполнителя; сданное на проверку просрочкой исполнителя не считается
  assert.deepEqual(ids(f({ scope: 'all', quick: ['overdue'] })), ['2']);
  // «Есть препятствия» — только явная отметка; «Нужен мой ответ» — помочь просят меня
  assert.deepEqual(ids(f({ scope: 'all', quick: ['blocked'] })), ['3']);
  assert.deepEqual(ids(f({ scope: 'all', quick: ['answer'] })), ['3']);
  // быстрые условия соединяются И
  assert.deepEqual(ids(f({ scope: 'all', quick: ['today', 'blocked'] })), []);
  // «Скрыть завершённые» — по факту закрытия: в «Готово» остаётся то, что ждёт согласования
  assert.deepEqual(ids(f({ scope: 'all', hideDone: true })).filter((x) => ['7', '8'].includes(x)), ['7']);
  // поиск по доске — номер
  assert.deepEqual(ids(f({ scope: 'all', search: '#5' })), ['5']);
  // колонка: прочие колонки на доске остаются, но пустыми
  assert.equal(filterBoard(cols, f({ scope: 'all', columnId: 't' }), true).find((c) => c.id === 'w').tasks.length, 0);
  assert.equal(countMatching(cols, f({ scope: 'all', columnId: 't' })), 3);

  // пустые роли в «Моих» — это все четыре, а не «ничего» и не «всё на доске»
  assert.equal(normalize({ ...DEFAULT_QUERY, roles: [] }).roles.length, 4);
  // «Сбросить условия» — режим, роли и «Скрыть завершённые» остаются
  const q = normalize({ ...DEFAULT_QUERY, roles: ['doing'], hideDone: true, quick: ['today'], search: 'x', assigneeId: '9' });
  const r = resetConditions(q);
  assert.deepEqual([r.scope, r.roles, r.hideDone, r.quick, r.search, r.assigneeId], ['mine', ['doing'], true, [], '', '']);
  // «Показать все задачи» — все задачи доски, роли сняты, «Скрыть завершённые» сохранено
  const a = showAll(q);
  assert.deepEqual([a.scope, a.roles.length, a.hideDone, a.quick.length], ['all', 4, true, 0]);
});

test('карточка: чей ход, сколько на этапе, «Готово» без всей истории', async () => {
  const { nextStep, stageAge, splitDone, commonLabels, workDays } = await load('lib/board-card.ts');
  assert.equal(nextStep({ id: '1', assignee_id: '9', assignee_name: 'Анна' }, 'work', '7').text, 'Анна выполняет');
  assert.equal(nextStep({ id: '1', assignee_id: '7' }, 'work', '7').text, 'Вы выполняете');
  assert.equal(nextStep({ id: '1', created_by: '7', assignee_id: '9' }, 'testing', '7').text, 'Ждёт вашего решения');
  assert.equal(nextStep({ id: '1', created_by: '8', reviewer_name: 'Борис', assignee_id: '9' }, 'testing', '7').text, 'Ждёт проверки: Борис');
  assert.equal(nextStep({ id: '1', assignee_id: '9' }, 'waiting_external', '7').text, 'Нужен ответ клиента');
  assert.match(nextStep({ id: '1', is_blocked: true, blocker: { reason: 'no_access', need: 'нужен доступ к кабинету', helper_id: '8', helper_name: 'Борис' } }, 'work', '7').text,
    /^Остановлено: нужен доступ к кабинету · помощь — Борис$/);
  assert.match(nextStep({ id: '1', is_blocked: true, blocker: { reason: 'no_info', need: 'какой бюджет', helper_id: null, helper_name: null } }, 'work', '7').text, /^Нужно уточнить задание/);
  assert.equal(nextStep({ id: '1', assignee_id: '9', assignee_name: 'Анна', returned_at: '2026-11-05T10:00:00Z', submitted_at: '2026-11-04T10:00:00Z' }, 'work', '7').text, 'Возвращено исполнителю: Анна');
  assert.equal(nextStep({ id: '1', assignee_id: '9', waits_for: [{ id: '120', title: 'макет', closed: false }] }, 'work', '7').text, 'Сначала нужно завершить #120');
  assert.equal(nextStep({ id: '1', closed_at: '2026-11-01T00:00:00Z' }, 'done', '7'), null);

  // пятница вечер → понедельник утро: рабочих суток ещё нет
  assert.equal(workDays(new Date(2026, 10, 6, 18), new Date(2026, 10, 9, 10)), 0);
  const now = new Date(2026, 10, 12, 12);
  assert.equal(stageAge({ id: '1', stage_since: new Date(2026, 10, 9, 10).toISOString() }, 'work', 'В работе', now), 'В работе 3 дня');
  assert.equal(stageAge({ id: '1', submitted_at: new Date(2026, 10, 10, 10).toISOString() }, 'testing', 'На тестировании', now), 'Ждёт решения 2 дня');

  const old = new Date(2026, 9, 1).toISOString();
  const fresh = new Date().toISOString();
  const { recent, older } = splitDone([{ closed_at: fresh }, { closed_at: old }, { closed_at: null }]);
  assert.equal(recent.length, 2, 'свежие и ждущие согласования — на виду');
  assert.equal(older.length, 1, 'старые — по «Показать более ранние»');

  const many = Array.from({ length: 5 }, (_, i) => ({ labels: [{ id: 'common' }, ...(i === 0 ? [{ id: 'rare' }] : [])] }));
  assert.deepEqual([...commonLabels(many)], ['common'], 'метка на всех карточках ничего не различает');
});

// ── живые карточки ссылок в чате (#4902, п. 3) ────────────────────────────────
test('карточки ссылок: наши хосты и относительный путь — да, чужой сайт — нет', async () => {
  const { parseQevoLink } = await load('lib/qevo-links.ts');
  for (const u of ['https://app.qevo.one/projects/130/task/4863', 'https://anthill.team/projects/130/task/4863/check',
    'https://app.teamsmrt.com/projects/130/task/4863?x=1', '/projects/130/task/4863']) {
    assert.deepEqual(parseQevoLink(u), { kind: 'task', id: '4863' }, u);
  }
  assert.deepEqual(parseQevoLink('https://app.qevo.one/meetings/7/postcall'), { kind: 'meeting', id: '7' });
  assert.deepEqual(parseQevoLink('/api/files/12'), { kind: 'file', id: '12' });
  assert.deepEqual(parseQevoLink('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUv/edit#gid=0'), { kind: 'sheet', id: '1AbCdEfGhIjKlMnOpQrStUv' });
  assert.equal(parseQevoLink('https://evil.com/projects/1/task/2'), null, 'чужой сайт с нашим путём — не карточка');
  assert.equal(parseQevoLink('https://qevo.one.evil.com/projects/1/task/2'), null);
  assert.equal(parseQevoLink('http://localhost:5173/projects/1/task/2'), null, 'чужой хост без ownHost');
  assert.deepEqual(parseQevoLink('http://localhost:5173/projects/1/task/2', 'localhost'), { kind: 'task', id: '2' }, 'адрес открытого приложения — свой');
  assert.equal(parseQevoLink('https://app.qevo.one/projects/130'), null, 'проект целиком — не объект');
});

test('карточки ссылок: из текста — до трёх разных объектов, без картинок и хвостовой пунктуации', async () => {
  const { extractQevoLinks } = await load('lib/qevo-links.ts');
  const one = extractQevoLinks('Глянь app: https://app.qevo.one/projects/130/task/4863.');
  assert.deepEqual(one.map((l) => [l.url, l.key]), [['https://app.qevo.one/projects/130/task/4863', 'task:4863']]);
  assert.equal(extractQevoLinks('https://qevo.one/projects/1/task/5 и снова /projects/1/task/5').length, 1, 'одна задача — одна карточка');
  assert.equal(extractQevoLinks('![снимок](/api/files/12) и [файл](/api/files/13)').map((l) => l.key).join(), 'file:13', 'картинка уже показана — без карточки');
  const many = extractQevoLinks('/projects/1/task/1 /projects/1/task/2 /meetings/3 /api/files/4');
  assert.equal(many.length, 3, 'не больше трёх карточек под сообщением');
  assert.equal(extractQevoLinks('путь a/projects/1/task/2 внутри слова').length, 0, 'относительный путь — только отдельным словом');
});

test('#4894: после правки курсор возвращается туда, где правили', async () => {
  const { editFocusTarget } = await load('lib/chat-focus.ts');
  assert.equal(editFocusTarget(['10', '11'], '11'), 'thread', 'сообщение ветки — в поле ветки');
  assert.equal(editFocusTarget(['10'], '7'), 'feed', 'сообщение ленты — в поле ленты');
  assert.equal(editFocusTarget(null, '7'), 'feed', 'ветка закрыта — в ленту');
  assert.equal(editFocusTarget(['10'], null), 'feed', 'отмена без сообщения — в ленту');
});

test('#4909: поиск на доске — число целиком, без ссылок, с причиной', async () => {
  const { searchHit, findIn, matches } = await load('lib/board-filter.ts');
  const base = { mode: 'off', userId: '1' };
  const t = (id, title, description = '') => ({ id, title, description });
  assert.equal(searchHit(t('1232', 'Написать 50 текстов для нового сайта'), '50')?.where, 'title', 'в названии');
  assert.equal(searchHit(t('1201', 'правки статей', 'https://docs.google.com/document/d/11Pr3dY50tC8h6N/edit'), '50'), null, 'цифры внутри ссылки — не совпадение');
  assert.equal(searchHit(t('9', 'Отчёт', 'см. [док](https://x.ru/50) и ![](/api/files/50)'), '50'), null, 'адрес markdown-ссылки — тоже');
  assert.equal(searchHit(t('9', 'Бюджет 1500'), '50'), null, 'число целиком: 50 ≠ 1500');
  const d = searchHit(t('9', 'Отчёт', 'нужно сделать 50 карточек до пятницы'), '50');
  assert.equal(d?.where, 'description', 'в описании');
  assert.ok(d.snippet.includes('50 карточек'), 'отрывок с совпадением');
  assert.equal(searchHit(t('50', 'Любая'), '#50')?.where, 'id', 'по номеру');
  assert.deepEqual(findIn('Написать 50 текстов', '50'), { at: 9, len: 2 }, 'позиция для подсветки');
  assert.equal(findIn('Правка СТАТЕЙ', 'статей')?.at, 7, 'без учёта регистра');
  assert.equal(matches(t('1201', 'правки статей', 'https://docs.google.com/d/Y50x'), { ...base, search: '50' }), false, 'фильтр доски не берёт «правки статей»');
  // #5114: по номеру задача находится поверх «Мои задачи», ролей и «только в работе»
  const mine = { mode: 'both', userId: '1', roles: ['doing', 'helping', 'delegated', 'watching'], inWorkOnly: true, quick: ['overdue'] };
  const foreign = { ...t('5114', 'Чужая задача'), assignee_id: '9', created_by: '9', closed_at: '2026-11-01' };
  assert.equal(matches(foreign, { ...mine, search: '5114' }), true, 'номер находит чужую и закрытую');
  assert.equal(matches(foreign, { ...mine, search: '#5114' }), true, 'и с решёткой');
  assert.equal(matches(foreign, { ...mine, search: '511' }), false, 'часть номера — не номер');
  assert.equal(matches(foreign, { ...mine, search: 'Чужая' }), false, 'текст срез не расширяет');
});

test('#1233: из сказанного — строка поиска', async () => {
  const { voiceQuery } = await load('lib/voice-query.ts');
  for (const [said, want] of [['Найди сделку Вектор.', 'Вектор'], ['найди мне задачу про сайт', 'про сайт'], ['Вектор.', 'Вектор'],
    ['Открой проект «QEVO».', 'QEVO'], ['Какие задачи просрочены?', 'Какие задачи просрочены?'], ['Find task landing page.', 'landing page'],
    ['Покажите клиентскую базу', 'клиентскую базу'], ['найди задачу', 'задачу'], ['Показатели недели', 'Показатели недели']]) assert.equal(voiceQuery(said), want, said);
});

test('#5117 п. 1: поиск услуг бота по основе слова', async () => {
  const { matchesWords, stemRu } = await load('components/anthill/bot-services.ts');
  assert.equal(stemRu('встречей'), stemRu('встреча'), 'одна основа у падежей');
  for (const title of ['Справка перед встречей', 'Итоги встречи', 'Протокол встречи', 'Перенести встречи', 'Встреча с клиентом']) {
    assert.ok(matchesWords('встреча', title), `«встреча» находит «${title}»`);
  }
  assert.ok(matchesWords('письмо', 'Важные письма за день'), '«письмо» находит «письма»');
  assert.ok(matchesWords('отчёт', 'Сводка отчетов сотрудников'), 'ё и е не различаются, «отчёт» → «отчетов»');
  assert.ok(matchesWords('задачи', 'Поставить задачу'), '«задачи» → «задачу»');
  assert.ok(matchesWords('встр', 'Итоги встречи'), 'начало слова тоже находит');
  assert.equal(matchesWords('письмо', 'Итоги встречи'), false, 'чужое слово не находит');
  assert.equal(matchesWords('а', 'Итоги встречи'), false, 'одна буква — не запрос');
});

let failed = 0;
for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ПРОВАЛ ${name}`);
    console.log(`         ${e.message.split('\n')[0]}`);
  }
}

console.log(`\nлогика: проверок ${cases.length}, провалов ${failed}`);
process.exit(failed ? 1 : 0);
