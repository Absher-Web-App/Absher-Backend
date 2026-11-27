import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { InternalApiKeyGuard } from './internal-api-key.guard.js';

function createContext(apiKey?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        header: (name: string) =>
          name.toLowerCase() === 'x-internal-api-key' ? apiKey : undefined,
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('InternalApiKeyGuard', () => {
  it('allows requests with an exact matching internal API key', () => {
    const config = {
      get: vi.fn().mockReturnValue('super-secret-internal-key-1234'),
    } as unknown as ConfigService;
    const guard = new InternalApiKeyGuard(config);

    expect(
      guard.canActivate(createContext('super-secret-internal-key-1234')),
    ).toBe(true);
  });

  it('rejects requests when INTERNAL_API_KEY is unset (fail-closed)', () => {
    const config = {
      get: vi.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;
    const guard = new InternalApiKeyGuard(config);

    expect(() => guard.canActivate(createContext(''))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects requests with missing or mismatched header', () => {
    const config = {
      get: vi.fn().mockReturnValue('super-secret-internal-key-1234'),
    } as unknown as ConfigService;
    const guard = new InternalApiKeyGuard(config);

    expect(() => guard.canActivate(createContext(undefined))).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(createContext('wrong-key'))).toThrow(
      UnauthorizedException,
    );
  });
});
