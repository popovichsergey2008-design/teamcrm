import { chatReport, parseCheck, pointState } from './before-after.rules';
import { closedReason, linkBlock, linkLines, missingWords, namedDocs, pickLinks, relevantText, sourceOf, textDiff } from './link-rules';

const APP = ['app.qevo.one'];

describe('Ссылки из ТЗ (#5758)', () => {
  it('ссылка под словом, повтор и лишние: открываем три, про остальные говорим', () => {
    const r = pickLinks([
      '<p>Поправь <a href="https://a.test/x?p=1&amp;q=2">главную</a> и https://b.test/ (и https://b.test).</p>',
      'https://c.test/one, https://d.test/two',
    ], ['сделал https://e.test'], APP);
    expect(r.open.map((l) => l.url)).toEqual(['https://a.test/x?p=1&q=2', 'https://b.test/', 'https://c.test/one']);
    expect(r.skipped.map((s) => s.url)).toEqual(['https://d.test/two', 'https://e.test']);
    expect(r.skipped[0].why).toContain('не больше 3');
  });

  it('служебное, личное и действия не открываем; задача в QEVO и картинка — молча', () => {
    expect(linkBlock('https://app.qevo.one/projects/1/task/2', APP)).toBe('');
    expect(linkBlock('https://a.test/pic.png', APP)).toBe('');
    expect(linkBlock('https://owner.qevo.one/', APP)).toContain('служебный');
    expect(linkBlock('https://qevo.one/wp-admin/post.php', APP)).toContain('служебный');
    expect(linkBlock('https://u:p@a.test/', APP)).toContain('логин');
    expect(linkBlock('https://a.test/unsubscribe', APP)).toContain('действием');
    expect(linkBlock('https://a.test/?token=abc', APP)).toContain('действием');
    expect(linkBlock('https://qevo.one/pricing', APP)).toBeNull();
    expect(linkBlock('https://www.qevo.app/', APP)).toBeNull();
  });

  it('документ, таблица и страница различаются; лист таблицы сохраняется', () => {
    const id = 'A'.repeat(30);
    expect(sourceOf(`https://docs.google.com/document/d/${id}/edit`)).toMatchObject({ kind: 'doc', fetch: `https://docs.google.com/document/d/${id}/export?format=txt` });
    expect(sourceOf(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=77`)).toMatchObject({ kind: 'doc', fetch: expect.stringContaining('gid=77') });
    expect(sourceOf('https://a.test/f/price.xlsx?v=2')).toMatchObject({ kind: 'doc', name: 'price.xlsx' });
    expect(sourceOf('https://disk.yandex.ru/i/abc')).toMatchObject({ kind: 'doc', yandex: true });
    expect(sourceOf('https://a.test/about')).toEqual({ kind: 'page' });
  });

  it('закрытая страница узнаётся, обычная с формой входа в шапке — нет', () => {
    const p = { status: 200, asked: 'https://a.test/x', finalUrl: 'https://a.test/x', title: '', text: 'слово '.repeat(400), password: false };
    expect(closedReason(p)).toBeNull();
    expect(closedReason({ ...p, password: true })).toBeNull();
    expect(closedReason({ ...p, text: 'Эта запись защищена паролем. Пароль:', password: true })).toContain('паролем');
    expect(closedReason({ ...p, status: 401 })).toContain('закрыта');
    expect(closedReason({ ...p, status: 404 })).toContain('404');
    expect(closedReason({ ...p, text: 'Подтвердите, что вы не робот', title: '' })).toContain('роботов');
    expect(closedReason({ ...p, text: 'Войдите в аккаунт, чтобы продолжить', finalUrl: 'https://a.test/login' })).toContain('вход');
    expect(closedReason({ ...p, text: '' })).toContain('пустая');
  });

  it('разница с исходным видом и нужный кусок длинной страницы', () => {
    expect(textDiff('Цена 100\nКонтакты', 'Цена 200\nКонтакты')).toEqual({ removed: ['Цена 100'], added: ['Цена 200'] });
    expect(textDiff(null, 'x')).toBeNull();
    const long = [...Array(400)].map((_, i) => (i === 300 ? 'Телефон отдела продаж 8-800' : `Строка номер ${i} про разное`)).join('\n');
    const r = relevantText(long, ['Поменять телефон отдела продаж'], 1500);
    expect(r.partial).toBe(true);
    expect(r.text).toContain('8-800');
    expect(r.text.length).toBeLessThanOrEqual(1500);
    expect(relevantText('Коротко', ['x'], 100)).toEqual({ text: 'Коротко', partial: false });
  });

  it('слова пункта, которых нет во всём документе', () => {
    expect(missingWords('Срок оплаты 10 дней. Гарантийный талон.', ['Срок оплаты 15 дней', 'Добавить пункт о гарантии'])).toEqual(expect.arrayContaining(['15']));
    expect(missingWords('Срок оплаты 10 дней', ['Добавить пункт о гарантии'])).toContain('гарантии');
  });

  it('документ Инфоцентра — только названный целиком', () => {
    const docs = [{ title: 'Регламент продаж' }, { title: 'Цены' }];
    expect(namedDocs('Допиши пункт в «Регламент  продаж», цены не трогай', docs)).toEqual([docs[0]]);
  });

  it('итог: что открыто, что закрыто — просим снимок, чего не увидеть — «проверьте сами»', () => {
    const lines = linkLines([
      { url: 'https://a.test/', kind: 'page', title: '', at: 'T', closed: null },
      { url: 'https://b.test/', kind: 'page', title: '', at: 'T', closed: 'страница закрыта паролем' },
    ], [{ url: 'https://c.test/', why: 'не больше 3 ссылок за проверку' }], () => '31.12, 15:00');
    expect(lines[0]).toBe('Открыл сам: a.test — 31.12, 15:00.');
    expect(lines[1]).toContain('Приложите снимок');
    expect(lines[2]).toContain('c.test');
    const m = parseCheck('{"items":[{"n":1,"verdict":"fixed","reason":"в шапке новый заголовок","basis":"shown"},{"n":2,"verdict":"unclear","reason":"письмо на странице не видно","unseen":true}]}', 2)!;
    expect(pointState(m.items[1])).toBe('self');
    const text = chatReport(m.items.map((i) => ({ ...i, title: `Пункт ${i.n}` })), { shots: true, opened: true, links: lines });
    expect(text).toContain('подтверждено 1 из 2');
    expect(text).toContain('подтверждено: в шапке новый заголовок');
    expect(text).toContain('На странице не увидеть, проверьте сами: пункт 2.');
    expect(text).not.toContain('посмотреть самому');
    expect(text).not.toContain('не сделано');
  });
});
