import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { AgentStudioController } from './agent-studio.controller';

/** #5508: набор проверок терял фразы и ожидаемые результаты при разборе запроса. */
describe('набор проверок: вложенные случаи доходят целиком', () => {
  it('как в main.ts: whitelist + неявные преобразования', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
    const types = Reflect.getMetadata('design:paramtypes', AgentStudioController.prototype, 'evalCreate') as ArgumentMetadata['metatype'][];
    const body = { key: 'message.tasks', name: 'Поручения', cases: [{ title: 'просьба', input: { text: 'Вера, пришли отчёт' }, expected: { minItems: 1, contains: ['отчёт'] } }] };
    const out = await pipe.transform(structuredClone(body), { type: 'body', metatype: types[1] });
    expect(JSON.parse(JSON.stringify(out))).toEqual(body);
  });
});
