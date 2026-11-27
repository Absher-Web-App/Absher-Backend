import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpStatus,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { HttpErrorFilter } from './http-error.filter.js';

function createMockHost() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
    }),
  } as unknown as ArgumentsHost;

  return { host, status, json };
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
