import {
  type ExecutionContext,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, type ThrottlerStorage } from '@nestjs/throttler';
import { AppThrottlerGuard } from './app-throttler.guard.js';
import { RateLimitExceededException } from './exceptions/rate-limit-exceeded.exception.js';
import { THROTTLE_FAIL_CLOSED_KEY } from './guards/throttle-fail-closed.decorator.js';

function createContext(): ExecutionContext {
  const req = { ip: '127.0.0.1', headers: {} };
  const res = { header: vi.fn(), setHeader: vi.fn() };
  return {
    getHandler: () => function handler() {},
    getClass: () => class TestController {},
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
}

describe('AppThrottlerGuard', () => {
  it('fails open when Redis storage throws on a normal/public route', async () => {
    const storage: ThrottlerStorage = {
      increment: vi.fn().mockRejectedValue(new Error('Redis offline')),
    };
    const reflector = new Reflector();
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

    const guard = new AppThrottlerGuard(
      { throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }] },
      storage,
      reflector,
    );
    await guard.onModuleInit();

    await expect(guard.canActivate(createContext())).resolves.toBe(true);
  });

  it('fails closed with 503 when Redis storage throws on a @ThrottleFailClosed() route', async () => {
    const storage: ThrottlerStorage = {
      increment: vi.fn().mockRejectedValue(new Error('Redis offline')),
    };
    const reflector = new Reflector();
    vi.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) =>
      key === THROTTLE_FAIL_CLOSED_KEY ? true : undefined,
    );

    const guard = new AppThrottlerGuard(
      { throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }] },
      storage,
      reflector,
    );
    await guard.onModuleInit();

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('always propagates ThrottlerException (429) even on fail-open routes', async () => {
    const storage: ThrottlerStorage = {
      increment: vi.fn().mockResolvedValue({
        totalHits: 11,
        timeToExpire: 30,
        isBlocked: true,
        timeToBlockExpire: 30,
      }),
    };
    const reflector = new Reflector();
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

    const guard = new AppThrottlerGuard(
      { throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }] },
      storage,
      reflector,
    );
    await guard.onModuleInit();

    const ctx = createContext();
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      RateLimitExceededException,
    );
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      ThrottlerException,
    );
    const res = ctx.switchToHttp().getResponse() as {
      header: ReturnType<typeof vi.fn>;
    };
    expect(res.header).toHaveBeenCalledWith('Retry-After', '30');
  });

  it('sets canonical Retry-After header even for non-default named throttlers', async () => {
    const storage: ThrottlerStorage = {
      increment: vi.fn().mockResolvedValue({
        totalHits: 6,
        timeToExpire: 12,
        isBlocked: true,
        timeToBlockExpire: 12,
      }),
    };
    const reflector = new Reflector();
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

    const guard = new AppThrottlerGuard(
      { throttlers: [{ name: 'strict', ttl: 60_000, limit: 5 }] },
      storage,
      reflector,
    );
    await guard.onModuleInit();

    const ctx = createContext();
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      retryAfterSeconds: 12,
    });
    const res = ctx.switchToHttp().getResponse() as {
      header: ReturnType<typeof vi.fn>;
    };
    expect(res.header).toHaveBeenCalledWith('Retry-After', '12');
  });
});
