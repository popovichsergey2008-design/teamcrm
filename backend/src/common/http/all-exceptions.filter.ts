import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { validationRu } from './validation-ru';
import { Request, Response } from 'express';
import { ApiError, ErrorCode } from './api-response';
import { requestIdOf } from './request-id.middleware';
import { errorSink } from '../errors/error-report';
import { BUILD_VERSION } from '../build-info';

/** Приводит любое исключение к конверту {ok:false,error:{code,message,details}}. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const requestId = requestIdOf(ctx.getRequest<Request>());

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = 'INTERNAL';
    let message = 'Internal server error';
    let details: Record<string, unknown> | undefined;

    // #5191: тело больше предела разбора JSON — не «сбой сервера», а понятный отказ с размерами
    const tooLarge = exception as { type?: string; length?: number; limit?: number } | null;
    if (tooLarge && typeof tooLarge === 'object' && tooLarge.type === 'entity.too.large') {
      const kb = (n?: number) => (Number.isFinite(n) ? `${Math.ceil(Number(n) / 1024)} КБ` : '?');
      status = HttpStatus.PAYLOAD_TOO_LARGE;
      code = 'VALIDATION_FAILED';
      message = `Запрос слишком большой: ${kb(tooLarge.length)}, предел ${kb(tooLarge.limit)}. Сократите текст.`;
      details = { length: tooLarge.length ?? null, limit: tooLarge.limit ?? null };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null && 'code' in body) {
        // AppException
        const b = body as any;
        code = b.code;
        message = b.message;
        details = b.details;
      } else {
        // штатные Nest-исключения (ValidationPipe и пр.)
        code = this.mapStatus(status);
        const b = body as any;
        message = (typeof b === 'string' ? b : b?.message) ?? exception.message;
        if (Array.isArray(message)) {
          // class-validator возвращает массив сообщений — показываем их пользователю, по-русски (#4779)
          const ru = [...new Set((message as string[]).map(validationRu))];
          details = { messages: ru };
          message = ru.join('; ') || 'Проверьте правильность заполнения полей';
          code = 'VALIDATION_FAILED';
        }
      }
    } else {
      // Номер запроса — в журнал: по нему обращение в поддержку сходится с этой строкой.
      this.logger.error(`[${requestId ?? '-'}] ${exception instanceof Error ? exception.stack : String(exception)}`);
    }

    // Сбои сервера (5xx) — в консоль разработчика, сгруппированными и очищенными.
    if (status >= 500) {
      const req = ctx.getRequest<Request & { user?: { tenantId?: string; userId?: string } }>();
      const err = exception instanceof Error ? exception : null;
      errorSink.report?.({
        source: 'server', kind: err?.name ?? 'Error', message: err?.message ?? String(exception), stack: err?.stack ?? null,
        route: `${req.method} ${req.originalUrl ?? req.url}`, requestId, tenantId: req.user?.tenantId ?? null, userId: req.user?.userId ?? null,
        version: BUILD_VERSION,
      });
    }

    const payload: ApiError = {
      ok: false,
      error: { code, message, ...(details ? { details } : {}), ...(requestId ? { requestId } : {}) },
    };
    res.status(status).json(payload);
  }

  private mapStatus(status: number): ErrorCode {
    switch (status) {
      case 400:
        return 'VALIDATION_FAILED';
      case 401:
        return 'UNAUTHORIZED';
      case 403:
        return 'FORBIDDEN';
      case 404:
        return 'NOT_FOUND';
      case 409:
        return 'CONFLICT';
      case 429:
        return 'RATE_LIMITED';
      default:
        return 'INTERNAL';
    }
  }
}
