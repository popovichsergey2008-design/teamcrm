import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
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
    if (was === undefined) delete process.env.VAULT_TENANTS; else process.env.VAULT_TENANTS = was;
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

    const board = (await http.get(V).set(O).expect(200)).body.data;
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
  }, 60_000);

  it('пространству не из списка раздел закрыт', async () => {
    process.env.VAULT_TENANTS = '0';
    const o = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Василёк', email: `v_${uniq()}@t.test`, password: PASS, fullName: 'Вера' }).expect(201)).body.data;
    expect((await http.get(V).set(H(o.accessToken)).expect(200)).body.data).toEqual({ enabled: false });
    await http.post(`${V}/sections`).set(H(o.accessToken)).send({ name: 'Х' }).expect(404);
    process.env.VAULT_TENANTS = '*';
  }, 60_000);
});
