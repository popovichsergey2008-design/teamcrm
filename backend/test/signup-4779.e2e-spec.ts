import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
import { DbService } from '../src/database/db.service';
import { PartnersService } from '../src/modules/partners/partners.service';
import { PcStatsService } from '../src/modules/pconsole/pc-stats.service';

/** #4779: регистрация с сайта — первый шаг без имени и пространства, UTM, задача из демо, ошибки по-русски. */
describe('#4779 регистрация с сайта (e2e)', () => {
  let app: INestApplication;
  let http: any;
  let db: DbService;
  const uniq = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const H = (t: string) => ({ Authorization: `Bearer ${t}` });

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

  it('только почта и согласие → вход, знакомство после, метки сохранены, задача из демо в новом проекте', async () => {
    const email = `s_${uniq()}@t.test`;
    const reg = (await http.post('/api/auth/register').send({
      acceptPrivacy: true, email, password: 'Test-pass-2026', utm: { utm_source: 'site', utm_campaign: 'hero', evil: 'x' },
    }).expect(201)).body.data;
    const tok = reg.accessToken;
    const me = (await http.get('/api/me').set(H(tok)).expect(200)).body.data;
    expect(me.uiPrefs.setupNames).toBe(true);
    expect(reg.organizations[0].name).toBe('Моё пространство');
    const t = await db.one<{ signup_utm: Record<string, string> }>(`SELECT signup_utm FROM tenants WHERE id=$1`, [reg.organizations[0].tenantId]);
    expect(t?.signup_utm).toEqual({ utm_source: 'site', utm_campaign: 'hero' });

    const r = (await http.post('/api/onboarding/starter/demo-task').set(H(tok)).send({ title: 'Подготовить КП для клиента до пятницы' }).expect(201)).body.data;
    expect(r.projectId).toBeTruthy();
    const board = (await http.get(`/api/projects/${r.projectId}/board`).set(H(tok)).expect(200)).body.data;
    const titles = board.columns.flatMap((c: any) => c.tasks.map((x: any) => x.title));
    expect(titles).toContain('Подготовить КП для клиента до пятницы');
  });

  it('#5175: yclid, qv_go и первое касание — в карточке компании, отчёте по источникам и выгрузке', async () => {
    const campaign = `c${uniq()}`;
    const reg = (await http.post('/api/auth/register').send({
      acceptPrivacy: true, email: `u_${uniq()}@t.test`, password: 'Test-pass-2026',
      utm: { utm_source: 'yandex', utm_medium: 'cpc', utm_campaign: campaign, yclid: '777', qv_go: 'tg-01', ft_utm_source: 'dzen', ft_qv_go: 'dz-1' },
    }).expect(201)).body.data;
    const id = String(reg.organizations[0].tenantId);
    const card = (await app.get(PcStatsService, { strict: false }).tenants()).find((t) => t.id === id);
    expect(card?.signup).toMatchObject({
      signup_utm_source: 'yandex', signup_utm_campaign: campaign, signup_yclid: '777', signup_qv_go: 'tg-01',
      signup_utm_content: null, first_touch: { utm_source: 'dzen', qv_go: 'dz-1' }, invited_by: null,
    });
    const partners = app.get(PartnersService, { strict: false });
    expect((await partners.sources()).find((r) => r.campaign === campaign)).toEqual({ source: 'yandex', campaign, go: 'tg-01', signups: 1, teams: 0, paid: 0 });
    expect(await partners.sourcesCsv()).toContain(`yandex;${campaign};tg-01;1;0;0`);
    expect(await partners.signupsCsv()).toContain('777;tg-01;dzen;;dz-1;');
    // компания с отметкой «тестовая» в отчёт по источникам не попадает
    await db.query(`UPDATE tenants SET is_test = true WHERE id = $1`, [id]);
    expect((await partners.sources()).some((r) => r.campaign === campaign)).toBe(false);
  });

  it('пробный период: лимиты видны; 21-я задача голосом — отказ, текстом можно (п. 4)', async () => {
    const reg = (await http.post('/api/auth/register').send({ acceptPrivacy: true, email: `l_${uniq()}@t.test`, password: 'Test-pass-2026' }).expect(201)).body.data;
    const tok = reg.accessToken;
    const tenantId = reg.organizations[0].tenantId;
    const lim = (await http.get('/api/billing/trial-limits').set(H(tok)).expect(200)).body.data;
    expect(lim).toMatchObject({ trial: true, callAi: { used: 0, limit: 1, maxMinutes: 15 }, voiceTasks: { used: 0, limit: 20 } });
    const p = (await http.post('/api/projects').set(H(tok)).send({ name: 'Лимиты' }).expect(201)).body.data;
    await db.query(`INSERT INTO trial_usage (tenant_id, kind, used) VALUES ($1, 'voice_task', 20)`, [tenantId]);
    const draft = { task: { projectId: p.id, title: 'Позвонить клиенту', tagsConfirmed: true, confirmedWithoutTags: true } };
    const voice = (await http.post('/api/nl/batches').set(H(tok)).send({ drafts: [draft], sourceType: 'voice' }).expect(201)).body.data;
    expect(voice.created).toBe(0);
    expect(JSON.stringify(voice)).toContain('Лимит задач голосом в пробный период исчерпан');
    const text = (await http.post('/api/nl/batches').set(H(tok)).send({ drafts: [draft], sourceType: 'text' }).expect(201)).body.data;
    expect(text.created).toBe(1);
  });

  it('ошибка почты — по-русски, с примером', async () => {
    const res = await http.post('/api/auth/register').send({ acceptPrivacy: true, email: 'a@b', password: 'Test-pass-2026' }).expect(400);
    expect(res.body.error.message).toMatch(/Проверьте почту/);
  });
});
