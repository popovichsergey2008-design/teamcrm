import { entityQuery, matchPages, nameMatches, navTarget, navText, personMatches, splitCombined, stem, words } from './nav-rules';

/** 30 фраз-переходов из ТЗ #5118 (п. 1, «готово, когда»): раздел или вид — по словарю, без модели. */
const PHRASES: [string, string][] = [
  ['календарь на неделю', '/calendar?view=week'],
  ['открой календарь', '/calendar'],
  ['покажи календарь на месяц', '/calendar?view=month'],
  ['календарь на сегодня', '/calendar?view=day'],
  ['канбан', '/projects'],
  ['входящие на проверку', '/inbox'],
  ['открой входящие', '/inbox'],
  ['входящие ИИ', '/inbox/ai'],
  ['журнал агента', '/secretary/journal'],
  ['отложенные', '/inbox/snoozed'],
  ['мои задачи', '/tasks'],
  ['что я поручил', '/tasks/delegated'],
  ['все задачи компании', '/tasks/all'],
  ['открой задачи', '/tasks'],
  ['проекты', '/projects'],
  ['спринты', '/projects/sprints'],
  ['открой скрам', '/projects/scrum'],
  ['встречи', '/meetings'],
  ['перейди в чаты', '/chat'],
  ['фокус дня', '/focus'],
  ['стикеры', '/stickers'],
  ['новости', '/news'],
  ['пульс команды', '/radar'],
  ['клиенты', '/clients'],
  ['отчёты', '/settings/reports'],
  ['тариф', '/settings/billing'],
  ['интеграции', '/settings/integrations'],
  ['команда и пространство', '/settings/team'],
  ['безопасность', '/settings/security'],
  ['личный кабинет', '/settings'],
];

describe('переходы без нейросети (#5118 п. 1)', () => {
  it('30 фраз из ТЗ — каждая ведёт на свой адрес', () => {
    for (const [phrase, path] of PHRASES) {
      const { target } = navTarget(phrase);
      const hits = matchPages(target, 'owner');
      expect({ phrase, path: hits[0]?.path }).toEqual({ phrase, path });
    }
  });

  it('глагол и обращение снимаются, глагол запоминается', () => {
    expect(navTarget('Бот, открой мне, пожалуйста, календарь на неделю')).toEqual({ target: 'календарь на неделю', verb: true });
    expect(navTarget('календарь')).toEqual({ target: 'календарь', verb: false });
    expect(navTarget('покажи задачи Глеба').target).toBe('задачи глеба');
  });

  it('фраза с лишними словами — не переход (это вопрос боту)', () => {
    expect(matchPages('задачи глеба', 'owner')).toEqual([]);
    expect(matchPages('сколько задач у алины просрочено', 'owner')).toEqual([]);
    expect(matchPages('календарь на следующей неделе с учётом отпуска', 'owner')).toEqual([]);
  });

  it('падежи: «в календаре», «во входящих», «к задачам»', () => {
    expect(matchPages(navTarget('перейди в календаре').target, 'owner')[0]?.path).toBe('/calendar');
    expect(matchPages(navTarget('открой во входящих').target, 'owner')[0]?.path).toBe('/inbox');
    expect(matchPages(navTarget('к задачам').target, 'owner')[0]?.path).toBe('/tasks');
  });

  it('«Пульс команды» — не для сотрудника', () => {
    expect(matchPages('пульс команды', 'member')).toEqual([]);
    expect(matchPages('пульс команды', 'manager')[0]?.path).toBe('/radar');
  });

  it('что именно открыть: задача, проект, человек, чат, просто название', () => {
    expect(entityQuery('задачу 5118')).toEqual({ kind: 'task', id: '5118' });
    expect(entityQuery('#5118')).toEqual({ kind: 'task', id: '5118' });
    expect(entityQuery('доска Сайта')).toEqual({ kind: 'project', q: 'сайта' });
    expect(entityQuery('проект QEVO')).toEqual({ kind: 'project', q: 'qevo' });
    expect(entityQuery('чат с Олей')).toEqual({ kind: 'person', q: 'олей' });
    expect(entityQuery('чат маркетинг')).toEqual({ kind: 'chat', q: 'маркетинг' });
    expect(entityQuery('Сайт')).toEqual({ kind: 'any', q: 'сайт' });
  });

  it('названия в падежах: «Сайта» → «Сайт» и «Сайт клиента»; «Маркетинга» → «Маркетинг»', () => {
    expect(nameMatches('сайта', 'Сайт')).toBe(true);
    expect(nameMatches('сайта', 'Сайт клиента')).toBe(true);
    expect(nameMatches('маркетинга', 'Маркетинг')).toBe(true);
    expect(nameMatches('сайта', 'Стоматология')).toBe(false);
  });

  it('имена в падежах и уменьшительные: «Олей» — Ольга и Олег, «Глебу» — Глеб', () => {
    expect(personMatches('олей', 'Ольга Иванова')).toBe(true);
    expect(personMatches('олей', 'Олег Петров')).toBe(true);
    expect(personMatches('глебу', 'Глеб Сидоров')).toBe(true);
    expect(personMatches('глебу', 'Алина Глебова')).toBe(false);
    expect(personMatches('с', 'Сергей')).toBe(false);
  });

  it('две просьбы в одной фразе: переход и дело', () => {
    expect(splitCombined('доска сайта и поставь Глебу задачу проверить формы')).toEqual({ nav: 'доска сайта', rest: 'поставь Глебу задачу проверить формы' });
    expect(splitCombined('что у нас с продажами и маркетингом')).toBeNull();
  });

  it('основы и пустые слова', () => {
    expect(stem('задачу')).toBe('задач');
    expect(stem('календаре')).toBe('календар');
    expect(words('мой календарь на неделю')).toEqual(['календарь', 'неделю']);
    expect(navText([{ title: 'Календарь · неделя' }])).toBe('Календарь · неделя — открыть?');
  });
});
