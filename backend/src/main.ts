import 'reflect-metadata';
import { ValidationPipe, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { RedisIoAdapter } from './common/auth/redis-io.adapter';
import { REQUEST_ID_HEADER, requestId } from './common/http/request-id.middleware';
import { securityHeaders } from './common/http/security-headers.middleware';
import { installEnClock } from './common/time/en-clock';

// #5417: в EN часы без ведущего нуля во всех текстах сервера
installEnClock();

/** Предел тела JSON-запроса; превышение — 413 с пределом в тексте (all-exceptions.filter). */
export const JSON_BODY_LIMIT = '2mb';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  const config = app.get(ConfigService);
  /*
    API стоит за edge-nginx: без доверия к первому прокси @Ip() отдаёт адрес контейнера
    (172.18.x.x), и в списке устройств у всех сессий один и тот же «IP». Один прокси —
    один уровень доверия; заголовок X-Forwarded-For nginx выставляет сам.
  */
  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  // Номер каждого запроса — в ответ и в журнал: нитка между экраном человека и логом.
  app.use(requestId);
  app.use(securityHeaders);
  /*
    НЕ подключать здесь express.json() даже на один адрес: Nest видит в стеке слой
    jsonParser и решает, что общий разбор JSON уже есть, — и тела ВСЕХ запросов
    приходят пустыми (29.10 так легли вход и обновление сессий у всех).

    #5191: штатный useBodyParser — общий разбор JSON с большим пределом (не express.json
    на один адрес). По умолчанию 100 КБ: промпт консоли на 23 тыс. русских символов,
    присланный экранированными кодами (6 байт на букву), уже не влезал — и был 500.
  */
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });

  /*
    Всё приложение живёт под `/api`, кроме метрик.

    Наружный nginx проксирует в приложение только `/api/`, `/socket.io/` и `/ws/meet`.
    Оставив метрики под общим префиксом, мы бы выставили наружу длину очереди поддержки
    и состояние модели. Вне префикса они доступны только изнутри docker-сети, где и
    стоит Prometheus, — это дешевле и надёжнее ещё одного секрета.
  */
  app.setGlobalPrefix('api', { exclude: ['metrics'] });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const corsList = config
    .getOrThrow<string>('CORS_ORIGIN')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: corsList.length > 1 ? corsList : corsList[0],
    credentials: true,
    // Иначе браузер спрячет заголовок от скрипта, и клиент номер не увидит.
    exposedHeaders: [REQUEST_ID_HEADER],
  });

  app.useWebSocketAdapter(new RedisIoAdapter(app));

  const swaggerConfig = new DocumentBuilder()
    .setTitle('QEVO API')
    .setDescription('Этап 1 — каркас: auth/RBAC, projects, tasks, deals, board, realtime')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const port = Number(config.get('PORT') ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`QEVO backend on :${port} (docs at /api/docs)`);
}

bootstrap();
