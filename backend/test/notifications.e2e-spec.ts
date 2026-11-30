import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/http/all-exceptions.filter';
import { ResponseInterceptor } from '../src/common/http/response.interceptor';
import { RedisIoAdapter } from '../src/common/auth/redis-io.adapter';
import { DbService } from '../src/database/db.service';

/**
 * Почтовые уведомления по задачам.
 *
 * Отправку наружу не трогаем: без ключа сервиса транспорт пишет в журнал.
 * Проверяем то, что и должно проверяться, — доходит ли событие до очереди,
 * кому, не дублируется ли и слушаются ли настройки.
 */
describe('Почтовые уведомления (e2e)', () => {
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
    app.useWebSocketAdapter(new RedisIoAdapter(app));
    await app.listen(0, '0.0.0.0');
    http = request(`http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
    db = app.get(DbService);
  });
  afterAll(async () => app?.close());

  // письма входа (подтверждение почты новому владельцу) — не уведомления о задачах
  const readMail = (email: string) =>
    db.many<{ subject: string; event_key: string; body_text: string }>(
      `SELECT subject, event_key, body_text FROM mail_outbox WHERE to_email=$1 AND event_key NOT LIKE 'auth.%' ORDER BY id`, [email]);

  /**
   * Письмо ставится в очередь, не задерживая ответ пользователю, поэтому сразу
   * после запроса его может ещё не быть. Ждём появления нужного события.
   */
  const mailFor = async (email: string, expect?: { event: string; count?: number }) => {
    for (let i = 0; i < 40; i++) {
      const rows = await readMail(email);
      if (!expect) return rows;
      if (rows.filter((m) => m.event_key === expect.event).length >= (expect.count ?? 1)) return rows;
      await new Promise((r) => setTimeout(r, 100));
    }
    return readMail(email);
  };

  it('исполнитель получает письма о задаче, автор действия — нет', async () => {
    const ownerEmail = `own_${uniq()}@t.test`;
    const reg = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Почта', email: ownerEmail, password: 'Test-pass-2026', fullName: 'Ольга Владелец' })
      .expect(201)).body.data;
    const tok = reg.accessToken;

    // исполнитель — отдельный человек, иначе письмо себе же и не полагается
    const execEmail = `exe_${uniq()}@t.test`;
    const exec = (await http.post('/api/users').set(H(tok))
      .send({ email: execEmail, password: 'Test-pass-2026', fullName: 'Иван Исполнитель', role: 'member' })
      .expect(201)).body.data;

    const proj = (await http.post('/api/projects').set(H(tok)).send({ name: 'Проект' }).expect(201)).body.data;
    const board = (await http.get(`/api/projects/${proj.id}/board`).set(H(tok)).expect(200)).body.data;
    const col = board.columns[0].id;

    const task = (await http.post('/api/tasks').set(H(tok))
      .send({ projectId: proj.id, columnId: col, title: 'Обновить прайс', assigneeId: exec.id })
      .expect(201)).body.data;

    const created = await mailFor(execEmail, { event: 'task.created' });
    expect(created.some((m) => m.event_key === 'task.created')).toBe(true);
    expect(created[0].body_text).toContain('Обновить прайс');
    // Ссылка обязана открывать саму задачу: старый формат со строкой запроса
    // приложение молча уводило в «Фокус дня», и задача выглядела потерянной.
    expect(created[0].body_text).toMatch(/\/projects\/\d+\/task\/\d+/);
    expect(created[0].body_text).toContain('Ольга Владелец'); // видно, кто поставил
    // А вот автору действия письма НЕТ: он сам эту задачу и поставил. Раньше письмо
    // приходило и ему — вместе с дублем в Telegram, — и человек получал уведомление
    // о собственном нажатии кнопки. Включить обратно можно переключателем «task.own».
    const mine = await mailFor(ownerEmail, { event: 'task.created' });
    expect(mine).toHaveLength(0);

    // комментарий владельца → письмо исполнителю
    await http.post(`/api/tasks/${task.id}/comments`).set(H(tok)).send({ body: 'Уточнение по срокам' }).expect(201);
    const afterComment = await mailFor(execEmail, { event: 'task.commented' });
    const comment = afterComment.find((m) => m.event_key === 'task.commented');
    expect(comment).toBeTruthy();
    expect(comment!.body_text).toContain('Уточнение по срокам');

    // перенос в другую колонку → письмо о смене статуса
    const target = board.columns[1]?.id;
    if (target) {
      await http.post(`/api/tasks/${task.id}/move`).set(H(tok)).send({ columnId: target, position: 0 }).expect(201);
      const afterMove = await mailFor(execEmail, { event: 'task.status' });
      expect(afterMove.some((m) => m.event_key === 'task.status')).toBe(true);
      // повторный перенос в ту же колонку письмо не плодит
      await http.post(`/api/tasks/${task.id}/move`).set(H(tok)).send({ columnId: target, position: 0 }).expect(201);
      await new Promise((r) => setTimeout(r, 500)); // дали шанс появиться лишнему письму
      const again = await readMail(execEmail);
      expect(again.filter((m) => m.event_key === 'task.status').length).toBe(1);

      // Вернули в работу и закрыли снова — это новое событие, а не повтор старого.
      // Раньше ключ повтора состоял из колонки, и о повторной сдаче работы никто
      // не узнавал: второе «готово» уходило в тишину.
      const back = board.columns[0].id;
      await http.post(`/api/tasks/${task.id}/move`).set(H(tok)).send({ columnId: back, position: 0 }).expect(201);
      await http.post(`/api/tasks/${task.id}/move`).set(H(tok)).send({ columnId: target, position: 0 }).expect(201);
      const cycled = await mailFor(execEmail, { event: 'task.status', count: 3 });
      expect(cycled.filter((m) => m.event_key === 'task.status').length).toBe(3);
    }
  });

  it('настройки выключают письма, отписка из письма — тоже', async () => {
    const email = `pr_${uniq()}@t.test`;
    const reg = (await http.post('/api/auth/register')
      .send({ acceptPrivacy: true, tenantName: 'Настройки', email, password: 'Test-pass-2026', fullName: 'Пётр Настройка' })
      .expect(201)).body.data;
    const tok = reg.accessToken;

    const prefs = (await http.get('/api/notifications/prefs').set(H(tok)).expect(200)).body.data;
    // Список полный: новый повод для письма обязан появиться и здесь, иначе человек
    // получает письма, которые нечем выключить.
    expect(prefs.map((p: any) => p.eventKey).sort()).toEqual([
      'chat.direct', 'feed.announcement', 'feed.mention', 'sprint',
      'task.commented', 'task.created', 'task.own', 'task.status', 'telegram.focus', 'telegram.mirror',
    ]);
    // По умолчанию письма приходят — кроме одного: о СВОИХ действиях их нет.
    // Поставил задачу, перенёс карточку, написал комментарий — человек и так знает,
    // что он это сделал, а письмо и дубль в Telegram про себя самого только мешают.
    for (const p of prefs as any[]) {
      expect(p.enabled).toBe(p.eventKey !== 'task.own');
    }

    // дубль в мессенджер выключается отдельно от самих поводов для письма
    await http.put('/api/notifications/prefs').set(H(tok))
      .send({ eventKey: 'telegram.mirror', enabled: false }).expect(200);
    const tg = (await http.get('/api/notifications/prefs').set(H(tok)).expect(200)).body.data;
    expect(tg.find((p: any) => p.eventKey === 'telegram.mirror').enabled).toBe(false);

    await http.put('/api/notifications/prefs').set(H(tok))
      .send({ eventKey: 'task.created', enabled: false }).expect(200);
    const off = (await http.get('/api/notifications/prefs').set(H(tok)).expect(200)).body.data;
    expect(off.find((p: any) => p.eventKey === 'task.created').enabled).toBe(false);

    // неизвестное событие не принимаем
    await http.put('/api/notifications/prefs').set(H(tok))
      .send({ eventKey: 'task.whatever', enabled: false }).expect(400);

    // Письма о собственных действиях выключены по умолчанию, но их можно ВКЛЮЧИТЬ:
    // кому-то нужно видеть письмо целиком — например, чтобы переслать его дальше.
    await http.put('/api/notifications/prefs').set(H(tok))
      .send({ eventKey: 'task.own', enabled: true }).expect(200);
    const own = (await http.get('/api/notifications/prefs').set(H(tok)).expect(200)).body.data;
    expect(own.find((p: any) => p.eventKey === 'task.own').enabled).toBe(true);

    // отписка по битому токену не должна ничего менять и не должна падать
    await http.get('/api/notifications/unsubscribe?token=нет-такого').expect(404);
  });
});
