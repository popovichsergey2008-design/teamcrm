import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
import { RedisIoAdapter } from '../src/common/auth/redis-io.adapter';
import { DbService } from '../src/database/db.service';
import { AccountDeletionService } from '../src/modules/account/account-deletion.service';

/** #5663 п. 6: удалить свой аккаунт, передумать, удалить насовсем — и не бросить компанию без владельца. */
describe('удаление аккаунта (e2e)', () => {
  let app: INestApplication;
  let http: any;
  const uniq = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const H = (t: string) => ({ Authorization: `Bearer ${t}` });
  const password = 'Test-pass-2026';

  beforeAll(async () => {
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
  afterAll(async () => { await app?.close(); });

  it('пароль обязателен, вход отменяет, через две недели аккаунт стёрт, а задачи компании на месте', async () => {
    const owner = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'DEL', email: `del_${uniq()}@t.test`, password, fullName: 'Ольга' }).expect(201)).body.data;
    const O = H(owner.accessToken);
    const email = `delw_${uniq()}@t.test`;
    const doer = (await http.post('/api/users').set(O).send({ email, fullName: 'Иван Петров', password, role: 'member' }).expect(201)).body.data;
    const login = async () => H((await http.post('/api/auth/login').send({ email, password }).expect(201)).body.data.accessToken);
    const proj = (await http.post('/api/projects').set(O).send({ name: 'П' }).expect(201)).body.data;
    const task = (await http.post('/api/tasks').set(O).send({ projectId: proj.id, title: 'Работа Ивана', assigneeId: String(doer.id) }).expect(201)).body.data;

    // единственный владелец компании с людьми уйти не может
    await http.post('/api/me/deletion').set(O).send({ password }).expect(409);

    let M = await login();
    expect((await http.get('/api/me/deletion').set(M).expect(200)).body.data).toMatchObject({ graceDays: 14, blocked: [], solo: [] });
    await http.post('/api/me/deletion').set(M).send({ password: 'не тот пароль' }).expect(400);
    await http.post('/api/me/deletion').set(M).send({ password }).expect(201);
    await http.get('/api/me').set(M).expect(401); // сеансы закрыты сразу

    const db = app.get(DbService);
    const account = (await db.one<{ account_id: string }>('SELECT account_id::text FROM users WHERE id = $1', [doer.id]))!.account_id;
    const status = async () => (await db.many<{ status: string }>('SELECT status FROM account_deletions WHERE account_id = $1 ORDER BY id', [account])).map((r) => r.status);
    M = await login();
    await http.get('/api/me').set(M).expect(200);
    expect(await status()).toEqual(['cancelled']);

    await http.post('/api/me/deletion').set(M).send({ password }).expect(201);
    const service = app.get(AccountDeletionService);
    await service.sweep();
    expect(await status()).toEqual(['cancelled', 'pending']); // срок не вышел

    await db.query(`UPDATE account_deletions SET delete_after = now() - interval '1 minute' WHERE account_id = $1 AND status = 'pending'`, [account]);
    await service.sweep();
    expect(await status()).toEqual(['cancelled', 'done']);
    await http.post('/api/auth/login').send({ email, password }).expect(401);
    const row = await db.one<any>('SELECT full_name, email, is_active, account_id FROM users WHERE id = $1', [doer.id]);
    expect(row).toMatchObject({ full_name: 'Удалённый сотрудник', is_active: false, account_id: null });
    expect(row.email).not.toContain('delw_');
    expect(await db.one('SELECT id FROM accounts WHERE id = $1', [account])).toBeNull();
    expect(await db.one('SELECT id FROM tasks WHERE id = $1 AND deleted_at IS NULL', [task.id])).toBeTruthy();
  });
});
