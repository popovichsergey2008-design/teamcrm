import { buildRegistry, normalizeScope, normalizeScopes, REGISTRY_PAGE_SIZE } from './task-registry';

/**
 * Условия выборки ошибаются молча: потерянный срез покажет чужие задачи, сбитая
 * нумерация $-параметров подставит срок в поле проекта. Ни то, ни другое не роняет
 * запрос — видно только по неверному списку на экране. Поэтому проверяем сборку.
 */

const DAY_END = '2026-09-03T20:59:59.000Z';
const base = { dayEnd: DAY_END };

describe('buildRegistry: срезы', () => {
  it('«Делаю» — только исполнитель, помощь сюда не попадает', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'doing' });
    expect(q.where).toContain('t.assignee_id = $2');
    expect(q.where).not.toContain("tp.role = 'co_assignee'");
  });

  it('«Помогаю» — только соисполнитель', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'helping' });
    expect(q.where).toContain("tp.role = 'co_assignee'");
    expect(q.where).not.toContain('t.assignee_id = $2');
  });

  it('старое «Мне» из сохранённых ссылок — и исполнитель, и соисполнитель', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'mine' });
    expect(q.where).toContain('t.assignee_id = $2');
    expect(q.where).toContain("tp.role = 'co_assignee'");
  });

  it('«От меня» не включает задачи, поставленные самому себе', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'delegated' });
    expect(q.where).toContain('t.created_by = $2');
    expect(q.where).toContain('t.assignee_id <> $2');
  });

  it('«Наблюдаю» — только участие наблюдателем', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'watching' });
    expect(q.where).toContain("tp.role = 'watcher'");
    expect(q.where).not.toContain('t.assignee_id = $2');
  });

  it('«Все» не ограничивает роль, но остаётся внутри организации', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'all' });
    expect(q.where).toContain('t.tenant_id = $1');
    expect(q.where).not.toContain('$2');
  });

  it('неизвестный срез — это «Делаю», а не «все задачи компании»', () => {
    expect(normalizeScope('everything')).toBe('doing');
    expect(normalizeScope(null)).toBe('doing');
    expect(normalizeScope('all')).toBe('all');
  });
});

describe('buildRegistry: фильтры', () => {
  it('в работе — только живые задачи в живых проектах', () => {
    const q = buildRegistry('1', '7', base);
    expect(q.where).toContain('t.closed_at IS NULL');
    expect(q.where).toContain("p.status <> 'archived'");
  });

  it('сняли «В работе» — видно и завершённое, и архивные проекты', () => {
    const q = buildRegistry('1', '7', { ...base, closed: true });
    expect(q.where).not.toContain('t.closed_at IS NULL');
    expect(q.where).not.toContain("p.status <> 'archived'");
  });

  it('«без исполнителя» — это IS NULL, а не сравнение со строкой', () => {
    const q = buildRegistry('1', '7', { ...base, assigneeId: 'none' });
    expect(q.where).toContain('t.assignee_id IS NULL');
    expect(q.params).toEqual(['1', '7', DAY_END]);
  });

  it('фильтры подставляются параметрами и нумеруются по порядку', () => {
    const q = buildRegistry('1', '7', { ...base, projectId: '12', assigneeId: '9', priority: 'high' });
    expect(q.where).toContain('t.project_id = $4');
    expect(q.where).toContain('t.assignee_id = $5');
    // #5253: соисполнитель тоже находится
    expect(q.where).toContain("tpa.user_id = $5 AND tpa.role = 'co_assignee'");
    expect(q.where).toContain('t.priority = $6');
    expect(q.params).toEqual(['1', '7', DAY_END, '12', '9', 'high']);
  });

  it('#4735: несколько проектов через запятую — одним параметром-массивом, мусор отбрасывается', () => {
    const q = buildRegistry('1', '7', { ...base, projectId: '12, 15,x;DROP,31' });
    expect(q.where).toContain('t.project_id = ANY($4::bigint[])');
    expect(q.params).toEqual(['1', '7', DAY_END, ['12', '15', '31']]);
  });

  it('выдуманный приоритет не попадает в запрос', () => {
    const q = buildRegistry('1', '7', { ...base, priority: 'сверхсрочно' });
    expect(q.where).not.toContain('t.priority');
    expect(q.params).toHaveLength(3);
  });

  it('сроки считаются от присланного конца суток', () => {
    expect(buildRegistry('1', '7', { ...base, due: 'overdue' }).where)
      .toContain("t.deadline_at < $3::timestamptz - interval '1 day'");
    expect(buildRegistry('1', '7', { ...base, due: 'week' }).where)
      .toContain("interval '7 days'");
    expect(buildRegistry('1', '7', { ...base, due: 'none' }).where)
      .toContain('t.deadline_at IS NULL');
    // «any» не должен дописывать условий по сроку вообще
    expect(buildRegistry('1', '7', { ...base, due: 'any' }).where).not.toContain('deadline_at');
  });
});

describe('buildRegistry: поиск', () => {
  it('текст ищется по названию параметром, а не подстановкой', () => {
    const q = buildRegistry('1', '7', { ...base, q: "макет'; DROP" });
    expect(q.where).toContain('t.title ILIKE $4');
    expect(q.where).not.toContain('DROP');
    expect(q.params[3]).toBe("%макет'; DROP%");
  });

  it('целое число ищется ещё и как номер задачи — поверх среза «мои» и фильтра «в работе» (#5114)', () => {
    const q = buildRegistry('1', '7', { ...base, q: '1232' });
    expect(q.where).toContain('t.id = $4::bigint');
    expect(q.params).toEqual(['1', '7', DAY_END, '1232', '%1232%']);
    // срез по роли и «только незакрытые» не прячут задачу, найденную по номеру
    expect(q.where).toContain("(p.status <> 'archived' OR t.id = $4::bigint)");
    expect(q.where).toContain('(t.closed_at IS NULL OR t.id = $4::bigint)');
    expect(q.where).toMatch(/\) OR t\.id = \$4::bigint\)\n/);
  });

  it('текст без номера срез не расширяет', () => {
    const q = buildRegistry('1', '7', { ...base, q: 'макет' });
    expect(q.where).toContain("p.status <> 'archived'");
    expect(q.where).not.toContain('OR t.id');
  });

  it('число длиннее bigint по номеру не ищется — иначе переполнение роняет запрос', () => {
    const q = buildRegistry('1', '7', { ...base, q: '1'.repeat(25) });
    expect(q.where).not.toContain('::bigint');
  });

  it('пробелы поиском не считаются', () => {
    expect(buildRegistry('1', '7', { ...base, q: '   ' }).where).not.toContain('ILIKE');
  });
});

describe('buildRegistry: сортировка и страницы', () => {
  it('завершённые всегда в конце, задачи без срока — тоже', () => {
    const q = buildRegistry('1', '7', base);
    expect(q.orderBy.startsWith('t.closed_at IS NOT NULL')).toBe(true);
    expect(q.orderBy).toContain('NULLS LAST');
  });

  it('сортировка по проекту идёт по имени, а не по идентификатору', () => {
    expect(buildRegistry('1', '7', { ...base, sort: 'project' }).orderBy).toContain('lower(p.name) ASC');
  });

  it('сортировка по столбцу: регистр не разводит одинаковые слова, направление слушается', () => {
    expect(buildRegistry('1', '7', { ...base, sort: 'title' }).orderBy).toContain('lower(t.title) ASC');
    expect(buildRegistry('1', '7', { ...base, sort: 'title', dir: 'desc' }).orderBy).toContain('lower(t.title) DESC');
    expect(buildRegistry('1', '7', { ...base, sort: 'status' }).orderBy).toContain('lower(bc.name) ASC');
    expect(buildRegistry('1', '7', { ...base, sort: 'assignee' }).orderBy).toContain('lower(ua.full_name) ASC');
    expect(buildRegistry('1', '7', { ...base, sort: 'manager', dir: 'desc' }).orderBy).toContain('lower(um.full_name) DESC');
    // Пустые клетки — всегда в конце, в обе стороны: иначе они закрывают собой начало списка.
    expect(buildRegistry('1', '7', { ...base, sort: 'assignee', dir: 'desc' }).orderBy).toContain('NULLS LAST');
  });

  it('мусор в направлении считается возрастанием', () => {
    expect(buildRegistry('1', '7', { ...base, sort: 'title', dir: 'вниз' }).orderBy)
      .toBe(buildRegistry('1', '7', { ...base, sort: 'title' }).orderBy);
  });

  it('неизвестная сортировка — по сроку', () => {
    expect(buildRegistry('1', '7', { ...base, sort: 'rand()' }).orderBy)
      .toBe(buildRegistry('1', '7', base).orderBy);
  });

  it('страницы считаются от единицы, мусор не уводит в отрицательный сдвиг', () => {
    expect(buildRegistry('1', '7', base).offset).toBe(0);
    expect(buildRegistry('1', '7', { ...base, page: 3 }).offset).toBe(2 * REGISTRY_PAGE_SIZE);
    expect(buildRegistry('1', '7', { ...base, page: -5 }).offset).toBe(0);
    expect(buildRegistry('1', '7', { ...base, page: 1.7 }).offset).toBe(0);
  });
});

describe('несколько ролей сразу', () => {
  it('роли объединяются через ИЛИ — это «мои задачи» целиком', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'doing,delegated,watching' });
    expect(q.where).toContain(' OR ');
    expect(q.where).toContain('t.assignee_id = $2');
    expect(q.where).toContain('t.created_by = $2');
    expect(q.where).toContain("tp.role = 'watcher'");
  });

  it('«все задачи компании» перекрывают остальные галочки', () => {
    expect(normalizeScopes('all,doing,helping')).toEqual(['all']);
  });

  it('мусор отбрасывается, а пустой выбор — это «делаю», а не пустой экран', () => {
    expect(normalizeScopes('doing,выдумка,,helping')).toEqual(['doing', 'helping']);
    expect(normalizeScopes('')).toEqual(['doing']);
    expect(normalizeScopes(null)).toEqual(['doing']);
    // повтор роли не должен удваивать условие в запросе
    expect(normalizeScopes('doing,doing')).toEqual(['doing']);
  });
});

describe('buildRegistry: предпросмотр созданных', () => {
  it('номера задач — отдельным параметром, мусор отброшен', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'all', closed: true, ids: '15,x,16' });
    expect(q.where).toMatch(/t\.id = ANY\(\$\d+::bigint\[\]\)/);
    expect(q.params).toContainEqual(['15', '16']);
  });

  it('без номеров условие не появляется', () => {
    const q = buildRegistry('1', '7', { ...base, scope: 'all' });
    expect(q.where).not.toContain('t.id = ANY');
  });
});

describe('#5222: поиск задач по основам слов', () => {
  it('«шапку сайта» — основы «шапк» и «сайт»; служебные слова выпадают', () => {
    const { searchStems } = jest.requireActual('./task-registry');
    expect(searchStems('шапку сайта')).toEqual(['шапк', 'сайт']);
    expect(searchStems('задача про лендинг')).toEqual(['задач', 'лендинг']);
    expect(searchStems('42')).toEqual([]);
  });
});
