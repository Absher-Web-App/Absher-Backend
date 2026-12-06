import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpStatus,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { RateLimitExceededException } from './exceptions/rate-limit-exceeded.exception.js';
import { HttpErrorFilter } from './http-error.filter.js';

function createMockHost() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const setHeader = vi.fn();
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status, setHeader }),
    }),
  } as unknown as ArgumentsHost;

  return { host, status, json, setHeader };
}

describe('HttpErrorFilter', () => {
  let filter: HttpErrorFilter;

  beforeEach(() => {
    filter = new HttpErrorFilter();
  });

  it('maps PostgreSQL unique violation (23505) to 409 ALREADY_EXISTS', () => {
    const { host, status, json } = createMockHost();
    const pgError = new QueryFailedError('INSERT ...', [], {
      code: '23505',
    } as unknown as Error);

    filter.catch(pgError, host);

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'ALREADY_EXISTS',
        message: 'Resource already exists',
        details: [],
      },
    });
  });

  it('preserves structured validation error details on 400', () => {
    const { host, status, json } = createMockHost();
    const err = new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: 'Request payload is invalid',
      details: [{ field: 'email', message: 'email must be an email' }],
    });

    filter.catch(err, host);

    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Request payload is invalid',
        details: [{ field: 'email', message: 'email must be an email' }],
      },
    });
  });

  it('maps standard HttpException into the unified error envelope', () => {
    const { host, status, json } = createMockHost();

    filter.catch(new ConflictException('Cannot cancel post'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'CONFLICT',
        message: 'Cannot cancel post',
        details: [],
      },
    });
  });

  it('sets Retry-After header and includes retryAfterSeconds on RateLimitExceededException', () => {
    const { host, status, json, setHeader } = createMockHost();

    filter.catch(new RateLimitExceededException(37), host);

    expect(setHeader).toHaveBeenCalledWith('Retry-After', '37');
    expect(status).toHaveBeenCalledWith(HttpStatus.TOO_MANY_REQUESTS);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests. Please try again in 37 seconds.',
        retryAfterSeconds: 37,
        details: [],
      },
    });
  });

  it('clamps non-positive retryAfterSeconds to 1 second', () => {
    const { host, status, json, setHeader } = createMockHost();

    filter.catch(new RateLimitExceededException(0), host);

    expect(setHeader).toHaveBeenCalledWith('Retry-After', '1');
    expect(status).toHaveBeenCalledWith(HttpStatus.TOO_MANY_REQUESTS);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests. Please try again in 1 second.',
        retryAfterSeconds: 1,
        details: [],
      },
    });
  });

  it('hides internal details on unexpected non-HTTP errors', () => {
    const { host, status, json } = createMockHost();

    filter.catch(new Error('sensitive db password leak'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unexpected error',
        details: [],
      },
    });
  });
});
