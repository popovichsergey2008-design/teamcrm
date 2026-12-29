import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
import { DbService } from '../src/database/db.service';
import { RedisIoAdapter } from '../src/common/auth/redis-io.adapter';

/** #5682, волна 1: «Доступы» через настоящий API — права, подтверждение входа, журнал, уход сотрудника. */
describe('раздел «Доступы» (e2e)', () => {
  let app: INestApplication;
  let http: any;
  const uniq = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const H = (t: string) => ({ Authorization: `Bearer ${t}` });
  const PASS = 'Test-pass-2026';
  const V = '/api/vault';
  const was = process.env.VAULT_TENANTS;
  const home = process.env.PLATFORM_TENANT_ID;
  const back = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

  beforeAll(async () => {
    process.env.VAULT_TENANTS = '*';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useWebSocketAdapter(new RedisIoAdapter(app));
    await app.listen(0, '0.0.0.0');
    http = request(`http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
  });
  afterAll(async () => {
    back('VAULT_TENANTS', was); back('PLATFORM_TENANT_ID', home);
    await app?.close();
  });

  it('пароль открывает только тот, кому можно, а при уходе доступы передаются', async () => {
    const owner = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Ромашка', email: `v_${uniq()}@t.test`, password: PASS, fullName: 'Ольга Владелец' }).expect(201)).body.data;
    const O = H(owner.accessToken);
    const ownerId = String(owner.user.id);
    const mateEmail = `v_m_${uniq()}@t.test`;
    const mate = (await http.post('/api/users').set(O).send({ email: mateEmail, fullName: 'Антон', password: PASS, role: 'member' }).expect(201)).body.data;
    const M = H((await http.post('/api/auth/login').send({ email: mateEmail, password: PASS }).expect(201)).body.data.accessToken);
    await http.post('/api/projects').set(O).send({ name: 'Общий' }).expect(201);

    // своё пространство: личную почту можно сохранить, с пометкой «риск» (#5699, п. 4)
    process.env.PLATFORM_TENANT_ID = String(owner.user.tenantId);
    const board = (await http.get(V).set(O).expect(200)).body.data;
    expect(board.strict).toBe(false);
    expect(board.sections).toHaveLength(9);
    const section = board.sections[4].id;
    expect((await http.get(`${V}/nav`).set(M).expect(200)).body.data.visible).toBe(false);
    await http.post(`${V}/items`).set(O).send({ sectionId: section }).expect(400);

    const item = (await http.post(`${V}/items`).set(O).send({
      sectionId: section, service: 'Дзен', password: 'Секрет-77', ownerUserId: String(mate.id),
      contacts: [{ kind: 'email', value: 'anton@gmail.com', personalUserId: String(mate.id) }],
    }).expect(201)).body.data;
    expect(item.risk).toBe(true);
    expect(JSON.stringify(item)).not.toContain('Секрет');

    const reveal = (who: Record<string, string>) => http.post(`${V}/items/${item.id}/reveal`).set(who).set('Idempotency-Key', 'vault-e2e-0001').send({ how: 'show' });
    await reveal(M).expect(404);
    const ask = await reveal(O).expect(403);
    expect(ask.body.error.details.vaultConfirm).toBe(true);
    await http.post(`${V}/confirm`).set(O).send({ password: 'не тот' }).expect(400);
    await http.post(`${V}/confirm`).set(O).send({ password: PASS }).expect(200);
    expect((await reveal(O).expect(200)).body.data.password).toBe('Секрет-77');

    const log = (await http.get(`${V}/log`).set(O).expect(200)).body.data as { action: string }[];
    expect(log.map((l) => l.action)).toEqual(['show', 'denied', 'create']);
    await http.get(`${V}/log`).set(M).expect(403);

    // отключить молча нельзя — сначала окно с доступами
    const stop = await http.patch(`/api/users/${mate.id}`).set(O).send({ isActive: false }).expect(409);
    expect(stop.body.error.details.vaultLeave).toBe(true);
    const plan = (await http.get(`${V}/leave/${mate.id}`).set(O).expect(200)).body.data;
    expect(plan.items[0].actions).toEqual(['email', 'password', 'owner']);
    const done = (await http.post(`${V}/leave/${mate.id}`).set(O).send({ owners: { [item.id]: ownerId }, createTask: true }).expect(200)).body.data;
    expect(done.taskError).toBeNull();
    expect((await http.get(`${V}/items/${item.id}`).set(O).expect(200)).body.data.owner.id).toBe(ownerId);
    await http.get(V).set(M).expect(403);

    // отметка пункта обновляет дату смены пароля
    const task = done.tasks[0].id;
    const list = (await http.get(`/api/tasks/${task}/checklist`).set(O).expect(200)).body.data as { id: string; text: string }[];
    expect(list).toHaveLength(3);
    await http.patch(`/api/tasks/${task}/checklist/${list.find((x) => x.text.includes('пароль'))!.id}`).set(O).send({ isDone: true }).expect(200);
    const after = (await http.get(`${V}/items/${item.id}/log`).set(O).expect(200)).body.data as { action: string }[];
    expect(after[0].action).toBe('password_changed');
    const end = (await http.get(V).set(O).expect(200)).body.data;
    expect([end.afterLeave, end.items[0].changeAfter]).toEqual([true, null]);
    back('PLATFORM_TENANT_ID', home);
  }, 60_000);

  it('#5699, #5701: у клиента личное не сохраняется; уведомления — ответственному или владельцу', async () => {
    const o = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Лютик', email: `v_${uniq()}@t.test`, password: PASS, fullName: 'Олег Владелец' }).expect(201)).body.data;
    const O = H(o.accessToken);
    const person = async (fullName: string) => {
      const email = `v_${uniq()}@t.test`;
      const u = (await http.post('/api/users').set(O).send({ email, fullName, password: PASS, role: 'member' }).expect(201)).body.data;
      return { id: String(u.id), H: H((await http.post('/api/auth/login').send({ email, password: PASS }).expect(201)).body.data.accessToken) };
    };
    const [resp, staff] = [await person('Рита'), await person('Семён')];
    await http.post('/api/projects').set(O).send({ name: 'Общий' }).expect(201);
    const board = (await http.get(V).set(O).expect(200)).body.data;
    expect(board.strict).toBe(true);
    const [s1, s2] = [board.sections[0].id, board.sections[1].id];
    const add = (who: Record<string, string>, sectionId: string, service: string, x: object) =>
      http.post(`${V}/items`).set(who).send({ sectionId, service, password: 'Секрет-88', ownerUserId: staff.id, ...x });

    // личное, незнакомое и личная почта логином — нет; почта и номер компании — да
    expect((await add(O, s1, 'VK', { contacts: [{ kind: 'email', value: 'x@gmail.com' }] }).expect(400)).body.error.details.mark).toBe('personal');
    expect((await add(O, s1, 'VK', { contacts: [{ kind: 'phone', value: '+7 925 300-40-50' }] }).expect(400)).body.error.details.mark).toBe('unknown');
    await add(O, s1, 'VK', { login: 'x@gmail.com' }).expect(400);
    for (const c of [{ kind: 'email', value: 'x@gmail.com' }, { kind: 'phone', value: '+7 925 300-40-50' }]) await http.post(`${V}/company`).set(O).send(c).expect(200);
    const contacts = [{ kind: 'email', value: 'x@gmail.com' }, { kind: 'phone', value: '+7 925 300-40-50' }];
    await http.put(`${V}/sections/${s1}/responsible`).set(O).send({ userId: resp.id }).expect(200);
    for (const s of [s1, s2]) await http.put(`${V}/sections/${s}/grants`).set(O).send({ userId: staff.id, list: true, reveal: true, edit: true }).expect(200);

    const db = app.get(DbService);
    // уведомление уходит после ответа — ждём строку, а не время
    const got = async (userId: string, key: string, n: number) => {
      for (let i = 0; i < 40; i++) {
        const rows = await db.many<{ title: string; body: string; path: string }>(`SELECT title, body, path FROM notification_inbox WHERE user_id=$1::bigint AND event_key=$2 ORDER BY id`, [userId, key]);
        if (rows.length >= n) return rows;
        await new Promise((r) => { setTimeout(r, 100); });
      }
      return [];
    };
    const count = async (userId: string) => Number((await db.one<{ n: string }>(`SELECT count(*) AS n FROM notification_inbox WHERE user_id=$1::bigint AND event_key LIKE 'vault.%'`, [userId]))!.n);
    const ownerId = String(o.user.id);

    // 1) раздел с ответственным — ему; 2) без ответственного — владельцу
    const vk = (await add(staff.H, s1, 'VK', { contacts }).expect(201)).body.data;
    const [first] = await got(resp.id, 'vault.created', 1);
    expect(first.path).toBe(`/vault/${s1}/${vk.id}`);
    expect(first.body).toContain('Почта корпоративная, телефон корпоративный');
    expect(JSON.stringify(first)).not.toMatch(/Секрет|gmail/);
    expect(await count(ownerId)).toBe(0);
    const ga = (await add(staff.H, s2, 'Аналитика', { contacts }).expect(201)).body.data;
    expect(await got(ownerId, 'vault.created', 1)).toHaveLength(1);
    await http.patch(`${V}/items/${vk.id}`).set(staff.H).send({ password: 'Секрет-99' }).expect(200);
    expect(await got(resp.id, 'vault.password', 1)).toHaveLength(1);

    // уходит сотрудник: каждому — его раздел
    await http.post(`${V}/leave/${staff.id}`).set(O).send({ owners: { [vk.id]: resp.id, [ga.id]: ownerId }, createTask: false }).expect(200);
    expect((await got(resp.id, 'vault.leave', 1))[0].body).toMatch(/VK .*сменить пароль.*Отвечает: Рита/);
    expect((await got(ownerId, 'vault.leave', 1))[0].body).toMatch(/Аналитика/);
    const left = (await http.get(V).set(O).expect(200)).body.data.items as { id: string; changeAfter: string | null }[];
    expect(left.filter((x) => x.changeAfter === 'Семён')).toHaveLength(2);

    // 3) уходит сам ответственный — владельцу
    await http.post(`${V}/leave/${resp.id}`).set(O).send({ owners: { [vk.id]: ownerId }, createTask: false }).expect(200);
    const last = (await got(ownerId, 'vault.leave', 2))[1];
    expect(last.body).toMatch(/VK/);
    expect(last.body).toContain('Без ответственного');
  }, 90_000);

  it('пространству не из списка раздел закрыт', async () => {
    process.env.VAULT_TENANTS = '0';
    const o = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Василёк', email: `v_${uniq()}@t.test`, password: PASS, fullName: 'Вера' }).expect(201)).body.data;
    expect((await http.get(V).set(H(o.accessToken)).expect(200)).body.data).toEqual({ enabled: false });
    await http.post(`${V}/sections`).set(H(o.accessToken)).send({ name: 'Х' }).expect(404);
    process.env.VAULT_TENANTS = '*';
  }, 60_000);
});
