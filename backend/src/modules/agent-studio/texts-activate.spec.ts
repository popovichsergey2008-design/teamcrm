import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { AgentStudioController } from './agent-studio.controller';
import { tokenMayCall } from './agent-studio-rules';

describe('#5619: включить несколько текстов одним кодом', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
  const types = Reflect.getMetadata('design:paramtypes', AgentStudioController.prototype, 'textActivateMany') as ArgumentMetadata['metatype'][];
  const parse = (body: unknown) => pipe.transform(body, { type: 'body', metatype: types[1] });

  it('список доходит целиком, пустой и чужой вид — отказ', async () => {
    const body = { items: [{ kind: 'handbook', name: '06-doska.md', version: 1 }, { kind: 'qa', name: 'QU-001', version: 2 }] };
    expect(JSON.parse(JSON.stringify(await parse(structuredClone(body))))).toEqual(body);
    await expect(parse({ items: [] })).rejects.toBeDefined();
    await expect(parse({ items: [{ kind: 'prompt', name: 'x', version: 1 }] })).rejects.toBeDefined();
  });
  it('ключу обучения список можно, включать нельзя', () => {
    expect(tokenMayCall('GET', '/api/pc/agent/texts')).toBe(true);
    expect(tokenMayCall('POST', '/api/pc/agent/texts/activate')).toBe(false);
  });
  it('нет одной версии — ошибка внутри транзакции', async () => {
    const query = jest.fn(async (sql: string, p: unknown[]) => (sql.includes('RETURNING') ? { rows: [], rowCount: 0 } : { rows: [], rowCount: p[2] === 9 ? 0 : 1 }));
    const svc = new BotTextsService({ withTransaction: (fn: (c: unknown) => unknown) => fn({ query }) } as never);
    await expect(svc.activateMany([{ kind: 'handbook', name: 'a.md', version: 1 }])).resolves.toEqual([{ kind: 'handbook', name: 'a.md', from: null, to: 1 }]);
    await expect(svc.activateMany([{ kind: 'handbook', name: 'a.md', version: 1 }, { kind: 'handbook', name: 'b.md', version: 9 }])).rejects.toThrow(/ничего не включено/);
  });
});
