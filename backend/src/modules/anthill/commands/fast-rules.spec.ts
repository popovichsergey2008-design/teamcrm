import { fastCommand, localDay, statusOf } from './fast-rules';
import { parsePeriod } from './work-report';

const when = { now: new Date('2026-12-02T09:00:00Z'), tz: 'Europe/Moscow' };
const tool = (text: string, role = 'owner'): { tool: string; params: Record<string, unknown> } | null => {
  const f = fastCommand(text, role, when);
  return f?.kind === 'tool' ? { tool: f.tool, params: f.params } : null;
};

describe('команды разделов без планировщика (#5118 п. 2)', () => {
  it('таблица ТЗ: каждая фраза — свой инструмент', () => {
    expect(tool('Мой день')).toEqual({ tool: 'my_day_card', params: {} });
    expect(tool('Что сделать первым')?.tool).toBe('my_day_card');
    expect(tool('утренний брифинг')).toEqual({ tool: 'my_day', params: { kind: 'morning' } });
    expect(tool('Кто сейчас свободен')?.tool).toBe('team_status');
    expect(tool('Что ждёт меня')?.tool).toBe('waiting_for_me');
    expect(tool('Что на проверке')?.tool).toBe('waiting_for_me');
    expect(tool('Мои задачи на сегодня')).toEqual({ tool: 'tasks_today', params: {} });
    expect(tool('Что горит в проекте Сайт')).toEqual({ tool: 'search_tasks', params: { scope: 'all', due: 'overdue', project: 'сайт' } });
    expect(tool('что горит', 'member')).toEqual({ tool: 'search_tasks', params: { scope: 'mine', due: 'overdue' } });
    expect(tool('Что я пропустил')?.tool).toBe('whats_missed');
    expect(tool('Итоги созвона')?.tool).toBe('search_meetings');
    expect(tool('Гостевая ссылка')?.tool).toBe('guest_link');
    expect(tool('Найди окно на час')).toEqual({ tool: 'find_slots', params: { duration: 60 } });
    expect(tool('найди окно на полчаса завтра')).toEqual({ tool: 'find_slots', params: { duration: 30, from: '2026-12-03' } });
    expect(tool('Дай ссылку для записи')?.tool).toBe('booking_link');
    expect(tool('мои встречи сегодня')).toEqual({ tool: 'my_events', params: { from: '2026-12-02', to: '2026-12-02' } });
    expect(tool('Что зависло')?.tool).toBe('secretary_inbox');
    expect(tool('Кто что обещал')?.tool).toBe('secretary_inbox');
    expect(tool('Как дела у команды')?.tool).toBe('team_pulse');
    expect(tool('Кто перегружен')?.tool).toBe('team_pulse');
    expect(tool('Когда закончим проект Сайт')).toEqual({ tool: 'get_project', params: { project: 'сайт' } });
    expect(tool('Что нового')?.tool).toBe('news_today');
    expect(tool('Пригласи сотрудника')).toEqual({ tool: 'invite_link', params: { role: 'member' } });
    expect(tool('Выключи уведомления ночью')).toEqual({ tool: 'quiet_hours', params: { on: true } });
    expect(tool('Мой тариф')?.tool).toBe('my_plan');
    expect(tool('Моя реферальная ссылка')?.tool).toBe('referral');
    expect(tool('Сколько я заработал')?.tool).toBe('referral');
    // #5118 п. 9: просьбы новых услуг «Что умеет бот» узнаются правилами — без модели
    for (const [q, name] of [['Пульс команды', 'team_pulse'], ['Что зависло', 'secretary_inbox'], ['Кто что обещал', 'secretary_inbox'],
      ['Что нового', 'news_today'], ['Пригласи сотрудника', 'invite_link'], ['Тихие часы', 'quiet_hours'], ['Мой тариф', 'my_plan'],
      ['Моя реферальная ссылка', 'referral'], ['Партнёрская программа', 'partner_program']] as const) {
      expect([q, tool(q)?.tool]).toEqual([q, name]);
    }
    // #5222: состав команды и статусы
    expect(tool('Кто у нас в команде?')?.tool).toBe('team_people');
    expect(tool('Какой у меня сейчас статус?')).toEqual({ tool: 'team_people', params: { who: 'я' } });
    expect(tool('Какой статус у Глеба?')).toEqual({ tool: 'team_people', params: { who: 'глеба' } });
    // #5129: задачи на сегодня — как счётчик меню
    expect(tool('Сколько у меня задач со сроком сегодня?')?.tool).toBe('tasks_today');
    expect(tool('Задачи на сегодня')?.tool).toBe('tasks_today');
    // #5219: партнёр — не рефералка
    expect(tool('Какой процент получает партнёр по партнёрской программе QEVO?')?.tool).toBe('partner_program');
    expect(tool('Сколько получает партнёр и что дают 10 приведённых компаний?')?.tool).toBe('partner_program');
    expect(tool('Что даёт приглашение коллег?')?.tool).not.toBe('partner_program');
  });

  it('действия в приложении: инженер, звонок, почта, пространство, статус', () => {
    expect(fastCommand('Позови инженера', 'member', when)).toMatchObject({ kind: 'ui', action: 'support' });
    expect(fastCommand('Позвони команде', 'member', when)).toMatchObject({ kind: 'ui', action: 'call' });
    expect(fastCommand('Подключи почту', 'member', when)).toMatchObject({ kind: 'ui', action: 'connect_mail' });
    expect(fastCommand('Переключи на пространство Токеналфавит', 'member', when)).toEqual({ kind: 'space', name: 'токеналфавит' });
    expect(fastCommand('Поставь статус Фокус', 'member', when)).toMatchObject({ kind: 'status', status: 'busy' });
    expect(fastCommand('поставь статус отошёл', 'member', when)).toMatchObject({ kind: 'status', status: 'away' });
    expect(fastCommand('сними статус', 'member', when)).toMatchObject({ kind: 'status', status: null });
    expect(statusOf('не беспокоить')).toBe('busy');
    expect(statusOf('что-то странное')).toBeUndefined();
  });

  it('обращение к боту и «пожалуйста» не мешают', () => {
    expect(tool('Бот, мой день, пожалуйста')?.tool).toBe('my_day_card');
  });

  it('обычные вопросы — не команды, их планирует модель', () => {
    expect(fastCommand('Какие задачи у Алины просрочены?', 'owner', when)).toBeNull();
    expect(fastCommand('Поставь Глебу задачу проверить формы до пятницы', 'owner', when)).toBeNull();
    expect(fastCommand('Созвон завтра в 15 с Глебом', 'owner', when)).toBeNull();
    expect(fastCommand('что думаешь о сроках по проекту сайт', 'owner', when)).toBeNull();
  });

  it('день в поясе человека', () => {
    expect(localDay(new Date('2026-12-02T22:30:00Z'), 'Europe/Moscow')).toBe('2026-12-03');
    expect(localDay(new Date('2026-12-02T22:30:00Z'), 'Europe/Moscow', 1)).toBe('2026-12-04');
  });
});

describe('#5239: четыре действия словами', () => {
  it('фокус-таймер: минуты и задача из фразы, по умолчанию 25 минут', () => {
    expect(tool('Запусти фокус')).toEqual({ tool: 'focus_start', params: { minutes: 25 } });
    expect(tool('запусти фокус на 40 минут по задаче шапка сайта')).toEqual({ tool: 'focus_start', params: { minutes: 40, task: 'шапка сайта' } });
    expect(tool('включи помидор на полчаса')).toEqual({ tool: 'focus_start', params: { minutes: 30 } });
    expect(tool('начни фокус на час по задаче #5230')).toEqual({ tool: 'focus_start', params: { minutes: 60, task: '#5230' } });
    // свой статус «фокус» — по-прежнему статус, а не таймер
    expect(fastCommand('поставь статус фокус', 'member', when)?.kind).toBe('status');
  });
  it('команда проекта — участники проекта, «позвони команде» без проекта — вся команда', () => {
    expect(tool('Позвони команде проекта Сайт')).toEqual({ tool: 'call_project_team', params: { project: 'сайт' } });
    expect(tool('созвон с командой проекта QEVO демо')).toEqual({ tool: 'call_project_team', params: { project: 'qevo демо' } });
    expect(fastCommand('позвони команде', 'member', when)?.kind).toBe('ui');
  });
  it('плановая дата проекта: поставить и снять', () => {
    expect(tool('Поставь плановую дату проекта Сайт на 20 декабря')).toEqual({ tool: 'project_target_date', params: { project: 'сайт', date: '20 декабря' } });
    expect(tool('убери плановую дату проекта Сайт')).toEqual({ tool: 'project_target_date', params: { project: 'сайт', date: null } });
  });
  it('расход ИИ — свой инструмент; «что будет, если закончатся токены» — справочник', () => {
    expect(tool('Сколько ИИ израсходовано')).toEqual({ tool: 'ai_usage', params: {} });
    expect(tool('сколько осталось токенов')).toEqual({ tool: 'ai_usage', params: {} });
    expect(tool('расход ИИ')).toEqual({ tool: 'ai_usage', params: {} });
    expect(tool('Что будет, если закончатся токены ИИ?')?.tool).toBe('how_to'); // #5242: прямо в справочник
  });
});

describe('#5242: цена — расчётом, без модели', () => {
  it('сколько стоит на N человек', () => {
    expect(tool('Сколько стоит QEVO на 10 человек?')).toEqual({ tool: 'price_quote', params: { people: 10 } });
    expect(tool('сколько стоит на десять человек')).toEqual({ tool: 'price_quote', params: { people: 10 } });
    expect(tool('Сколько стоит QEVO?')).toEqual({ tool: 'price_quote', params: {} });
    expect(tool('какая цена для 5 пользователей')).toEqual({ tool: 'price_quote', params: { people: 5 } });
    expect(tool('сколько стоит подписка в год')).toEqual({ tool: 'price_quote', params: {} });
  });
});

describe('#5242: вопрос о продукте — сразу в справочник', () => {
  it('продукт — how_to; свои данные — планировщику', () => {
    expect(tool('Где хранятся данные QEVO?')?.tool).toBe('how_to');
    expect(tool('Как поставить задачу?')?.tool).toBe('how_to');
    expect(tool('Можно ли подключить почту Яндекс?')?.tool).toBe('how_to');
    expect(tool('Что будет, если закончатся токены ИИ?')?.tool).toBe('how_to');
    expect(tool('где задача про шапку сайта')).toBeNull();
    expect(tool('как дела у Глеба')).toBeNull();
    expect(tool('что у меня сегодня')?.tool).not.toBe('how_to');
    expect(tool('где мои просрочки')).toBeNull();
  });
});

describe('#5282: отчёт о работе — без модели', () => {
  const r = (t: string) => fastCommand(t, 'owner', when);
  it('отчёт за неделю и за даты', () => {
    expect(r('отчёт о проделанной работе за неделю')).toMatchObject({ tool: 'work_report', params: { period: 'за неделю' } });
    expect(r('отчёт за прошлую неделю')).toMatchObject({ tool: 'work_report', params: { period: 'за прошлую неделю' } });
    const f = r('отчет за 7–13.12') as unknown as { tool: string; params: { period: string } };
    expect(f.tool).toBe('work_report');
    // нормализованная фраза «7–13 12» разбирается тем же периодом
    expect(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow', dateStyle: 'short' }).format(parsePeriod(f.params.period, when.now, when.tz).from)).toBe('2026-12-07');
  });
});

describe('#5311: длинные запросы отчёта — без модели', () => {
  it('имя, проект и период разбираются', () => {
    expect(fastCommand('Отчёт о проделанной работе Веры по проекту «Демо Qevo — ролики» за эту неделю', 'owner'))
      .toEqual({ kind: 'tool', tool: 'work_report', params: { period: 'за эту неделю', assignee: 'веры', project: 'демо qevo — ролики' } });
    expect(fastCommand('Составь отчёт о проделанной работе Веры за 14–20 декабря 2026 года', 'owner'))
      .toEqual({ kind: 'tool', tool: 'work_report', params: { period: 'за 14–20 декабря 2026 года', assignee: 'веры' } });
  });
});


describe('#5487: частые вопросы — без модели', () => {
  it('«что у меня горит сегодня» — список на сегодня', () => {
    for (const t of ['Что у меня горит сегодня?', 'что у меня горит', 'Что горит сегодня?', 'что горит у меня на сегодня']) expect([t, tool(t)?.tool]).toEqual([t, 'tasks_today']);
  });
  it('просроченные задачи проекта', () => {
    expect(tool('Покажи просроченные задачи проекта «Демо Qevo — ролики»')).toEqual({ tool: 'search_tasks', params: { scope: 'all', due: 'overdue', project: 'демо qevo — ролики' } });
    expect(tool('какие просрочки по проекту Сайт', 'member')).toEqual({ tool: 'search_tasks', params: { scope: 'all', due: 'overdue', project: 'сайт' } });
    expect(tool('покажи мои просроченные задачи')).toEqual({ tool: 'search_tasks', params: { scope: 'mine', due: 'overdue' } });
    expect(tool('просроченные задачи', 'member')).toEqual({ tool: 'search_tasks', params: { scope: 'mine', due: 'overdue' } });
  });
  it('что нового в ТЗ', () => {
    expect(tool('Что нового в ТЗ по проекту QEVO за вчера?')).toEqual({ tool: 'hub_news', params: { period: 'вчера', only: 'spec', project: 'qevo' } });
    expect(tool('что нового в ТЗ за неделю')).toEqual({ tool: 'hub_news', params: { period: 'неделя', only: 'spec' } });
    expect(tool('что нового в тз по Tokenalphabet за сегодня')).toEqual({ tool: 'hub_news', params: { period: 'сегодня', only: 'spec', project: 'tokenalphabet' } });
    expect(tool('что нового')?.tool).toBe('news_today');
  });
});
