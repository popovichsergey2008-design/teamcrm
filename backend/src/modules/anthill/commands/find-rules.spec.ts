import { chatPeriod, pickChats, queryStems, specParts, stemHits } from './chat-find';
import { fastCommand } from './fast-rules';
import { nextSteps } from '../next-steps';

const when = { now: new Date('2026-12-23T12:00:00Z'), tz: 'Europe/Moscow' }; // среда
const run = (s: string) => fastCommand(s, 'owner', when) as { kind: string; tool: string; params: Record<string, unknown> } | null;

describe('#5505: вопросы без «Не нашёл»', () => {
  it.each([
    ['Какой статус у задачи 5488?', 'task_status', { taskId: '5488' }],
    ['Какой статус у задачи #5488?', 'task_status', { taskId: '5488' }],
    ['Статус #5488', 'task_status', { taskId: '5488' }],
    ['Покажи просроченные задачи проекта QEVO, где исполнитель Глеб', 'search_tasks', { scope: 'all', due: 'overdue', project: 'qevo', assignee: 'глеб' }],
    ['Покажи просроченные задачи проекта QEVO', 'search_tasks', { scope: 'all', due: 'overdue', project: 'qevo' }],
    ['Что писали в чате «Разработке QEVO Team» сегодня?', 'chat_period', { chat: 'разработке qevo team', period: 'сегодня' }],
    ['Что писали в чате «Разработке QEVO Team» вчера?', 'chat_period', { chat: 'разработке qevo team', period: 'вчера' }],
    ['Что писали в чате «Разработке QEVO Team» за неделю?', 'chat_period', { chat: 'разработке qevo team', period: 'за неделю' }],
    ['На какой баг жаловался Константин во вторник?', 'find_messages', { q: 'баг', author: 'константин', period: 'во вторник' }],
    ['Что я обещал?', 'promises', { side: 'mine' }],
    ['Что мне обещали?', 'promises', { side: 'theirs' }],
    ['#5118 п. 7: какое сочетание клавиш открывает панель по выделенному тексту?', 'task_spec', { taskId: '5118', item: '7', question: 'какое сочетание клавиш открывает панель по выделенному тексту?' }],
    ['#5118 п. 5: через сколько дней карточки уходят в историю?', 'task_spec', { taskId: '5118', item: '5', question: 'через сколько дней карточки уходят в историю?' }],
    ['Which tasks are overdue? Show people and due dates.', 'search_tasks', { scope: 'all', due: 'overdue' }],
    ['Show overdue tasks', 'search_tasks', { scope: 'all', due: 'overdue' }],
  ])('%s', (phrase, tool, params) => { expect(run(phrase)).toEqual({ kind: 'tool', tool, params }); });

  it('«Кто предложил вынести «Копировать ссылку»…» — поиск по словам', () => {
    expect(run('Кто предложил вынести «Копировать ссылку» в основное меню?')?.tool).toBe('find_messages');
    const stems = queryStems('Кто предложил вынести «Копировать ссылку» в основное меню?');
    const real = 'а можно пункт "копировать ссылку" вытащить из "Еще" в основной раздел контекстного меню? Мне кажется она более важна';
    expect(stemHits(real, stems)).toBeGreaterThanOrEqual(Math.ceil(stems.length * 0.4));
    expect(stemHits('надо скопировать договор', stems)).toBeLessThan(Math.ceil(stems.length * 0.4));
  });

  it('чат находится по названию в другой форме, похожие не путаются', () => {
    const chats = [{ title: 'РАЗРАБОТКА - Клиенты' }, { title: 'Разработке QEVO Team' }, { title: 'Демо Qevo — ролики' }, { title: null }];
    expect(pickChats(chats, 'Разработка QEVO Team')).toEqual([{ title: 'Разработке QEVO Team' }]);
    expect(pickChats(chats, 'разработке qevo team')).toEqual([{ title: 'Разработке QEVO Team' }]);
    expect(pickChats(chats, 'демо qevo')).toEqual([{ title: 'Демо Qevo — ролики' }]);
    expect(pickChats(chats, 'бухгалтерия')).toEqual([]);
  });

  it('дни считаются в поясе человека', () => {
    const p = (s: string) => { const r = chatPeriod(s, when.now, when.tz); return r && [r.from.toISOString(), r.to.toISOString()]; };
    expect(p('во вторник')).toEqual(['2026-12-21T21:00:00.000Z', '2026-12-22T21:00:00.000Z']);
    expect(p('вчера')).toEqual(['2026-12-21T21:00:00.000Z', '2026-12-22T21:00:00.000Z']);
    expect(p('22 декабря')).toEqual(['2026-12-21T21:00:00.000Z', '2026-12-22T21:00:00.000Z']);
    expect(p('в четверг')).toEqual(['2026-12-16T21:00:00.000Z', '2026-12-17T21:00:00.000Z']);
    expect(p('про договор')).toBeNull();
    expect(p('за неделю')).not.toBeNull();
  });

  it('пункт ТЗ находится далеко за первыми страницами', () => {
    const filler = Array.from({ length: 900 }, (_, i) => `Строка ${i} о другом разделе и его настройках`).join('\n');
    const doc = `${filler}\n7. Панель по выделенному тексту\nСочетание клавиш Ctrl+B открывает панель.\n8. Другое\nТекст`;
    const parts = specParts([{ name: 'a.docx', text: filler }, { name: 'tz.docx', text: doc }], 'какое сочетание клавиш открывает панель по выделенному тексту?', '7');
    expect(parts[0].text).toContain('Ctrl+B');
    expect(parts[0].name).toBe('tz.docx');
  });

  it('под «не нашёл» нет посторонних кнопок (#5509 п. 12), под находкой — есть', () => {
    const step = (f: string) => nextSteps({ question: 'найди договор', used: [{ tool: 'search_messages', params: {} }], findings: [`[search_messages]\n${f}`], tz: null });
    expect(step('Сообщений по запросу не найдено.')).toEqual([]);
    expect(step('- Вера: договор готов').length).toBeGreaterThan(0);
  });
});
