import { startDueText } from './sprints.scheduler';
import { burndown, daysLeft, dow, firstSprint, forecastLeft, isoWeek, loadTone, overlaps, readiness, sameConclusion, sizeAdvice, sprintDays, sprintName, sprintRange, tempoFromClosed } from './sprint-rules';

describe('#5079 спринты: правила', () => {
  it('номер недели и имя по шаблону', () => {
    expect(isoWeek('2026-11-23')).toBe(48);
    expect(isoWeek('2026-01-01')).toBe(1);
    expect(sprintName('Спринт {номер недели}', '2026-11-23')).toBe('Спринт 48');
    expect(sprintName('Неделя {номер}', '2026-11-30')).toBe('Неделя 49');
    // #5398 п. 5: порядковый номер и даты; имя без подстановок не повторяется
    process.env.APP_LOCALE = 'en';
    expect(sprintName('Sprint {n} — {dates}', '2026-12-24', { seq: 2, ends: '2026-12-30' })).toBe('Sprint 2 — Dec 24–30');
    expect(sprintName('Sprint {week number}', '2026-11-23')).toBe('Sprint 48');
    expect(sprintName('Sprint 1 — Dec 17–23', '2026-12-24', { seq: 2 })).toBe('Sprint 1 — Dec 17–23 #2');
    delete process.env.APP_LOCALE;
  });

  it('даты: старт в пн — до пт; две недели — до пт следующей; другой день — до дня перед стартом', () => {
    expect(dow('2026-11-23')).toBe(1);
    expect(sprintRange({ from: '2026-11-23', startDow: 1, weeks: 1 })).toEqual({ starts: '2026-11-23', ends: '2026-11-27' });
    expect(sprintRange({ from: '2026-11-24', startDow: 1, weeks: 2 })).toEqual({ starts: '2026-11-30', ends: '2026-12-11' });
    expect(sprintRange({ from: '2026-11-23', startDow: 3, weeks: 1 })).toEqual({ starts: '2026-11-25', ends: '2026-12-01' });
    expect(overlaps({ starts: '2026-11-23', ends: '2026-11-27' }, { starts: '2026-11-27', ends: '2026-12-01' })).toBe(true);
    expect(overlaps({ starts: '2026-11-23', ends: '2026-11-27' }, { starts: '2026-11-30', ends: '2026-12-04' })).toBe(false);
    expect(daysLeft('2026-11-27', '2026-11-26')).toBe(2);
  });

  it('загрузка: запас / полностью / перегруз', () => {
    expect(loadTone(5, 6)).toEqual({ tone: 'ok', over: 0 });
    expect(loadTone(6, 6)).toEqual({ tone: 'full', over: 0 });
    expect(loadTone(7, 5)).toEqual({ tone: 'over', over: 2 });
    expect(tempoFromClosed(0)).toBe(1);
    expect(tempoFromClosed(24)).toBe(6);
  });

  it('график: идеал к нулю, факт по дням с добавленными, будущее пусто', () => {
    const days = sprintDays('2026-11-23', '2026-11-27');
    expect(days).toHaveLength(5);
    const pts = burndown({
      days, today: '2026-11-25', planned: 4,
      tasks: [
        { addedOn: null, removedOn: null, doneOn: '2026-11-23' },
        { addedOn: null, removedOn: null, doneOn: '2026-11-25' },
        { addedOn: null, removedOn: null, doneOn: null },
        { addedOn: null, removedOn: '2026-11-24', doneOn: null },
        { addedOn: '2026-11-24', removedOn: null, doneOn: null },
      ],
    });
    expect(pts.map((p) => p.ideal)).toEqual([4, 3, 2, 1, 0]);
    expect(pts.map((p) => p.fact)).toEqual([3, 3, 2, null, null]);
    expect(forecastLeft(pts)).toBe(1);
  });

  it('совет по объёму и готовность задачи', () => {
    expect(sizeAdvice([10, 12, 11, 13, 12])).toMatch(/10-13 задач.*12-13 задач/);
    expect(sizeAdvice([12])).toBeNull();
    expect(readiness({ description: 'Описание задачи достаточно длинное', points: 5 }, 'points')).toBe('ready');
    expect(readiness({ description: 'x', points: null }, 'points')).toBe('need_estimate');
    expect(readiness({ description: '', points: 3 }, 'points')).toBe('need_description');
  });
});

describe('#5197: уведомление о старте и подсказка по рискам', () => {
  const NOW = Date.UTC(2026, 11, 9, 6, 0);
  it('срок в прошлом — «просрочена», будущий — день и дата без часов', () => {
    expect(startDueText('2026-12-03T13:42:00Z', 'Europe/Moscow', NOW)).toBe(', просрочена с 3 дек.');
    expect(startDueText('2026-12-10T13:42:00Z', 'Europe/Moscow', NOW)).toMatch(/^ до чт, 10 дек\.$/);
    expect(startDueText(null, 'Europe/Moscow', NOW)).toBe('');
  });
});

describe('#5267: советы и ретро не противоречат цифрам', () => {
  it('velocity 0 — «данных пока мало», а не «планируйте на 0»', () => {
    const a = sizeAdvice([0, 0, 0], 'очков');
    expect(a).toContain('Данных пока мало');
    expect(a).not.toMatch(/на 0/);
  });
});

describe('#5660: повтор вывода и первый спринт', () => {
  const A = 'В следующем спринте проверить метатеги лендинга и зафиксировать результат в ТЕСТ 04.';
  it('тот же вывод другими словами — повтор', () => {
    expect(sameConclusion(A, 'В спринте 52 проверить метатеги лендинга и зафиксировать результат в ТЕСТ 04.')).toBe(true);
    expect(sameConclusion('In the next sprint, check landing page meta tags', 'In sprint 52 check landing page meta tags')).toBe(true);
  });
  it('другой вывод — не повтор', () => {
    expect(sameConclusion(A, 'На планировании спринта 50 разобрать пять оставшихся задач: назначить каждой исполнителя.')).toBe(false);
    expect(sameConclusion(A, 'Проверить метатеги блога')).toBe(false);
  });
  it('в выходные первый спринт — следующая неделя, в рабочие дни — текущая', () => {
    expect(firstSprint('2026-12-26', 1, 1)).toEqual({ starts: '2026-12-28', ends: '2027-01-01' });
    expect(isoWeek(firstSprint('2026-12-26', 1, 1).starts)).toBe(53);
    expect(firstSprint('2026-12-23', 1, 1)).toEqual({ starts: '2026-12-21', ends: '2026-12-25' });
    expect(firstSprint('2026-12-27', 3, 1)).toEqual({ starts: '2026-12-23', ends: '2026-12-29' });
  });
});
