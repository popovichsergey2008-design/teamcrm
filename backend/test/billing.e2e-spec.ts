import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
import { DbService } from '../src/database/db.service';
import { BillingService } from '../src/modules/billing/billing.service';
import { TrialLettersScheduler } from '../src/modules/auth/trial-letters.scheduler';

/** Оплата (мастер-план релиза, этап 4): пробный период, «только чтение», места, уведомления. */
describe('Оплата подписки (e2e)', () => {
  let app: INestApplication;
  let http: any;
  let db: DbService;
  const uniq = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const H = (t: string) => ({ Authorization: `Bearer ${t}` });

  async function register() {
    const r = await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Bill', email: `bill_${uniq()}@t.test`, password: 'Test-pass-2026', fullName: 'Владелец' })
      .expect(201);
    return { token: r.body.data.accessToken as string, tenantId: String(r.body.data.user.tenantId) };
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.listen(0, '0.0.0.0');
    http = request(`http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
    db = app.get(DbService);
  });
  afterAll(async () => app?.close());

  it('новая компания — пробный период, тарифы видны, оплата без ключей честно отказывает', async () => {
    const o = await register();
    const v = (await http.get('/api/billing').set(H(o.token)).expect(200)).body.data;
    expect(v.status).toBe('TRIAL');
    expect(v.writable).toBe(true);
    expect(v.plans.length).toBeGreaterThan(0);
    expect(v.members).toBe(1);
    // в CI ключей ЮKassa нет
    const r = await http.post('/api/billing/checkout').set(H(o.token)).send({ plan: v.plans[0].code });
    if (!v.configured) expect(r.status).toBe(400);
  });

  it('пробный кончился и льгота прошла — «только чтение»: читать можно, писать нельзя, оплатить можно', async () => {
    const o = await register();
    await db.query(`INSERT INTO tenant_subscriptions (tenant_id, status, trial_ends_at) VALUES ($1,'TRIAL', now() - interval '5 days')
                    ON CONFLICT (tenant_id) DO UPDATE SET trial_ends_at = now() - interval '5 days'`, [o.tenantId]);
    // кэш состояния — сбрасываем, как после оплаты
    (app.get(BillingService) as any).cache.clear();
    expect((await http.get('/api/billing').set(H(o.token)).expect(200)).body.data.status).toBe('READ_ONLY');
    await http.get('/api/projects').set(H(o.token)).expect(200);
    const denied = await http.post('/api/projects').set(H(o.token)).send({ name: 'Нельзя' }).expect(403);
    expect(denied.body.error.details?.billing).toBe('read_only');
    // вход и поддержка не блокируются
    await http.post('/api/auth/email/resend').set(H(o.token)).expect(200);
  });

  it('«Пригласить команду · +1 мес»: шестой приглашённый — месяц к пробному один раз', async () => {
    const o = await register();
    const before = (await http.get('/api/billing').set(H(o.token)).expect(200)).body.data;
    expect(before.teamBonus).toMatchObject({ need: 6, invited: 0, grantedAt: null });
    const role = await db.one<{ id: string }>(`SELECT id FROM roles WHERE code = 'member' LIMIT 1`);
    // #5194 п. 7: засчитывается тот, кто вошёл и что-то сделал сам; пустой аккаунт — нет
    const chat = await db.one<{ id: string }>(`INSERT INTO chats (tenant_id, kind) VALUES ($1, 'group') RETURNING id::text`, [o.tenantId]);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const u = await db.one<{ id: string }>(`INSERT INTO users (tenant_id, email, full_name, password_hash, role_id) VALUES ($1, $2, 'Коллега', 'x', $3) RETURNING id::text`,
        [o.tenantId, `team_${i}_${uniq()}@t.test`, role!.id]);
      ids.push(u!.id);
    }
    const work = async (id: string) => {
      await db.query(`UPDATE users SET last_seen_at = now() WHERE id = $1`, [id]);
      await db.query(`INSERT INTO chat_messages (tenant_id, chat_id, author_id, body) VALUES ($1, $2, $3, 'привет')`, [o.tenantId, chat!.id, id]);
    };
    for (const id of ids.slice(0, 5)) await work(id);
    const five = (await http.get('/api/billing').set(H(o.token)).expect(200)).body.data;
    expect(five.teamBonus).toMatchObject({ invited: 5, grantedAt: null });
    await work(ids[5]);
    const after = (await http.get('/api/billing').set(H(o.token)).expect(200)).body.data;
    expect(after.teamBonus.invited).toBe(6);
    expect(after.teamBonus.grantedAt).toBeTruthy();
    const added = new Date(after.until).getTime() - new Date(before.until).getTime();
    expect(added / 86_400_000).toBeGreaterThanOrEqual(28);
    const again = (await http.get('/api/billing').set(H(o.token)).expect(200)).body.data;
    expect(again.until).toBe(after.until);
    const mails = await db.many(`SELECT event_key FROM mail_outbox WHERE tenant_id=$1 AND event_key = 'billing.team_bonus'`, [o.tenantId]);
    expect(mails.length).toBe(1);
  });

  it('#5755: приведённая компания оплатила — пригласившему месяц один раз; свои и партнёрские не в счёт', async () => {
    const boss = await register();
    const billing = app.get(BillingService);
    const link = async () => (await http.get('/api/me/referral-link').set(H(boss.token)).expect(200)).body.data;
    const view = async () => { (billing as any).cache.clear(); return (await http.get('/api/billing').set(H(boss.token)).expect(200)).body.data; };
    // до запуска всё по-старому
    expect((await view()).companyBonus).toBeNull();
    expect((await view()).teamBonus).toMatchObject({ need: 6 });
    // у тестового пространства новая акция видна и до запуска
    await db.query(`UPDATE tenants SET is_test = TRUE WHERE id = $1`, [boss.tenantId]);
    const before = await view();
    expect(before.companyBonus).toMatchObject({ registered: 0, paid: 0, granted: 0 });
    expect(before.teamBonus).toBeNull();
    const { code, url } = await link();
    expect(url).toContain(`/register?invite=${code}`);

    const bring = async (domain: string) => {
      const x = await http.post('/api/auth/register')
        .send({ acceptPrivacy: true, tenantName: 'Компания', email: `c_${uniq()}@${domain}`, password: 'Test-pass-2026', fullName: 'Директор', referralCode: code }).expect(201);
      const id = String(x.body.data.user.tenantId);
      expect(id).not.toBe(boss.tenantId); // своё пространство, а не пригласившего
      await db.query(`UPDATE tenants SET is_test = TRUE WHERE id = $1`, [id]);
      return id;
    };
    const pay = async (id: string) => {
      await db.query(`INSERT INTO billing_payments (tenant_id, plan_code, amount_rub, status, kind, is_test, paid_at)
                      SELECT $1, p.code, 449, 'succeeded', 'checkout', TRUE, now() FROM billing_plans p LIMIT 1`, [id]);
      return billing.settleCompanies(id);
    };
    const good = await bring(`new-${uniq()}.example`);
    const own = await bring('t.test'); // тот же домен, что у пригласившего
    const partner = await bring(`p-${uniq()}.example`);
    await db.query(`UPDATE tenants SET signup_ref = 'QEVO-TEST-A' WHERE id = $1`, [partner]);
    expect((await view()).companyBonus).toMatchObject({ registered: 1, paid: 0, skipped: 2 });

    expect(await pay(good)).toBe(1);
    expect(await billing.settleCompanies(good)).toBe(0); // повтор уведомления
    expect(await pay(own)).toBe(0);
    expect(await pay(partner)).toBe(0);
    const after = await view();
    expect(after.companyBonus).toMatchObject({ registered: 1, paid: 1, skipped: 2, granted: 1 });
    expect((new Date(after.until).getTime() - new Date(before.until).getTime()) / 86_400_000).toBeGreaterThanOrEqual(28);
    expect(JSON.stringify(after.companyBonus)).not.toContain('Компания');
    const mails = await db.many(`SELECT subject FROM mail_outbox WHERE tenant_id = $1 AND event_key = 'billing.company_bonus'`, [boss.tenantId]);
    expect(mails).toEqual([{ subject: '+1 месяц начислен' }]);

    // вторая компания — ещё месяц
    expect(await pay(await bring(`second-${uniq()}.example`))).toBe(1);
    expect((await view()).companyBonus).toMatchObject({ registered: 2, paid: 2, granted: 2 });
  });

  it('напоминание владельцу о конце пробного — одно письмо, без повторов', async () => {
    const o = await register();
    // #4779: пробный — 7 + 7 дней от регистрации (tenants.trial_ends_at); до конца осталось 2 дня
    await db.query(`UPDATE tenants SET created_at = now() - interval '12 days', trial_started_at = now() - interval '12 days',
                           trial_ends_at = now() + interval '2 days' WHERE id = $1`, [o.tenantId]);
    const svc = app.get(BillingService);
    const mails = async () => (await db.many(`SELECT event_key FROM mail_outbox WHERE tenant_id=$1 AND (event_key LIKE 'billing.%' OR event_key LIKE 'trial.%')`, [o.tenantId])).map((m: any) => m.event_key);
    // #5545: о пробном за 2 дня пишет Евгения, прежнее «заканчивается» о том же не уходит
    await svc.sweep(new Date());
    expect(await mails()).toEqual([]);
    const letters = app.get(TrialLettersScheduler);
    await letters.tick(new Date(Date.now() + 60_000));
    await letters.tick(new Date(Date.now() + 60_000));
    expect(await mails()).toEqual(['trial.1']);
    // #5704: пробный кончился, не платил — «Не оплачен» не приходит; платил и не продлил — приходит
    await db.query(`UPDATE tenants SET trial_ends_at = now() - interval '1 hour' WHERE id=$1`, [o.tenantId]);
    await svc.sweep(new Date());
    expect(await mails()).toEqual(['trial.1']);
    await db.query(`INSERT INTO tenant_subscriptions (tenant_id, current_period_end) VALUES ($1, now() - interval '1 hour')
                    ON CONFLICT (tenant_id) DO UPDATE SET current_period_end = EXCLUDED.current_period_end`, [o.tenantId]);
    await svc.sweep(new Date());
    expect((await mails()).sort()).toEqual(['billing.grace', 'trial.1']);
  });

  it('уведомление ЮKassa о неизвестном платеже и повтор — 200, без последствий', async () => {
    const body = { type: 'notification', event: 'payment.succeeded', object: { id: `test-${uniq()}` } };
    await http.post('/api/billing/yookassa/webhook').send(body).expect(200);
    await http.post('/api/billing/yookassa/webhook').send(body).expect(200);
    const n = await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM billing_webhook_events WHERE provider_event_id=$1`, [`payment.succeeded:${body.object.id}`]);
    expect(n!.n).toBe(1);
  });

  it('оплаченный тариф ограничивает число сотрудников', async () => {
    const o = await register();
    await db.query(`INSERT INTO tenant_subscriptions (tenant_id, status, plan_code, current_period_end) VALUES ($1,'ACTIVE','start', now() + interval '20 days')
                    ON CONFLICT (tenant_id) DO UPDATE SET plan_code='start', current_period_end = now() + interval '20 days'`, [o.tenantId]);
    (app.get(BillingService) as any).cache.clear();
    const emails = Array.from({ length: 5 }, () => `seat_${uniq()}@t.test`);
    const r = await http.post('/api/invites/batch').set(H(o.token)).send({ emails, role: 'member' }).expect(400);
    expect(r.body.error.message).toMatch(/до 5 сотрудников/);
  });
});
