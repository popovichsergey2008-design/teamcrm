import {
  bothTimes, deliveryPlan, deliversTo, effectiveMode, enforceButtons, isUrgent, nextWorkStart, normalizeLoopKey,
  parseDetectorOutput, parseWhere, prefilter, quoteFound, remindText, resolveRecipient,
} from './agent-loops-rules';

const WORK = { start: '10:00', end: '19:00', weekendDays: [0, 6] };

describe('agent-loops: дешёвый фильтр', () => {
  it('стикеры, реакции и короткое без вопроса — мимо модели', () => {
    expect(prefilter('👍', 'сообщение').skip).toBe(true);
    expect(prefilter('[стикер]', 'сообщение').skip).toBe(true);
    expect(prefilter('ок', 'сообщение').skip).toBe(true);
    expect(prefilter('спасибо большое', 'комментарий').skip).toBe(true);
  });
  it('вопрос, время и три слова — к модели', () => {
    expect(prefilter('а когда?', 'сообщение').skip).toBe(false);
    expect(prefilter('созвон завтра', 'сообщение').skip).toBe(false);
    expect(prefilter('в 15:00 ок', 'сообщение').skip).toBe(false);
    expect(prefilter('надо оплатить ЗВС', 'сообщение').skip).toBe(false);
    expect(prefilter('ок', 'изменение задачи').skip).toBe(false);
  });
});

describe('agent-loops: схема ответа', () => {
  const good = {
    action: 'send', loop: 'обещание', loop_id: 'скинуть-файл/руководитель', confidence: 0.85,
    recipients: [{ name: 'Руководитель', why: 'обещал' }], where: 'личка', text: 'На встрече вы обещали скинуть файл.',
    source: { type: 'встреча', id: '1', author: 'Руководитель', date: '2026-11-27', quote: 'сейчас я тебе скину' },
    buttons: [{ label: 'Напомнить мне в 15:00', tool: 'create_reminder', params: { time: '15:00' }, needs_confirm: false }, { label: 'Уже скинул', tool: 'none', params: {}, needs_confirm: false }],
    remind_after_min: 20, delay_until: null,
  };
  it('валидный ответ проходит, обёртка ```json снимается', () => {
    const r = parseDetectorOutput('```json\n' + JSON.stringify(good) + '\n```');
    expect(r.ok).toBe(true);
    expect(r.value?.action).toBe('send');
    expect(r.value?.buttons).toHaveLength(2);
    expect(r.value?.remind_after_min).toBe(20);
  });
  it('невалидный JSON и send без цитаты — ошибка, не отправка', () => {
    expect(parseDetectorOutput('не json').ok).toBe(false);
    const noQuote = parseDetectorOutput(JSON.stringify({ ...good, source: { ...good.source, quote: '' } }));
    expect(noQuote.ok).toBe(false);
    expect(noQuote.errors.join(' ')).toMatch(/цитат/);
  });
  it('none без цитаты — нормально; неизвестный инструмент кнопки отбрасывается с ошибкой', () => {
    expect(parseDetectorOutput(JSON.stringify({ action: 'none', loop: null, why_silent: 'шутка' })).ok).toBe(true);
    const r = parseDetectorOutput(JSON.stringify({ ...good, buttons: [{ label: 'X', tool: 'delete_everything', params: {}, needs_confirm: false }] }));
    expect(r.ok).toBe(false);
    expect(r.value?.buttons).toHaveLength(0);
  });
  it('напоминание зажимается в 10–30 минут, кнопок не больше трёх', () => {
    const r = parseDetectorOutput(JSON.stringify({ ...good, remind_after_min: 90, buttons: [1, 2, 3, 4].map((i) => ({ label: `К${i}`, tool: 'none', params: {}, needs_confirm: false })) }));
    expect(r.value?.remind_after_min).toBe(30);
    expect(r.value?.buttons).toHaveLength(3);
    expect(r.ok).toBe(false);
  });
});

describe('agent-loops: «Да» принудительно', () => {
  it('задача на другого, встреча с участниками, сообщение клиенту — всегда с подтверждением', () => {
    const out = enforceButtons([
      { label: 'Поставить задачу', tool: 'create_task', params: { assignee: 'Глеб' }, needs_confirm: false },
      { label: 'Добавить в календарь', tool: 'create_event', params: { people: ['Глеб'] }, needs_confirm: false },
      { label: 'Да, подтвердить клиенту', tool: 'send_message', params: { to: 'клиент' }, needs_confirm: false },
    ]);
    expect(out.map((b) => b.needs_confirm)).toEqual([true, true, true]);
  });
  it('себе — без подтверждения, ответ в задачу — тоже, но не клиенту', () => {
    const out = enforceButtons([
      { label: 'Поставить себе задачу', tool: 'create_task', params: { self: true }, needs_confirm: false },
      { label: 'Напомнить мне в 15:00', tool: 'create_reminder', params: { time: '15:00' }, needs_confirm: false },
      { label: 'Ответить «Да, поправьте»', tool: 'send_message', params: { to: 'задача #5028', text: 'Да, поправьте' }, needs_confirm: false },
    ]);
    expect(out.map((b) => b.needs_confirm)).toEqual([false, false, false]);
    const [client] = enforceButtons([{ label: 'Черновик ответа клиенту', tool: 'send_message', params: { to: 'задача #5028', text: 'ок клиенту' }, needs_confirm: false }]);
    expect(client.needs_confirm).toBe(true);
  });
  it('смена срока или исполнителя в параметрах — подтверждение', () => {
    const [b] = enforceButtons([{ label: 'Перенести', tool: 'create_reminder', params: { deadline: '2026-12-10' }, needs_confirm: false }]);
    expect(b.needs_confirm).toBe(true);
  });
});

describe('agent-loops: цитата и адрес', () => {
  it('цитата ищется без регистра и пунктуации, с сокращением', () => {
    expect(quoteFound('Сейчас я тебе скину, ты не ищи', ['Руководитель: «да, подожди, сейчас я тебе скину, ты не ищи»'])).toBe(true);
    expect(quoteFound('надо оплатить ЗВС…', ['@Разработчик надо оплатить ЗВС сегодня'])).toBe(true);
    expect(quoteFound('этого никто не говорил', ['совсем другой текст'])).toBe(false);
  });
  it('where: задача, чат, личка', () => {
    expect(parseWhere('задача #5028')).toEqual({ kind: 'task', id: '5028', title: null });
    expect(parseWhere('чат «Разработке QEVO Team»').kind).toBe('chat');
    expect(parseWhere('личка').kind).toBe('dm');
  });
  it('ключ петли — без места и регистра', () => {
    expect(normalizeLoopKey('Скинуть файл / Руководитель', 'x')).toBe('скинуть-файл/руководитель');
    expect(normalizeLoopKey('', 'ЗВС оплатить!!!')).toBe('звс-оплатить-');
  });
});

describe('agent-loops: частота и тишина', () => {
  const base = { loop: 'обещание' as const, text: 'обещали файл', quiet: { from: '22:00', to: '07:00' }, work: WORK, dailyLimit: 5, modelDelayUntil: null, nowMs: Date.parse('2026-12-07T09:00:00Z') };
  it('в рабочее время — сразу', () => {
    expect(deliveryPlan({ ...base, local: { date: '2026-12-07', hour: 12, minute: 0, dow: 1 }, sentToday: 0 }).when).toBe('now');
  });
  it('шестое за день — в сводку даже днём', () => {
    expect(deliveryPlan({ ...base, local: { date: '2026-12-07', hour: 12, minute: 0, dow: 1 }, sentToday: 5 }).when).toBe('digest');
  });
  it('ночью и в выходной — отложить; блокер — сразу', () => {
    expect(deliveryPlan({ ...base, local: { date: '2026-12-07', hour: 23, minute: 30, dow: 1 }, sentToday: 0 }).when).toBe('delay');
    expect(deliveryPlan({ ...base, local: { date: '2026-12-06', hour: 12, minute: 0, dow: 6 }, sentToday: 0 }).when).toBe('delay');
    expect(deliveryPlan({ ...base, loop: 'блокер', local: { date: '2026-12-06', hour: 23, minute: 0, dow: 6 }, sentToday: 0 }).when).toBe('now');
    expect(isUrgent('срок_событие', 'Срок сегодня, успеете?')).toBe(true);
  });
  it('начало следующего рабочего дня перескакивает выходные', () => {
    expect(nextWorkStart({ date: '2026-12-04', hour: 20, minute: 0, dow: 5 }, WORK)).toEqual({ date: '2026-12-07', time: '10:00' });
    expect(nextWorkStart({ date: '2026-12-07', hour: 8, minute: 0, dow: 1 }, WORK)).toEqual({ date: '2026-12-07', time: '10:00' });
  });
  it('режимы: строка пространства важнее глобальной', () => {
    expect(effectiveMode(null, null)).toBe('off');
    expect(effectiveMode(null, 'all')).toBe('all');
    expect(effectiveMode('shadow', 'all')).toBe('shadow');
    expect(effectiveMode('off', 'all')).toBe('off');
    expect(deliversTo('shadow', '1', null)).toBe(false);
    expect(deliversTo('single', '1', '2')).toBe(false);
    expect(deliversTo('single', '2', '2')).toBe(true);
    expect(deliversTo('team', '9', null)).toBe(true);
  });
});

describe('agent-loops: время и получатели', () => {
  it('два пояса: сначала получатель, в скобках названный', () => {
    const ms = Date.UTC(2026, 11, 8, 6, 30); // 09:30 Москва = 12:30 Бишкек
    expect(bothTimes(ms, 'Asia/Bishkek', 'Europe/Moscow', 'Москва')).toBe('12:30 (09:30 Москва)');
    expect(bothTimes(ms, 'Europe/Moscow', 'Europe/Moscow', 'Москва')).toBe('09:30');
  });
  it('напоминание — первая строка текста', () => {
    expect(remindText('Вы обещали скинуть файл Разработчику.\nВторая строка')).toBe('Напоминаю: вы обещали скинуть файл Разработчику.');
  });
  it('получатель: роль, имя, первое слово', () => {
    const people = [{ id: '1', name: 'Борис Чест', role: 'owner' }, { id: '2', name: 'Сергей Попович', role: 'manager' }, { id: '3', name: 'Глеб Иванов', role: 'member' }];
    const sp = { authorId: '3', ownerId: '1', creatorId: '2', assigneeId: '3' };
    expect(resolveRecipient('Руководитель', people, sp)).toBe('1');
    expect(resolveRecipient('Сергей', people, sp)).toBe('2');
    expect(resolveRecipient('автор', people, sp)).toBe('3');
    expect(resolveRecipient('Постановщик', people, sp)).toBe('2');
    expect(resolveRecipient('Неизвестный', people, sp)).toBeNull();
  });
});
