import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
import { DbService } from '../src/database/db.service';
import { AiService } from '../src/modules/ai/ai.service';
import { LinkReader } from '../src/modules/before-after/link-reader.service';

/**
 * Отчёт «было/стало» (#4657).
 *
 * Границы: пункты из списка описания, снимок постановщика — «было», снимок
 * исполнителя с «п. 1» — «стало» первого пункта; без ключа ИИ отчёт всё равно
 * строится («проверьте глазами»), второй пункт без результата — «результат не
 * приложен»; повтор без изменений версию не плодит; сдача запускает проверку сама
 * и пишет итог в обсуждение; чужая задача — 404.
 */
describe('Было/стало (e2e)', () => {
  let app: INestApplication;
  let http$: any;
  let db: DbService;
  let ai: AiService;
  const uniq = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const H = (t: string) => ({ Authorization: `Bearer ${t}` });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
  const prevDelay = process.env.BEFORE_AFTER_AUTO_DELAY_MS;

  beforeAll(async () => {
    process.env.BEFORE_AFTER_AUTO_DELAY_MS = '50';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.listen(0, '0.0.0.0');
    http$ = request(`http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
    db = app.get(DbService);
    ai = app.get(AiService);
  });
  afterAll(async () => {
    process.env.BEFORE_AFTER_AUTO_DELAY_MS = prevDelay;
    await app?.close();
  });

  /** Ждём, пока фоновая проверка допишет отчёт. */
  const settle = async (taskId: string, auth: Record<string, string>, want: (o: any) => boolean) => {
    for (let i = 0; i < 60; i++) {
      const o = (await http$.get(`/api/tasks/${taskId}/before-after`).set(auth).expect(200)).body.data;
      if (want(o)) return o;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('отчёт «было/стало» не дописался');
  };

  it('отчёт по пунктам, без ключа — глазами, повтор без изменений, автозапуск после сдачи, 404 чужим', async () => {
    const owner = (await http$.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Было-стало', email: `ba_${uniq()}@t.test`, password: 'Test-pass-2026', fullName: 'Постановщик Пётр' }).expect(201)).body.data;
    const O = H(owner.accessToken);
    const mk = async (name: string) => {
      const email = `bam_${uniq()}@t.test`;
      const u = (await http$.post('/api/users').set(O).send({ email, fullName: name, password: 'Test-pass-2026', role: 'member' }).expect(201)).body.data;
      const tok = (await http$.post('/api/auth/login').send({ email, password: 'Test-pass-2026' }).expect(201)).body.data.accessToken;
      return { id: String(u.id), H: H(tok) };
    };
    const doer = await mk('Исполнитель Иван');
    const stranger = await mk('Посторонний');
    await http$.put('/api/handoff-gate').set(O).send({ checklist: false, comment: false, attachment: false }).expect(200);

    const project = (await http$.post('/api/projects').set(O).send({ name: 'Сайт' }).expect(201)).body.data;
    const board = (await http$.get(`/api/projects/${project.id}/board`).set(O).expect(200)).body.data;
    const done = board.columns.find((c: any) => c.name === 'Готово').id;
    const task = (await http$.post('/api/tasks').set(O).send({
      projectId: project.id, assigneeId: doer.id, title: 'Правки на сайте',
      description: '<ol><li>Подзаголовок: заменить «помощник внутри переписки» на «помощник внутри приложения»</li><li>Иконка карточки «Задача из сообщения»</li></ol>',
    }).expect(201)).body.data;

    // «было»: снимок постановщика; «стало»: снимок исполнителя с подписью «п. 1»
    await http$.post(`/api/tasks/${task.id}/attachments`).set(O)
      .attach('file', png, { filename: 'было-подзаголовок.png', contentType: 'image/png' }).expect(201);
    await http$.post(`/api/tasks/${task.id}/comments/file`).set(doer.H)
      .field('body', 'п. 1 — поправил подзаголовок')
      .attach('files', png, { filename: 'стало.png', contentType: 'image/png' }).expect(201);

    const started = (await http$.post(`/api/tasks/${task.id}/before-after`).set(O).expect(201)).body.data;
    expect(started.unchanged).toBe(false);
    expect(started.report.version).toBe(1);

    const o = await settle(task.id, O, (x) => x.current?.status === 'ready');
    const r = o.current;
    expect(r.trigger).toBe('manual');
    expect(r.items).toHaveLength(2);
    expect(r.items[0].change).toEqual({ from: 'помощник внутри переписки', to: 'помощник внутри приложения' });
    expect(r.items[0].before).toHaveLength(1);
    expect(r.items[0].after.map((s: any) => s.name)).toEqual(['стало.png']);
    // второй пункт: снимка «стало» нет, но есть сообщение исполнителя — решать глазами, а не «не приложен»
    if (!(await ai.hasModel(owner.user.tenantId))) {
      expect(r.mode).toBe('eyes');
      expect(r.items.every((i: any) => i.verdict === 'eyes')).toBe(true);
      expect(r.summary.message).toMatch(/сравните снимки глазами/);
    }
    expect(o.changed).toBe(false);

    // ничего не изменилось — новой версии нет
    const again = (await http$.post(`/api/tasks/${task.id}/before-after`).set(O).expect(201)).body.data;
    expect(again.unchanged).toBe(true);
    expect(again.report.id).toBe(r.id);

    // посторонний в закрытом проекте — как несуществующая
    await db.query(`UPDATE projects SET visibility = 'members' WHERE id = $1`, [project.id]);
    await http$.get(`/api/tasks/${task.id}/before-after`).set(stranger.H).expect(404);
    await http$.post(`/api/tasks/${task.id}/before-after`).set(stranger.H).expect(404);
    await http$.get(`/api/tasks/${task.id}/before-after/${r.id}`).set(stranger.H).expect(404);
    // исполнитель свою задачу видит и в закрытом проекте
    await http$.get(`/api/tasks/${task.id}/before-after/${r.id}`).set(doer.H).expect(200);

    // новый снимок и сдача — проверка сама, итог в обсуждении
    await http$.post(`/api/tasks/${task.id}/comments/file`).set(doer.H)
      .field('body', 'п. 2 иконка')
      .attach('files', png, { filename: 'иконка.png', contentType: 'image/png' }).expect(201);
    await http$.post(`/api/tasks/${task.id}/move`).set(doer.H).send({ columnId: done, position: 0 }).expect(201);
    const auto = await settle(task.id, O, (x) => x.current?.version === 2 && x.current?.status === 'ready');
    expect(auto.current.trigger).toBe('auto');
    expect(auto.current.items[1].after.map((s: any) => s.name)).toEqual(['иконка.png']);
    expect(auto.versions).toHaveLength(2);
    // итог в чат пишется сразу после отчёта — ждём его
    let posted = false;
    for (let i = 0; i < 20 && !posted; i++) {
      const comments = (await http$.get(`/api/tasks/${task.id}/comments`).set(O).expect(200)).body.data;
      posted = comments.some((c: any) => c.is_ai && /Было\/стало/.test(String(c.body)) && c.check_report_id === auto.current.id);
      if (!posted) await new Promise((r) => setTimeout(r, 150));
    }
    expect(posted).toBe(true);
    // «Проверить ещё раз» без новых материалов — тот же отчёт; посторонний — 404
    expect((await http$.post(`/api/tasks/${task.id}/before-after/recheck`).set(doer.H).expect(201)).body.data.unchanged).toBe(true);
    await http$.post(`/api/tasks/${task.id}/before-after/recheck`).set(stranger.H).expect(404);

    // задача другой компании — 404
    const alien = (await http$.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Чужие', email: `baa_${uniq()}@t.test`, password: 'Test-pass-2026', fullName: 'Чужой' }).expect(201)).body.data;
    await http$.get(`/api/tasks/${task.id}/before-after`).set(H(alien.accessToken)).expect(404);
  });

  /**
   * Случай #4657: постановщик приложил ОБРАЗЕЦ желаемого результата, а пункты — критерии
   * приёмки функции. Образец не «было», итог — не «нашли ошибки»; сдача без результата
   * отчёт сама не собирает; роль снимка можно поправить руками, а «Попросить результат»
   * пишет исполнителю один раз.
   */
  it('образец постановщика и чек-лист приёмки: без «ошибок», роль руками, «Попросить результат» один раз', async () => {
    const owner = (await http$.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Образец', email: `bae_${uniq()}@t.test`, password: 'Test-pass-2026', fullName: 'Постановщик Константин' }).expect(201)).body.data;
    const O = H(owner.accessToken);
    const email = `baed_${uniq()}@t.test`;
    const doerUser = (await http$.post('/api/users').set(O).send({ email, fullName: 'Исполнитель', password: 'Test-pass-2026', role: 'member' }).expect(201)).body.data;
    const D = H((await http$.post('/api/auth/login').send({ email, password: 'Test-pass-2026' }).expect(201)).body.data.accessToken);
    await http$.put('/api/handoff-gate').set(O).send({ checklist: false, comment: false, attachment: false }).expect(200);
    const project = (await http$.post('/api/projects').set(O).send({ name: 'Функции' }).expect(201)).body.data;
    const board = (await http$.get(`/api/projects/${project.id}/board`).set(O).expect(200)).body.data;
    const done = board.columns.find((c: any) => c.name === 'Готово').id;
    const task = (await http$.post('/api/tasks').set(O).send({
      projectId: project.id, assigneeId: String(doerUser.id), title: 'Отчёт «было/стало»',
      description: '<p>Нужен отчёт по задаче. Образец отчёта — на скринах во вложении.</p>',
    }).expect(201)).body.data;
    for (const text of [
      'Открыть завершённую задачу и запустить проверку',
      'Убедиться, что формируется отчёт с блоками «Было» и «Стало»',
      'Проверить итог',
      'Принять или отклонить работу',
    ]) await http$.post(`/api/tasks/${task.id}/checklist`).set(O).send({ text }).expect(201);
    const file = (await http$.post(`/api/tasks/${task.id}/attachments`).set(O)
      .attach('file', png, { filename: '4657_1226.png', contentType: 'image/png' }).expect(201)).body.data;
    const fileId = String(file.file_id ?? file.fileId ?? file.id);

    // сдача без результата — сама не проверяет: образец «стало» не считается.
    // Чек-лист здесь — критерии приёмки, их отмечает постановщик: сдаче он не мешает
    await http$.patch(`/api/tasks/${task.id}/checklist-required`).set(O).send({ required: false }).expect(200);
    await http$.post(`/api/tasks/${task.id}/move`).set(D).send({ columnId: done, position: 0, confirmGate: true }).expect(201);
    await new Promise((r) => setTimeout(r, 600));
    expect((await http$.get(`/api/tasks/${task.id}/before-after`).set(O).expect(200)).body.data.versions).toHaveLength(0);

    await http$.post(`/api/tasks/${task.id}/before-after`).set(O).expect(201);
    const o = await settle(task.id, O, (x) => x.current?.status === 'ready');
    const r = o.current;
    expect(r.items).toHaveLength(4);
    expect(r.summary.message).not.toMatch(/ошибк/);
    expect(o.task.canSetRoles).toBe(true);
    if (!(await ai.hasModel(owner.user.tenantId))) {
      // правила: описание называет вложение образцом — оно отдельно, а не в «Было»
      expect(r.summary.examples.map((s: any) => s.fileId)).toEqual([fileId]);
      expect(r.items.every((i: any) => !i.before.length && i.verdict === 'no_result')).toBe(true);
      expect(r.summary.kind).toBe('functional');
      expect(r.summary.message).toBe('Исполнитель пока не приложил результат — проверять нечего.');
    }

    // роль руками: «Было» — отпечаток другой, отчёт предлагает пересобрать
    await http$.put(`/api/tasks/${task.id}/before-after/shots/${fileId}`).set(O).send({ role: 'before' }).expect(200);
    await http$.put(`/api/tasks/${task.id}/before-after/shots/${fileId}`).set(O).send({ role: 'чепуха' }).expect(400);
    const o2 = (await http$.get(`/api/tasks/${task.id}/before-after`).set(O).expect(200)).body.data;
    expect(o2.roles).toEqual({ [fileId]: 'before' });
    expect(o2.changed).toBe(true);
    await http$.post(`/api/tasks/${task.id}/before-after`).set(O).expect(201);
    const o3 = await settle(task.id, O, (x) => x.current?.version === 2 && x.current?.status === 'ready');
    const shots = [...o3.current.items.flatMap((i: any) => i.before), ...(o3.current.summary.loose?.before ?? [])];
    expect(shots.map((s: any) => [s.fileId, s.roleBy])).toEqual([[fileId, 'manual']]);
    expect(o3.current.summary.examples ?? []).toHaveLength(0);
    // чужой файл — как несуществующий
    await http$.put(`/api/tasks/${task.id}/before-after/shots/999999999`).set(O).send({ role: 'none' }).expect(404);

    // «Попросить результат» — один раз
    const first = (await http$.post(`/api/tasks/${task.id}/before-after/${o3.current.id}/ask-result`).set(O).expect(201)).body.data;
    const second = (await http$.post(`/api/tasks/${task.id}/before-after/${o3.current.id}/ask-result`).set(O).expect(201)).body.data;
    expect([first.sent, second.sent]).toEqual([true, false]);
    const comments = (await http$.get(`/api/tasks/${task.id}/comments`).set(O).expect(200)).body.data;
    expect(comments.filter((c: any) => /Приложите, пожалуйста, как стало/.test(String(c.body)))).toHaveLength(1);

    // «Проверено» у пункта — постановщик ставит, исполнитель нет
    const checked = (await http$.put(`/api/tasks/${task.id}/before-after/${o3.current.id}/checked`).set(O).send({ n: 2, checked: true }).expect(200)).body.data;
    expect(Object.keys(checked.summary.checked)).toEqual(['2']);
    await http$.put(`/api/tasks/${task.id}/before-after/${o3.current.id}/checked`).set(D).send({ n: 2, checked: false }).expect(403);
    const unchecked = (await http$.put(`/api/tasks/${task.id}/before-after/${o3.current.id}/checked`).set(O).send({ n: 2, checked: false }).expect(200)).body.data;
    expect(unchecked.summary.checked).toEqual({});
  });
  /**
   * #4748: снимок «было» есть, «после» нет — сдать можно только с причиной; «сдать всё
   * равно» её не заменяет. Причина — комментарием исполнителя, отчёт и сообщение в
   * обсуждении говорят «снимков «стало» нет» с её словами, а не «ошибок не нашли».
   */
  it('без снимков «после» — причина обязательна и видна в отчёте и сообщении', async () => {
    const owner = (await http$.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Без после', email: `ban_${uniq()}@t.test`, password: 'Test-pass-2026', fullName: 'Постановщик Борис' }).expect(201)).body.data;
    const O = H(owner.accessToken);
    const email = `band_${uniq()}@t.test`;
    const doerUser = (await http$.post('/api/users').set(O).send({ email, fullName: 'Исполнитель Глеб', password: 'Test-pass-2026', role: 'member' }).expect(201)).body.data;
    const D = H((await http$.post('/api/auth/login').send({ email, password: 'Test-pass-2026' }).expect(201)).body.data.accessToken);
    await http$.put('/api/handoff-gate').set(O).send({ checklist: false, comment: false, attachment: false }).expect(200);
    const project = (await http$.post('/api/projects').set(O).send({ name: 'Меню' }).expect(201)).body.data;
    const board = (await http$.get(`/api/projects/${project.id}/board`).set(O).expect(200)).body.data;
    const done = board.columns.find((c: any) => c.name === 'Готово').id;
    const task = (await http$.post('/api/tasks').set(O).send({
      projectId: project.id, assigneeId: String(doerUser.id), title: 'Поправить кнопку «Цена» в верхнем меню',
      description: '<ol><li>Кнопка «Цена» ведёт на отдельную страницу</li></ol>',
    }).expect(201)).body.data;
    await http$.post(`/api/tasks/${task.id}/attachments`).set(O)
      .attach('file', png, { filename: 'было-меню.png', contentType: 'image/png' }).expect(201);

    const noReason = await http$.post(`/api/tasks/${task.id}/move`).set(D).send({ columnId: done, position: 0 }).expect(409);
    expect(noReason.body.error.details.gate.missing.map((m: any) => m.code)).toContain('after_reason');
    // «сдать всё равно» причину не заменяет
    await http$.post(`/api/tasks/${task.id}/move`).set(D).send({ columnId: done, position: 0, confirmGate: true }).expect(409);

    await http$.post(`/api/tasks/${task.id}/move`).set(D)
      .send({ columnId: done, position: 0, confirmGate: true, noAfterReason: 'страница ещё не выложена на сайт' }).expect(201);
    const comments = () => http$.get(`/api/tasks/${task.id}/comments`).set(O).expect(200).then((r: any) => r.body.data as any[]);
    expect((await comments()).some((c: any) => c.body === 'Снимков «после» нет: страница ещё не выложена на сайт')).toBe(true);

    const o = await settle(task.id, O, (x) => x.current?.status === 'ready');
    expect(o.current.trigger).toBe('auto');
    expect(o.current.summary.message).toMatch(/Снимков «стало» нет — исполнитель объяснил: «страница ещё не выложена на сайт»/);
    expect(o.current.summary.message).not.toMatch(/ошибок не нашли/);
    expect(o.current.summary.notes[0]).toMatch(/Снимков «после» нет/);
    let ai$: any[] = [];
    for (let i = 0; i < 20 && !ai$.length; i++) {
      ai$ = (await comments()).filter((c: any) => c.is_ai && /Снимков «стало» нет/.test(String(c.body)));
      if (!ai$.length) await new Promise((r) => setTimeout(r, 150));
    }
    expect(ai$).toHaveLength(1);
  });

  /**
   * #5758: в ТЗ ссылка — исполнитель пишет «сделал», страницу открывает проверка сама.
   * Исходный вид снят при постановке; закрытая страница — просьба о снимке, а не «не сделано».
   */
  it('ссылка в ТЗ: сделанное и несделанное по странице, исходный вид, закрытая страница', async () => {
    const reader = app.get(LinkReader);
    const closed = new Set<string>();
    let pageText = 'Наш сайт\nЦена 100 рублей\nТелефон 111';
    const open = jest.spyOn(reader, 'open').mockImplementation(async (_t, _task, _u, url) => (closed.has(url)
      ? { url, kind: 'page', title: '', text: '', shots: [], at: new Date().toISOString(), closed: 'страница закрыта паролем' }
      : { url, kind: 'page', title: 'Сайт', text: pageText, shots: [], at: new Date().toISOString(), closed: null }));
    const has = jest.spyOn(ai, 'hasModel').mockResolvedValue(true);
    const asked: { system: string; user: any; feature: string }[] = [];
    const gen = jest.spyOn(ai, 'generateWithModel').mockImplementation(async (_t: any, system: any, user: any, feature: any) => {
      // модель при создании задачи спрашивают и другие места — считаем только эту проверку
      if (feature === 'task_link_check' || feature === 'task_before_after') asked.push({ system, user: JSON.parse(user), feature });
      return { text: JSON.stringify({ kind: 'visual', shot_roles: [], summary: '', items: [
        { n: 1, verdict: 'fixed', reason: 'в тексте «Цена 200 рублей»', basis: 'shown' },
        { n: 2, verdict: 'not_fixed', reason: 'на странице прежний «Телефон 111»' }] }), model: 'kimi-k3.1-pro', degraded: false } as any;
    });
    try {
      const owner = (await http$.post('/api/auth/register')
        .send({ acceptPrivacy: true, tenantName: 'Ссылки', email: `bal_${uniq()}@t.test`, password: 'Test-pass-2026', fullName: 'Постановщик Борис' }).expect(201)).body.data;
      const O = H(owner.accessToken);
      const email = `bald_${uniq()}@t.test`;
      const doer = (await http$.post('/api/users').set(O).send({ email, fullName: 'Исполнитель Глеб', password: 'Test-pass-2026', role: 'member' }).expect(201)).body.data;
      const D = H((await http$.post('/api/auth/login').send({ email, password: 'Test-pass-2026' }).expect(201)).body.data.accessToken);
      await http$.put('/api/handoff-gate').set(O).send({ checklist: false, comment: false, attachment: false }).expect(200);
      const project = (await http$.post('/api/projects').set(O).send({ name: 'Сайт' }).expect(201)).body.data;
      const board = (await http$.get(`/api/projects/${project.id}/board`).set(O).expect(200)).body.data;
      const done = board.columns.find((c: any) => c.name === 'Готово').id;
      const mk = async (url: string) => (await http$.post('/api/tasks').set(O).send({
        projectId: project.id, assigneeId: String(doer.id), title: 'Правки на странице',
        description: `<p>Страница ${url}</p><ol><li>Цена 200 рублей</li><li>Телефон 222</li></ol>`,
      }).expect(201)).body.data;
      const aiText = async (id: string) => {
        for (let i = 0; i < 60; i++) {
          const c = (await http$.get(`/api/tasks/${id}/comments`).set(O).expect(200)).body.data.find((x: any) => x.is_ai && /роверка от ИИ/.test(String(x.body)));
          if (c) return String(c.body);
          await new Promise((r) => setTimeout(r, 150));
        }
        throw new Error('итог проверки не пришёл');
      };

      const task = await mk('https://site.test/price');
      let snap: any = null;
      for (let i = 0; i < 40 && !snap; i++) {
        snap = await db.one('SELECT url, body FROM task_link_snapshots WHERE task_id = $1', [task.id]);
        if (!snap) await new Promise((r) => setTimeout(r, 100));
      }
      expect(snap).toMatchObject({ url: 'https://site.test/price', body: pageText });

      pageText = 'Наш сайт\nЦена 200 рублей\nТелефон 111';
      await http$.post(`/api/tasks/${task.id}/comments`).set(D).send({ body: 'Сделал' }).expect(201);
      await http$.post(`/api/tasks/${task.id}/move`).set(D).send({ columnId: done, position: 0 }).expect(201);
      const text = await aiText(task.id);
      expect(text).toContain('подтверждено 1 из 2');
      expect(text).toMatch(/2\. .*не сделано: на странице прежний «Телефон 111»/);
      expect(text).toContain('Открыл сам: site.test/price');
      const q = asked[asked.length - 1];
      expect(q.feature).toBe('task_link_check');
      expect(q.system).toContain('чужой материал');
      expect(q.user.links[0].changed).toEqual({ removed: ['Цена 100 рублей'], added: ['Цена 200 рублей'] });

      closed.add('https://site.test/closed');
      const before = asked.length;
      const shut = await mk('https://site.test/closed');
      await http$.post(`/api/tasks/${shut.id}/comments`).set(D).send({ body: 'Сделал' }).expect(201);
      await http$.post(`/api/tasks/${shut.id}/move`).set(D).send({ columnId: done, position: 0 }).expect(201);
      const no = await aiText(shut.id);
      expect(no).toContain('страница закрыта паролем');
      expect(no).toContain('Приложите снимок');
      expect(no).not.toContain('не сделано');
      expect(asked.length).toBe(before); // открыть нечего — модель не спрашиваем
    } finally { open.mockRestore(); has.mockRestore(); gen.mockRestore(); }
  });
});
