import { Body, Controller, Module, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AllExceptionsFilter } from './all-exceptions.filter';

/*
  #5191: промпт консоли длиннее ~23 тыс. символов давал 500 — тело JSON упиралось в
  предел 100 КБ по умолчанию. Предел поднят штатным useBodyParser (как в main.ts), а
  превышение — 413 с размерами вместо 500. Проверяем и что обычные тела по-прежнему
  разбираются: 29.10 неудачный парсер оставил пустыми тела ВСЕХ запросов.
*/
@Controller('echo')
class EchoController {
  @Post()
  echo(@Body() body: { text?: string }) {
    return { len: String(body?.text ?? '').length };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

describe('#5191 предел тела JSON', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [EchoModule] }).compile();
    app = mod.createNestApplication<NestExpressApplication>();
    app.useBodyParser('json', { limit: '2mb' });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });
  afterAll(() => app.close());

  it('маленькое тело разбирается как раньше', async () => {
    const r = await request(app.getHttpServer()).post('/echo').send({ text: 'привет' });
    expect(r.status).toBe(201);
    expect(r.body.len).toBe(6);
  });

  it('промпт 33 тыс. русских символов в экранированном JSON проходит', async () => {
    const text = 'п'.repeat(33_000);
    const raw = JSON.stringify({ text }).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    expect(raw.length).toBeGreaterThan(190_000);
    const r = await request(app.getHttpServer()).post('/echo').set('content-type', 'application/json').send(raw);
    expect(r.status).toBe(201);
    expect(r.body.len).toBe(33_000);
  });

  it('больше предела — 413 с размерами, не 500', async () => {
    const r = await request(app.getHttpServer()).post('/echo').send({ text: 'x'.repeat(3 * 1024 * 1024) });
    expect(r.status).toBe(413);
    expect(r.body.error.message).toMatch(/предел 2048 КБ/);
  });
});
