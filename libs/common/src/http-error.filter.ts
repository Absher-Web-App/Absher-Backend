import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { RateLimitExceededException } from './exceptions/rate-limit-exceeded.exception.js';

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (
      exception instanceof QueryFailedError &&
      (exception.driverError as { code?: string } | undefined)?.code === '23505'
    ) {
      res.status(HttpStatus.CONFLICT).json({
        error: {
          code: 'ALREADY_EXISTS',
          message: 'Resource already exists',
          details: [],
        },
      });
      return;
    }

    if (!(exception instanceof HttpException)) {
      this.logger.error(exception);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unexpected error',
          details: [],
        },
      });
      return;
    }

    const status = exception.getStatus();
    const raw = exception.getResponse();
    const body =
      typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : {};

    const retryAfterSeconds =
      exception instanceof RateLimitExceededException
        ? exception.retryAfterSeconds
        : typeof body.retryAfterSeconds === 'number' &&
            Number.isFinite(body.retryAfterSeconds) &&
            body.retryAfterSeconds > 0
          ? Math.ceil(body.retryAfterSeconds)
          : undefined;

    if (
      retryAfterSeconds !== undefined &&
      typeof res.setHeader === 'function'
    ) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
    }

    res.status(status).json({
      error: {
        code: (body.code as string) ?? HttpStatus[status] ?? 'ERROR',
        message:
          typeof body.message === 'string'
            ? body.message
            : Array.isArray(body.message)
              ? body.message.join(', ')
              : exception.message,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        details: Array.isArray(body.details) ? body.details : [],
      },
    });
  }
}
