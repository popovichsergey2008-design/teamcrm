import { matchQa } from '../../support/qa-match';
import qaBase from '../../support/qa-base.data.json';
import { maskPII } from '../../ai/pii';
import { applyKbFix, KB_FIXES } from '../../knowledge/platform-kb-fixes';
import { anchored, nextRun, parseSchedule, scheduleLabel } from '../schedule-ru';
import { asksHow, decide } from '../tool-policy';
import { ANSWER_RULES } from '../bot-prompts';
import { fastCommand } from './fast-rules';

const tool = (q: string) => (fastCommand(q, 'member') as { tool?: string } | null)?.tool ?? null;

describe('#5606: официальная почта видна, личная скрыта', () => {
  it('info@qevo.one остаётся, в том числе в конце фразы', () => {
    expect(maskPII('Пишите на info@qevo.one. Спасибо').masked).toBe('Пишите на info@qevo.one. Спасибо');
    expect(maskPII('Почта: Info@QEVO.one').masked).toContain('Info@QEVO.one');
  });
  it.each(['ivan@mail.ru', 'boris@qevo.one', 'myinfo@qevo.one', 'info@qevo.one.evil.ru'])('%s — скрыт', (m) => {
    expect(maskPII(`пишите ${m}`).masked).toBe('пишите [EMAIL]');
  });
});

describe('#5607: общий текст о партнёрке — только на общий вопрос', () => {
  it.each(['Расскажи про партнёрскую программу', 'Партнёрская программа', 'Сколько получает партнёр?', 'Какой процент получает партнёр по партнёрской программе QEVO?'])('%s — проценты', (q) => expect(tool(q)).toBe('partner_program'));
  it.each(['Я обычное физлицо без ИП. Могу быть партнёром?', 'Можно мне самому зарегистрироваться по своей же партнёрской ссылке?', 'Когда выплачивают партнёрское вознаграждение?', 'Как стать партнёром?'])('%s — справочник', (q) => expect(tool(q)).toBe('how_to'));
  it.each(['Поставь задачу: позвонить партнёру', 'Что пишут наши партнёры в чате?', 'Кто контакт у партнёра Ромашка?'])('%s — не про программу', (q) => expect(['partner_program', 'how_to']).not.toContain(tool(q)));
  it('готовые ответы начинаются с «нет»', () => {
    for (const q of ['Я обычное физлицо без ИП. Могу быть партнёром?', 'Можно самому зарегистрироваться по своей партнёрской ссылке?']) expect(matchQa(q, qaBase as never)?.entry.answer).toMatch(/^Нет\./);
  });
});

describe('#5610: «как…» — объяснение, «раз в две недели» — раз в 14 дней', () => {
  it.each(['Как напоминать про закупку расходников каждые две недели?', 'Как не забывать про дату поставки на склад маркетплейса?', 'новенький выходит в понедельник, что ему в qevo подготовить'])('%s — объяснить', (q) => expect(asksHow(q)).toBe(true));
  it.each(['Напомни мне про закупку каждые две недели', 'Как закончу — напомни позвонить Ивану', 'Создай задачу: что подготовить новичку', 'Напомни, как приготовить отчёт', 'Подготовь бриф'])('%s — просьба', (q) => expect(asksHow(q)).toBe(false));
  it.each(['каждые две недели', 'раз в 2 недели', 'раз в две недели', 'каждые 2 недели', 'каждую вторую неделю'])('%s', (q) => expect(parseSchedule(q)).toEqual({ kind: 'biweekly', time: '09:00' }));
  it('время и день недели из фразы, подпись читается и разбирается обратно', () => {
    const s = parseSchedule('каждые две недели по пятницам в 17:00')!;
    expect(s).toEqual({ kind: 'biweekly', time: '17:00', weekday: 5 });
    expect(scheduleLabel(s)).toBe('раз в две недели по пятницам в 17:00');
    expect(parseSchedule(scheduleLabel(s))).toEqual(s);
  });
  it('шаг, которого не умеем, не превращается в «каждый день»', () => {
    for (const q of ['каждые 3 дня', 'раз в квартал', 'каждые два часа', 'раз в три недели']) expect(parseSchedule(q)).toBeNull();
    expect(parseSchedule('каждый день в 9')?.kind).toBe('daily');
    expect(parseSchedule('раз в неделю')?.kind).toBe('weekly');
  });
  it('шаг ровно 14 дней от первого раза, и после запуска тоже', () => {
    const now = new Date('2026-12-25T08:00:00Z');
    const first = new Date('2027-01-07T06:00:00Z');
    const s = anchored(parseSchedule('каждые две недели')!, now, 'Europe/Moscow', first);
    expect(s.from).toBe('2027-01-07');
    expect(nextRun(s, first, 'Europe/Moscow').toISOString()).toBe('2027-01-21T06:00:00.000Z');
    expect(nextRun(s, new Date('2027-01-21T06:00:05Z'), 'Europe/Moscow').toISOString()).toBe('2027-02-04T06:00:00.000Z');
    const own = anchored(parseSchedule('раз в две недели по пятницам в 17:00')!, now, 'Europe/Moscow');
    expect(own.from).toBe('2026-12-25');
    expect(nextRun(own, new Date('2026-12-25T14:00:01Z'), 'Europe/Moscow').toISOString()).toBe('2027-01-08T14:00:00.000Z');
  });
  it('повторяющееся напоминание — сначала карточкой', () => {
    const auto = { self: 'auto', others: 'auto', outside: 'auto' } as never;
    expect(decide('create_reminder', { text: 'x', repeat: { kind: 'daily' } }, auto)).toBe('confirm');
  });
});

describe('#5608, #5609, #5611, #5612: ответы не спорят с приложением', () => {
  const base = qaBase as { id: string; answer: string }[];
  it('в готовых ответах нет того, чего нет в QEVO', () => {
    const wrong = base.filter((e) => /диаграмме Ганта|, Гант|Есть REST API|Яндекс Диск|только в тарифе «Расширенный»|редварительн|50–69 — риск|через 90 дней|Диадок/.test(e.answer));
    expect(wrong.map((e) => e.id)).toEqual([]);
    expect(new Set(base.map((e) => e.id)).size).toBe(base.length);
  });
  it('правило бота: раздел «Клиенты» есть, учёта денег нет', () => {
    expect(ANSWER_RULES).toContain('раздел «Клиенты»');
    expect(ANSWER_RULES).not.toMatch(/раздела CRM в QEVO пока нет/);
  });
  it('правка базы знаний применяется один раз', () => {
    for (const fix of KB_FIXES.slice(1)) {
      const body = [`| 43 | Роли | ответ | x |`, ...fix.replace.map(([from]) => from)].join('\n');
      const out = applyKbFix(body, fix)!;
      expect(out).not.toBeNull();
      expect([fix.slug, applyKbFix(out, fix)]).toEqual([fix.slug, null]);
    }
  });
});
