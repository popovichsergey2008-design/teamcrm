import { commitmentCardText, detectCommitment, looksCancelled, looksFulfilled, parseDeadline, similarity, staleCommitment } from './commitment-rules';

const MON = { date: '2026-10-12', hour: 11, minute: 0, isoDow: 1 };

describe('обещания: распознавание', () => {
  it('«Я отправлю смету сегодня» — обещание со сроком', () => {
    const d = detectCommitment('Я отправлю смету сегодня', MON);
    expect(d?.action).toBe('отправлю смету сегодня');
    expect(d?.deadline).toEqual({ kind: 'local', date: '2026-10-12', time: '18:00', text: 'сегодня' });
    expect(d!.confidence).toBeGreaterThanOrEqual(0.85);
  });
  it('«Проверю завтра», «Сделаю до пятницы», «Беру»', () => {
    expect(detectCommitment('Ок, проверю завтра', MON)?.deadline).toMatchObject({ date: '2026-10-13' });
    expect(detectCommitment('Сделаю до пятницы', MON)?.deadline).toMatchObject({ date: '2026-10-16' });
    expect(detectCommitment('Беру на себя договор с банком', MON)?.action).toContain('договор с банком');
  });
  it('не обещание: вопрос, условие, отрицание, «попробую», цитата', () => {
    expect(detectCommitment('Пришлю смету сегодня?', MON)).toBeNull();
    expect(detectCommitment('Если успею, пришлю смету', MON)).toBeNull();
    expect(detectCommitment('Не сделаю до пятницы, извини', MON)).toBeNull();
    expect(detectCommitment('Попробую прислать завтра', MON)).toBeNull();
    expect(detectCommitment('> я пришлю смету сегодня\nспасибо', MON)).toBeNull();
    expect(detectCommitment('Он пришлёт смету', MON)).toBeNull();
  });
  it('срок: время, «через 2 дня», дата', () => {
    expect(parseDeadline('пришлю к 15:30', MON)).toEqual({ kind: 'local', date: '2026-10-12', time: '15:30', text: 'к 15:30' });
    expect(parseDeadline('пришлю к 9:00', MON)).toMatchObject({ date: '2026-10-13' }); // уже прошло — завтра
    expect(parseDeadline('сделаю через 2 дня', MON)).toEqual({ kind: 'relative', minutes: 2880, text: 'через 2 дня' });
    expect(parseDeadline('сдам до 15.10', MON)).toMatchObject({ date: '2026-10-15' });
    expect(parseDeadline('пришлю 3 ноября', MON)).toMatchObject({ date: '2026-11-03' });
    expect(parseDeadline('пришлю', MON)).toBeNull();
  });
});

describe('обещания: выполнение и отмена', () => {
  it('файл, ссылка, «отправил», «готово»', () => {
    expect(looksFulfilled({ body: '', hasFile: true })).toBe(true);
    expect(looksFulfilled({ body: 'держи https://docs.example.com/x', hasFile: false })).toBe(true);
    expect(looksFulfilled({ body: 'Отправил на почту', hasFile: false })).toBe(true);
    expect(looksFulfilled({ body: 'завтра посмотрю', hasFile: false })).toBe(false);
  });
  it('отмена', () => {
    expect(looksCancelled('Уже не нужно, спасибо')).toBe(true);
    expect(looksCancelled('нужно до пятницы')).toBe(false);
  });
  it('похожесть действия и задачи', () => {
    expect(similarity('отправлю смету для банка', 'Смета для банка')).toBeGreaterThanOrEqual(0.5);
    expect(similarity('проверю договор', 'Верстка лендинга')).toBe(0);
  });
});

describe('обещания: ответ в чате (#1525)', () => {
  it('ответ обещавшего на сообщение с обещанием — выполнено', () => {
    expect(looksFulfilled({ body: 'по смете — вечером созвонимся', hasFile: false, repliesToPromise: true })).toBe(true);
    expect(looksFulfilled({ body: 'по смете — вечером созвонимся', hasFile: false, repliesToPromise: false })).toBe(false);
  });
});

describe('обещания: текст карточки дословно по документу (#1525)', () => {
  const base = { sourceType: 'meeting' as const, saidWhen: 'во вторник', overdueText: null, hoursPassed: 24.03 };
  it('руководителю: «Глеб на созвоне во вторник обещал прислать смету…»', () => {
    const t = commitmentCardText({ ...base, self: false, speakerFullName: 'Глеб Иванов', action: 'скину смету' });
    expect(t.text).toBe('Глеб на созвоне во вторник обещал прислать смету. Прошло 24 часа. Создать задачу в проект или напомнить Глебу в 1 клик?');
    expect(t.remindLabel).toBe('Напомнить Глебу');
  });
  it('обещавшему — о нём самом', () => {
    const t = commitmentCardText({ ...base, self: true, speakerFullName: 'Глеб Иванов', action: 'скину смету' });
    expect(t.text).toBe('Вы на созвоне во вторник обещали прислать смету. Прошло 24 часа. Создать задачу в проект или напомнить себе в 1 клик?');
    expect(t.remindLabel).toBe('Напомнить мне завтра');
  });
  it('женское имя, чат, личка, задача, просроченный срок', () => {
    expect(commitmentCardText({ ...base, sourceType: 'chat', chatKind: 'group', self: false, speakerFullName: 'Анна Петрова', action: 'уточню у юриста' }).text)
      .toBe('Анна в чате во вторник обещала уточнить у юриста. Прошло 24 часа. Создать задачу в проект или напомнить Анне в 1 клик?');
    expect(commitmentCardText({ ...base, sourceType: 'chat', chatKind: 'dm', self: false, speakerFullName: 'Сергей', action: 'проверю', saidWhen: 'в среду' }).text)
      .toBe('Сергей в личной переписке в среду обещал проверить. Прошло 24 часа. Создать задачу в проект или напомнить Сергею в 1 клик?');
    expect(commitmentCardText({ ...base, sourceType: 'task', taskTitle: 'Лендинг', self: false, speakerFullName: 'Саша', action: 'сделаю макет завтра', overdueText: 'завтра' }).text)
      .toBe('Саша в комментарии к задаче «Лендинг» во вторник обещал(а) сделать макет завтра. Срок «завтра» прошёл. Создать задачу в проект или напомнить Саше в 1 клик?');
  });
  it('без глагола — цитатой', () => {
    expect(commitmentCardText({ ...base, self: false, speakerFullName: 'Глеб', action: 'за мной договор', hoursPassed: 21 }).text)
      .toBe('Глеб на созвоне во вторник обещал: «за мной договор». Прошёл 21 час. Создать задачу в проект или напомнить Глебу в 1 клик?');
  });
});

describe('правки 27.10 по живым ложным срабатываниям (#1525)', () => {
  it('«сейчас покажу» на созвоне — не обещание', () => {
    expect(detectCommitment('И его кинет на форму регистрации. Не, ну, а наш у нас уже есть. Сейчас покажу.', MON)).toBeNull();
    expect(detectCommitment('это щас поправлю чтобы было более заметно, куда нажимать', MON)).toBeNull();
    expect(detectCommitment('Я уже показал регистрацию, ну, давайте еще раз покажу', MON)).toBeNull();
  });
  it('«Давай, я доделаю» не обрезается до «вай»', () => {
    expect(detectCommitment('Давай, я доделаю интерактивный блок', MON)?.action).toBe('доделаю интерактивный блок');
  });
  it('настоящее обещание со «сейчас … к вечеру» остаётся', () => {
    expect(detectCommitment('Сейчас не успеваю, скину смету к вечеру', MON)).not.toBeNull();
  });
});

describe('#4895: обещание результата и опечатки', () => {
  const local = { date: '2026-11-11', hour: 10, minute: 51, isoDow: 3 };
  it('«будут готовы несколько сегодня, завра напомнт» — обещание со сроком сегодня', () => {
    const d = detectCommitment('будут готовы несколько сегодня, завра напомнт', local);
    expect(d).not.toBeNull();
    expect(d?.deadline).not.toBeNull();
  });
  it('«будет готово» без срока — не обещание', () => {
    expect(detectCommitment('макет будет готов, когда дизайнер вернётся', local)).toBeNull();
  });
  it('«завра пришлю» — завтра', () => {
    const d = detectCommitment('завра пришлю смету', local);
    expect(d?.deadline && d.deadline.kind === 'local' ? d.deadline.date : null).toBe('2026-11-12');
  });
});

describe('#5416 п. 1: просьба к собеседнику — не обещание автора', () => {
  const local = { date: '2026-12-19', hour: 12, minute: 0, isoDow: 6 };
  it('«Переведи на проверку, я протестирую» — не обещание', () => {
    expect(detectCommitment('Переведи на проверку, я протестирую', local)).toBeNull();
    expect(detectCommitment('скинь макет, я посмотрю вечером', local)).toBeNull();
  });
  it('обычное обещание остаётся', () => {
    expect(detectCommitment('я протестирую завтра', local)).not.toBeNull();
  });
});

describe('#5490: только понятные обещания', () => {
  const m = { meeting: true };
  it('обрывки созвона — не обещания', () => {
    for (const t of ['Сейчас, подожди секунду, сейчас отвечу. Так, где ты у меня?', 'отправлю на', 'Еще раз я тебе покажу.',
      'А где? Я вот закрывал. Вот сейчас я мит закрою и все, и у меня ничего нету, ничего.', 'Да, то есть вот это вот сделаю.',
      'Ладно, я тебе скину.', 'соцсети. Я этим займусь и', 'Я посмотрю.', 'Это учебная встреча. Я, Борис, беру']) {
      expect([t, detectCommitment(t, MON, m)]).toEqual([t, null]);
    }
  });
  it('понятное обещание на созвоне остаётся', () => {
    expect(detectCommitment('Хорошо, я пришлю смету по кровле в пятницу.', MON, m)?.action).toContain('смету');
    expect(detectCommitment('Новый номер пришлю сюда', MON)).not.toBeNull();
    expect(detectCommitment('Завтра утром подготовлю КП', MON)).not.toBeNull();
  });
  it('отчёт о сделанном — не обещание', () => {
    for (const t of ['Сделано в app.qevo.one: 1. «Изучено нового» — мысль целиком. Проверю на сводке 23.12.',
      'Выложено: ТЗ попадает в Инфоцентр сразу. Утром проверю созвоны.',
      'Сергей, сделано: письмо уходит в течение минуты. Проверю на первой регистрации.',
      `Правила Ловца доработаны по четырём группам, набор прогнан заново. ${'Итог по разметке: плашек 49, верных 46. '.repeat(5)} Спорные случаи добавлю в набор.`]) {
      expect([t, detectCommitment(t, MON)]).toEqual([t, null]);
    }
    expect(detectCommitment('Сделаю отчёт до пятницы', MON)).not.toBeNull();
  });
  it('точка в дате и адресе не рвёт фразу', () => {
    expect(detectCommitment('Утром 22.12 проверю созвоны и пришлю снимки', MON)?.action).toBe('Утром 22.12 проверю созвоны и пришлю снимки');
  });
  it('старое снимается: две недели после срока, месяц без срока', () => {
    const now = Date.parse('2026-12-23T10:00:00Z');
    const c = { quote: 'Я пришлю смету по кровле', sourceType: 'chat', linkedTaskId: null };
    expect(staleCommitment({ ...c, sourceAt: '2026-11-19T10:00:00Z', deadlineAt: '2026-11-23T15:00:00Z' }, now)).toBe(true);
    expect(staleCommitment({ ...c, sourceAt: '2026-11-19T10:00:00Z', deadlineAt: null }, now)).toBe(true);
    expect(staleCommitment({ ...c, sourceAt: '2026-12-20T10:00:00Z', deadlineAt: '2026-12-22T15:00:00Z' }, now)).toBe(false);
    expect(staleCommitment({ ...c, quote: 'отправлю на', sourceType: 'meeting', sourceAt: '2026-12-20T10:00:00Z', deadlineAt: null }, now)).toBe(true);
  });
});

describe('#5490: дочистка по списку с прода', () => {
  const day = { date: '2026-12-17', hour: 12, minute: 0, isoDow: 4 };
  it('обрывки созвона — не обещания', () => {
    for (const q of ['Ну я сейчас давай сейчас загоню посмотрю что там этот переразберу.', 'Ну я, как бы, да, я посмотрю, как его делать', 'понял, о чем я скрин сделаю, тебе сброшу.', 'я посмотрю']) {
      expect(detectCommitment(q, day, { meeting: true })).toBeNull();
    }
    expect(detectCommitment('Я поправлю иконки и стрелки в меню.', day, { meeting: true })).not.toBeNull();
  });
  it('точка в адресе и в «п. 11» фразу не режет', () => {
    expect(detectCommitment('Адрес на bk.ru пришлю позже.', day)?.action).toBe('Адрес на bk.ru пришлю позже');
    expect(detectCommitment('120 фраз для набора (п. 11) — подключу к автотестам.', day)?.action).toMatch(/^120 фраз/);
  });
});
