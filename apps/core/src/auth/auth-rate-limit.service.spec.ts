import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Redis } from 'ioredis';
import { REDIS, RateLimitExceededException } from '@absher/common';
import {
  authThrottleConfig,
  DEFAULT_AUTH_THROTTLE,
} from '../config/auth-throttle.config.js';
import { AuthRateLimitService } from './auth-rate-limit.service.js';

function createInMemoryRedisMock() {
  const counters = new Map<string, { value: number; expiresAt: number }>();

  const read = (key: string) => {
    const entry = counters.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      counters.delete(key);
      return null;
    }
    return entry;
  };

  return {
    counters,
    eval: vi.fn(
      async (
        script: string,
        numKeys: number,
        ...args: Array<string | number>
      ) => {
        const keys = args.slice(0, numKeys) as string[];
        const argv = args.slice(numKeys).map(Number);

        if (script.includes('maxBlockMs')) {
          let maxBlockMs = 0;
          for (let i = 0; i < keys.length; i++) {
            const entry = read(keys[i]!);
            const limit = argv[i]!;
            if (entry && entry.value >= limit) {
              const pttl = Math.max(1, entry.expiresAt - Date.now());
              if (pttl > maxBlockMs) maxBlockMs = pttl;
            }
          }
          return maxBlockMs;
        }

        if (script.includes('windowMs')) {
          const windowMs = argv[0]!;
          for (const key of keys) {
            const existing = read(key);
            if (!existing) {
              counters.set(key, { value: 1, expiresAt: Date.now() + windowMs });
            } else {
              existing.value += 1;
            }
          }
          return 1;
        }

        // consumeRefreshTokenReplay
        const ttlMs = argv[0]!;
        const limit = argv[1]!;
        const key = keys[0]!;
        const existing = read(key);
        let entry: { value: number; expiresAt: number };
        if (!existing) {
          entry = { value: 1, expiresAt: Date.now() + ttlMs };
          counters.set(key, entry);
        } else {
          existing.value += 1;
          entry = existing;
        }
        return entry.value > limit
          ? Math.max(1, entry.expiresAt - Date.now())
          : 0;
      },
    ),
    del: vi.fn(async (...keys: string[]) => {
      let deleted = 0;
      for (const key of keys) {
        if (counters.delete(key)) deleted += 1;
      }
      return deleted;
    }),
  };
}

describe('AuthRateLimitService', () => {
  let redis: ReturnType<typeof createInMemoryRedisMock>;
  let service: AuthRateLimitService;

  beforeEach(async () => {
    redis = createInMemoryRedisMock();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthRateLimitService,
        { provide: REDIS, useValue: redis as unknown as Redis },
        {
          provide: authThrottleConfig.KEY,
          useValue: {
            ...DEFAULT_AUTH_THROTTLE,
            loginFailureIpEmailLimit: 3,
            loginFailureIpLimit: 6,
            loginFailureEmailLimit: 5,
            loginFailureWindowMs: 60_000,
            refreshTokenReplayLimit: 3,
            refreshTokenReplayTtlMs: 60_000,
          },
        },
      ],
    }).compile();

    service = moduleRef.get(AuthRateLimitService);
  });

  it('blocks a targeted (ip, email) pair after repeated failures without blocking other users on the same IP', async () => {
    for (let i = 0; i < 3; i++) {
      await service.assertLoginAllowed('203.0.113.10', 'victim@absher.sy');
      await service.recordLoginFailure('203.0.113.10', 'victim@absher.sy');
    }

    // 4th attempt for victim from same IP (even with IPv4-mapped IPv6 and uppercase email) -> 429
    await expect(
      service.assertLoginAllowed('::ffff:203.0.113.10', ' VICTIM@ABSHER.SY '),
    ).rejects.toBeInstanceOf(RateLimitExceededException);

    // Another user on the same shared IP is unaffected
    await expect(
      service.assertLoginAllowed('203.0.113.10', 'admin@absher.sy'),
    ).resolves.toBeUndefined();

    // Same user from a different IP is unaffected (prevents trivial DoS lockout)
    await expect(
      service.assertLoginAllowed('198.51.100.20', 'victim@absher.sy'),
    ).resolves.toBeUndefined();
  });

  it('blocks password spraying across many accounts from one IP and does not reset IP spray count on a valid login', async () => {
    for (let i = 0; i < 6; i++) {
      await service.recordLoginFailure('203.0.113.10', `user${i}@absher.sy`);
    }

    // Attacker tries logging into a throwaway valid account to clear counters
    await service.clearLoginSuccess('203.0.113.10', 'throwaway@absher.sy');

    // IP spray bucket remains blocked
    await expect(
      service.assertLoginAllowed('203.0.113.10', 'fresh@absher.sy'),
    ).rejects.toBeInstanceOf(RateLimitExceededException);
  });

  it('blocks distributed brute-force against a single email across different IPs', async () => {
    for (let i = 0; i < 5; i++) {
      await service.recordLoginFailure(
        `203.0.113.${10 + i}`,
        'admin@absher.sy',
      );
    }

    await expect(
      service.assertLoginAllowed('198.51.100.99', 'admin@absher.sy'),
    ).rejects.toBeInstanceOf(RateLimitExceededException);
  });

  it('clears (ip, email) and email failure counters after a valid login', async () => {
    await service.recordLoginFailure('203.0.113.10', 'client@absher.sy');
    await service.recordLoginFailure('203.0.113.10', 'client@absher.sy');
    await service.clearLoginSuccess('203.0.113.10', 'client@absher.sy');

    // Can tolerate 3 new failures before blocking again
    for (let i = 0; i < 3; i++) {
      await expect(
        service.assertLoginAllowed('203.0.113.10', 'client@absher.sy'),
      ).resolves.toBeUndefined();
      await service.recordLoginFailure('203.0.113.10', 'client@absher.sy');
    }
    await expect(
      service.assertLoginAllowed('203.0.113.10', 'client@absher.sy'),
    ).rejects.toBeInstanceOf(RateLimitExceededException);
  });

  it('fails closed with 503 on Redis outage during login checks/recordings, and fails open on cleanup and refresh replay', async () => {
    redis.eval.mockRejectedValue(new Error('ECONNREFUSED'));
    redis.del.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(
      service.assertLoginAllowed('203.0.113.10', 'admin@absher.sy'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    await expect(
      service.recordLoginFailure('203.0.113.10', 'admin@absher.sy'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    await expect(
      service.clearLoginSuccess('203.0.113.10', 'admin@absher.sy'),
    ).resolves.toBeUndefined();

    await expect(
      service.consumeRefreshTokenReplay('stale-hash-1'),
    ).resolves.toBeUndefined();
  });

  it('caps repeated replays of the exact same refresh token hash without affecting other tokens', async () => {
    for (let i = 0; i < 3; i++) {
      await expect(
        service.consumeRefreshTokenReplay('stale-hash-1'),
      ).resolves.toBeUndefined();
    }

    await expect(
      service.consumeRefreshTokenReplay('stale-hash-1'),
    ).rejects.toBeInstanceOf(RateLimitExceededException);

    await expect(
      service.consumeRefreshTokenReplay('other-user-hash'),
    ).resolves.toBeUndefined();
  });
});
