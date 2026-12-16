import { parsePeriod, reportText } from './work-report';

const tz = 'Europe/Moscow';
const now = new Date('2026-12-15T09:00:00Z'); // вт 15.12, 12:00 МСК
const msk = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(d);
const span = (t: string) => { const p = parsePeriod(t, now, tz); return `${msk(p.from)} … ${msk(p.to)}`; };

describe('#5282: период отчёта', () => {
  it('прошлая неделя — пн–вс', () => expect(span('отчёт за прошлую неделю')).toBe('2026-12-07 00:00 … 2026-12-14 00:00'));
  it('даты 7–13.12 и «с 1.12 по 15.12»', () => {
    expect(span('отчёт за 7–13.12')).toBe('2026-12-07 00:00 … 2026-12-14 00:00');
    expect(span('с 1.12 по 15.12')).toBe('2026-12-01 00:00 … 2026-12-16 00:00');
  });
  it('за ноябрь, прошлый месяц, эта неделя, за неделю', () => {
    expect(span('за ноябрь')).toBe('2026-11-01 00:00 … 2026-12-01 00:00');
    expect(span('за прошлый месяц')).toBe('2026-11-01 00:00 … 2026-12-01 00:00');
    // #5311: «эта неделя» — понедельник–воскресенье
    expect(span('за эту неделю')).toBe('2026-12-14 00:00 … 2026-12-21 00:00');
    expect(span('за 14–20 декабря 2026 года')).toBe('2026-12-14 00:00 … 2026-12-21 00:00');
    expect(span('за 1-15 декабря')).toBe('2026-12-01 00:00 … 2026-12-16 00:00');
    expect(span('отчёт о проделанной работе за неделю')).toBe('2026-12-09 00:00 … 2026-12-16 00:00');
  });
});

describe('#5282: текст отчёта', () => {
  it('три блока: сделано с датой, в работе со сроком, просрочено', () => {
    const p = parsePeriod('за ноябрь', now, tz);
    const t = reportText('Вера', p, [{ id: '4918', title: 'Тестировщик', projectId: '153', projectName: 'Учебный', doneAt: new Date('2026-11-18T14:23:00Z') }],
      [{ id: '4914', title: 'Обложка', projectId: '153', projectName: 'Учебный', deadlineAt: new Date('2026-12-20T15:00:00Z') },
        { id: '4930', title: 'Баннер', projectId: '153', projectName: 'Учебный', deadlineAt: new Date('2026-12-10T15:00:00Z') }], now, tz, 'https://app.qevo.one');
    expect(t).toContain('**Сделано · 1**');
    expect(t).toContain('#4918 Тестировщик](https://app.qevo.one/projects/153/task/4918) — готово 18.11');
    expect(t).toContain('**В работе · 2**');
    expect(t).toContain('срок 10.12, 18:00 (просрочена)'); // #5311: время, если не конец дня
    expect(t).toContain('срок 20.12');
    expect(t).toContain('**Просрочено · 1**');
    expect(t).toContain('срок был 10.12, 18:00');
  });
});
