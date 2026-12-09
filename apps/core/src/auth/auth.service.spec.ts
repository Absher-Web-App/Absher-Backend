import { createHash } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import {
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { REDIS, RateLimitExceededException } from '@absher/common';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { jwtConfig } from '../config/jwt.config.js';
import { ProvidersService } from '../providers/providers.service.js';
import { UsersService } from '../users/users.service.js';
import { AuthRateLimitService } from './auth-rate-limit.service.js';
import { AuthService } from './auth.service.js';
import { ExpiredRefreshTokenException } from './expired-refresh-token.exception.js';

const token = 'presented-opaque-token';
const oldHash = createHash('sha256').update(token).digest('hex');

function mocks() {
  const store = new Map<string, string>();
  return {
    store,
    users: {
      findByEmail: vi.fn().mockResolvedValue(null),
      findByEmailOrPhone: vi.fn().mockResolvedValue(null),
      findByRefreshTokenHash: vi.fn().mockResolvedValue({
        id: 'user-1',
        email: 'person@example.test',
        role: 'provider',
      }),
      rotateRefreshSession: vi.fn().mockResolvedValue(true),
      clearExpiredRefreshSession: vi.fn().mockResolvedValue(undefined),
      updateRefreshSession: vi.fn().mockResolvedValue(undefined),
      updatePasswordAndRevokeSession: vi.fn().mockResolvedValue(true),
      createAccount: vi.fn(),
    },
    providers: { createInitialProfile: vi.fn().mockResolvedValue(undefined) },
    jwt: {
      sign: vi.fn().mockReturnValue('access-token'),
      decode: vi.fn().mockReturnValue({ iat: 100, exp: 1000 }),
    },
    db: { transaction: vi.fn() },
    redis: {
      set: vi.fn().mockImplementation(async (key: string, value: string) => {
        store.set(key, value);
        return 'OK';
      }),
      get: vi.fn().mockImplementation(async (key: string) => {
        return store.get(key) ?? null;
      }),
      del: vi.fn().mockImplementation(async (key: string) => {
        return store.delete(key) ? 1 : 0;
      }),
      getdel: vi.fn().mockImplementation(async (key: string) => {
        const value = store.get(key) ?? null;
        store.delete(key);
        return value;
      }),
      ttl: vi.fn().mockImplementation(async (key: string) => {
        return store.has(key) ? 600 : -2;
      }),
    },
    notificationsQueue: {
      add: vi.fn().mockResolvedValue({ id: 'job-1' }),
    },
    rateLimit: {
      assertLoginAllowed: vi.fn().mockResolvedValue(undefined),
      recordLoginFailure: vi.fn().mockResolvedValue(undefined),
      clearLoginSuccess: vi.fn().mockResolvedValue(undefined),
      consumeRefreshTokenReplay: vi.fn().mockResolvedValue(undefined),
    },
  };
}

describe('AuthService', () => {
  let moduleRef: TestingModule;
  let deps: ReturnType<typeof mocks>;
  let service: AuthService;

  beforeEach(async () => {
    vi.clearAllMocks();
    deps = mocks();
    moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: deps.users },
        { provide: ProvidersService, useValue: deps.providers },
        { provide: JwtService, useValue: deps.jwt },
        { provide: DataSource, useValue: deps.db },
        { provide: jwtConfig.KEY, useValue: { refreshTtlDays: 7 } },
        { provide: REDIS, useValue: deps.redis },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: deps.notificationsQueue,
        },
        { provide: AuthRateLimitService, useValue: deps.rateLimit },
      ],
    }).compile();
    service = moduleRef.get(AuthService);
  });

  afterEach(async () => moduleRef.close());

  it('awaits expired old-hash cleanup before rejecting with 401', async () => {
    deps.users.rotateRefreshSession.mockResolvedValue(false);
    let finishCleanup!: () => void;
    deps.users.clearExpiredRefreshSession.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishCleanup = () => resolve(true);
        }),
    );
    let settled = false;
    const pending = service.refresh(token).catch((error: unknown) => {
      settled = true;
      return error;
    });
    await vi.waitFor(() =>
      expect(deps.users.clearExpiredRefreshSession).toHaveBeenCalledWith(
        'user-1',
        oldHash,
      ),
    );
    expect(settled).toBe(false);
    finishCleanup();
    const error = await pending;
    expect(error).toBeInstanceOf(ExpiredRefreshTokenException);
    expect((error as UnauthorizedException).getStatus()).toBe(401);
    expect(deps.jwt.sign).not.toHaveBeenCalled();
  });

  it('hashes and rotates a valid token and returns only the new raw cookie token', async () => {
    const before = Date.now();
    const result = await service.refresh(token);
    expect(deps.users.findByRefreshTokenHash).toHaveBeenCalledWith(oldHash);
    const session = deps.users.rotateRefreshSession.mock.calls[0][2];
    expect(session.refreshTokenHash).toBe(
      createHash('sha256').update(result.token).digest('hex'),
    );
    expect(result.token).not.toBe(token);
    expect(session.refreshTokenExpiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 7 * 86_400_000,
    );
    expect(result.body).toEqual({
      accessToken: 'access-token',
      expiresIn: 900,
    });
    expect(deps.users.clearExpiredRefreshSession).not.toHaveBeenCalled();
  });

  it('rejects a lost concurrent rotation without unconditionally revoking the winner', async () => {
    deps.users.rotateRefreshSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const [winner, loser] = await Promise.allSettled([
      service.refresh(token),
      service.refresh(token),
    ]);
    expect(winner.status).toBe('fulfilled');
    expect(loser.status).toBe('rejected');
    if (loser.status === 'rejected') {
      expect(loser.reason).toBeInstanceOf(UnauthorizedException);
      expect(loser.reason).not.toBeInstanceOf(ExpiredRefreshTokenException);
    }
    expect(deps.users.clearExpiredRefreshSession).toHaveBeenCalledWith(
      'user-1',
      oldHash,
    );
    expect(deps.users.updateRefreshSession).not.toHaveBeenCalled();
    expect(deps.jwt.sign).toHaveBeenCalledTimes(1);
  });

  it('rejects an unknown or missing token without attempting rotation or cleanup', async () => {
    deps.users.findByRefreshTokenHash.mockResolvedValue(null);
    await expect(service.refresh(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(service.refresh(undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(deps.users.rotateRefreshSession).not.toHaveBeenCalled();
    expect(deps.users.clearExpiredRefreshSession).not.toHaveBeenCalled();
  });

  it('stages provider signup in Redis, emails OTP, and creates user + profile in one transaction on verify', async () => {
    const manager = {} as EntityManager;
    deps.db.transaction.mockImplementation(async (work) => work(manager));
    deps.users.createAccount.mockResolvedValue({
      id: 'provider-1',
      fullName: 'Test Provider',
      email: 'provider@example.test',
      phone: '+963900000001',
      city: 'Damascus',
      role: 'provider',
      createdAt: new Date(),
      isSuspended: false,
    });

    const otpMeta = await service.registerProvider({
      fullName: 'Test Provider',
      email: 'Provider@Example.TEST',
      phone: '+963900000001',
      city: 'Damascus',
      password: 'Password123!',
      bio: 'Test bio',
    });

    expect(otpMeta).toEqual({
      email: 'provider@example.test',
      expiresInSeconds: 600,
      resendCooldownSeconds: 60,
    });
    expect(deps.users.createAccount).not.toHaveBeenCalled();
    expect(deps.jwt.sign).not.toHaveBeenCalled();
    expect(deps.notificationsQueue.add).toHaveBeenCalledTimes(1);
    const queuedJob = deps.notificationsQueue.add.mock.calls[0][1];
    expect(queuedJob.type).toBe('auth.email_verification');
    expect(queuedJob.recipientEmail).toBe('provider@example.test');
    expect(queuedJob.verificationCode).toMatch(/^\d{6}$/);

    // Stored pending Redis payload must contain bcrypt hash, never plaintext password
    const storedJson = Array.from(deps.store.values())[0]!;
    expect(storedJson).not.toContain('Password123!');
    expect(storedJson).toMatch(/\$2[ab]\$/);

    const verified = await service.verifyRegistration({
      email: 'provider@example.test',
      code: queuedJob.verificationCode,
    });

    expect(verified.body.user).toMatchObject({
      id: 'provider-1',
      role: 'provider',
    });
    expect(deps.users.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'provider' }),
      manager,
    );
    expect(deps.providers.createInitialProfile).toHaveBeenCalledWith(
      'provider-1',
      'Test bio',
      manager,
    );
    expect(deps.users.createAccount).toHaveBeenCalledBefore(
      deps.providers.createInitialProfile,
    );

    // OTP cannot be reused once verified
    await expect(
      service.verifyRegistration({
        email: 'provider@example.test',
        code: queuedJob.verificationCode,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('propagates profile creation failure through the verify signup transaction', async () => {
    deps.db.transaction.mockImplementation(async (work) => work({}));
    deps.users.createAccount.mockResolvedValue({ id: 'provider-1' });
    const error = new Error('Profile insert failed');
    deps.providers.createInitialProfile.mockRejectedValue(error);

    await service.registerProvider({
      fullName: 'Test Provider',
      email: 'provider@example.test',
      phone: '+963900000001',
      city: 'Damascus',
      password: 'Password123!',
    });
    const code = deps.notificationsQueue.add.mock.calls[0][1].verificationCode;

    await expect(
      service.verifyRegistration({ email: 'provider@example.test', code }),
    ).rejects.toBe(error);
    expect(deps.jwt.sign).not.toHaveBeenCalled();
  });

  it('rejects duplicate email or phone during registration before staging OTP', async () => {
    deps.users.findByEmailOrPhone.mockResolvedValueOnce({
      id: 'existing-user',
      email: 'taken@example.test',
    });

    await expect(
      service.registerClient({
        fullName: 'Duplicate Client',
        email: 'taken@example.test',
        phone: '+963900000002',
        city: 'Damascus',
        password: 'Password123!',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(deps.redis.set).not.toHaveBeenCalled();
    expect(deps.notificationsQueue.add).not.toHaveBeenCalled();
  });

  it('cleans up pending signup in Redis and throws 503 if notification enqueue fails', async () => {
    deps.notificationsQueue.add.mockRejectedValueOnce(new Error('Redis down'));

    await expect(
      service.registerClient({
        fullName: 'Test Client',
        email: 'client@example.test',
        phone: '+963900000003',
        city: 'Damascus',
        password: 'Password123!',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(deps.store.size).toBe(0);
  });

  it('locks out a registration OTP after 5 wrong verification attempts', async () => {
    await service.registerClient({
      fullName: 'Test Client',
      email: 'client@example.test',
      phone: '+963900000004',
      city: 'Damascus',
      password: 'Password123!',
    });
    const realCode =
      deps.notificationsQueue.add.mock.calls[0][1].verificationCode;
    const wrongCode = realCode === '000000' ? '999999' : '000000';

    for (let i = 0; i < 5; i++) {
      await expect(
        service.verifyRegistration({
          email: 'client@example.test',
          code: wrongCode,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }

    await expect(
      service.verifyRegistration({
        email: 'client@example.test',
        code: realCode,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('enforces resend cooldown, refreshes OTP after cooldown, and caps total resends', async () => {
    await service.registerClient({
      fullName: 'Test Client',
      email: 'client@example.test',
      phone: '+963900000005',
      city: 'Damascus',
      password: 'Password123!',
    });

    await expect(
      service.resendRegistrationCode({ email: 'client@example.test' }),
    ).rejects.toBeInstanceOf(RateLimitExceededException);

    // Simulate elapsed cooldown by moving lastSentAt back 61 seconds
    const [key] = Array.from(deps.store.keys());
    for (let i = 0; i < 5; i++) {
      const current = JSON.parse(deps.store.get(key!)!) as {
        lastSentAt: number;
      };
      deps.store.set(
        key!,
        JSON.stringify({ ...current, lastSentAt: Date.now() - 61_000 }),
      );
      await service.resendRegistrationCode({ email: 'client@example.test' });
    }
    expect(deps.notificationsQueue.add).toHaveBeenCalledTimes(6);

    // 6th resend exceeds max resends
    const current = JSON.parse(deps.store.get(key!)!) as {
      lastSentAt: number;
    };
    deps.store.set(
      key!,
      JSON.stringify({ ...current, lastSentAt: Date.now() - 61_000 }),
    );
    await expect(
      service.resendRegistrationCode({ email: 'client@example.test' }),
    ).rejects.toBeInstanceOf(RateLimitExceededException);
  });

  it('revokes the refresh session on logout through UsersService', async () => {
    await service.logout('user-1');
    expect(deps.users.updateRefreshSession).toHaveBeenCalledWith('user-1', {
      refreshTokenHash: null,
      refreshTokenExpiresAt: null,
    });
  });

  it('silently ignores unknown or suspended emails in forgotPassword without enqueueing', async () => {
    await service.forgotPassword({ email: 'nobody@example.test' });
    deps.users.findByEmail.mockResolvedValueOnce({
      id: 'user-2',
      email: 'suspended@example.test',
      fullName: 'Suspended User',
      isSuspended: true,
    });
    await service.forgotPassword({ email: 'suspended@example.test' });
    expect(deps.redis.set).not.toHaveBeenCalled();
    expect(deps.notificationsQueue.add).not.toHaveBeenCalled();
  });

  it('completes forgot -> verify -> reset once and revokes refresh sessions', async () => {
    deps.users.findByEmail.mockResolvedValue({
      id: 'user-1',
      email: 'person@example.test',
      fullName: 'Person Name',
      isSuspended: false,
    });

    await service.forgotPassword({ email: 'person@example.test' });
    expect(deps.notificationsQueue.add).toHaveBeenCalledTimes(1);
    const queuedJob = deps.notificationsQueue.add.mock.calls[0][1];
    expect(queuedJob.type).toBe('auth.password_reset');
    expect(queuedJob.resetCode).toMatch(/^\d{6}$/);

    const { resetToken } = await service.verifyResetCode({
      email: 'person@example.test',
      code: queuedJob.resetCode,
    });
    expect(resetToken.length).toBeGreaterThan(20);

    // OTP cannot be reused once verified
    await expect(
      service.verifyResetCode({
        email: 'person@example.test',
        code: queuedJob.resetCode,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await service.resetPassword({
      resetToken,
      password: 'NewStrongPassword123!',
    });
    expect(deps.users.updatePasswordAndRevokeSession).toHaveBeenCalledWith(
      'user-1',
      expect.stringMatching(/^\$2[ab]\$/),
    );

    // Reset token cannot be reused
    await expect(
      service.resetPassword({
        resetToken,
        password: 'AnotherPassword123!',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('locks out an OTP after 5 wrong verification attempts', async () => {
    deps.users.findByEmail.mockResolvedValue({
      id: 'user-1',
      email: 'person@example.test',
      fullName: 'Person Name',
      isSuspended: false,
    });
    await service.forgotPassword({ email: 'person@example.test' });
    const realCode = deps.notificationsQueue.add.mock.calls[0][1].resetCode;
    const wrongCode = realCode === '000000' ? '999999' : '000000';

    for (let i = 0; i < 5; i++) {
      await expect(
        service.verifyResetCode({
          email: 'person@example.test',
          code: wrongCode,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }

    // Even the real code is rejected after 5 failed tries cleared the OTP
    await expect(
      service.verifyResetCode({
        email: 'person@example.test',
        code: realCode,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('checks login abuse limits before lookup, records failures, and clears on valid login', async () => {
    const { hash } = await import('bcrypt');
    const passwordHash = await hash('CorrectPass123!', 4);
    const createdAt = new Date();
    deps.users.findByEmail.mockResolvedValue({
      id: 'user-1',
      fullName: 'Person Name',
      email: 'person@example.test',
      phone: '+963900000001',
      city: 'Damascus',
      role: 'client',
      avatarUrl: null,
      isSuspended: false,
      createdAt,
      passwordHash,
    });

    await expect(
      service.login(
        { email: 'person@example.test', password: 'WrongPassword!' },
        '203.0.113.10',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(deps.rateLimit.assertLoginAllowed).toHaveBeenCalledWith(
      '203.0.113.10',
      'person@example.test',
    );
    expect(deps.rateLimit.recordLoginFailure).toHaveBeenCalledWith(
      '203.0.113.10',
      'person@example.test',
    );
    expect(deps.rateLimit.clearLoginSuccess).not.toHaveBeenCalled();

    const valid = await service.login(
      { email: 'person@example.test', password: 'CorrectPass123!' },
      '203.0.113.10',
    );
    expect(valid.body.user.email).toBe('person@example.test');
    expect(deps.rateLimit.clearLoginSuccess).toHaveBeenCalledWith(
      '203.0.113.10',
      'person@example.test',
    );
  });

  it('skips refresh replay limiter when no cookie token is presented', async () => {
    await expect(service.refresh(undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(deps.rateLimit.consumeRefreshTokenReplay).not.toHaveBeenCalled();
  });

  describe('DEMO_OTP_CODE mode', () => {
    async function createDemoService(configOverride: {
      isProduction: boolean;
      demoOtpCode?: string;
    }) {
      const demoDeps = mocks();
      const demoModule = await Test.createTestingModule({
        providers: [
          AuthService,
          { provide: UsersService, useValue: demoDeps.users },
          { provide: ProvidersService, useValue: demoDeps.providers },
          { provide: JwtService, useValue: demoDeps.jwt },
          { provide: DataSource, useValue: demoDeps.db },
          {
            provide: jwtConfig.KEY,
            useValue: { refreshTtlDays: 7, ...configOverride },
          },
          { provide: REDIS, useValue: demoDeps.redis },
          {
            provide: getQueueToken(NOTIFICATIONS_QUEUE),
            useValue: demoDeps.notificationsQueue,
          },
          { provide: AuthRateLimitService, useValue: demoDeps.rateLimit },
        ],
      }).compile();
      return {
        demoDeps,
        demoModule,
        demoService: demoModule.get(AuthService),
      };
    }

    it('uses the fixed demo OTP for registration, still rejects wrong codes, and skips email enqueue', async () => {
      const { demoDeps, demoModule, demoService } = await createDemoService({
        isProduction: false,
        demoOtpCode: '123456',
      });
      try {
        const createdUser = {
          id: 'user-demo-1',
          fullName: 'Demo User',
          email: 'demo@example.test',
          phone: '+963900009999',
          city: 'Damascus',
          role: 'client' as const,
          avatarUrl: null,
          isSuspended: false,
          createdAt: new Date(),
        };
        demoDeps.users.createAccount.mockResolvedValue(createdUser);
        demoDeps.db.transaction.mockImplementation(
          async (cb: (manager: EntityManager) => Promise<unknown>) =>
            cb({} as EntityManager),
        );

        await demoService.registerClient({
          fullName: 'Demo User',
          email: 'demo@example.test',
          phone: '+963900009999',
          city: 'Damascus',
          password: 'Password123!',
        });

        expect(demoDeps.notificationsQueue.add).not.toHaveBeenCalled();

        await expect(
          demoService.verifyRegistration({
            email: 'demo@example.test',
            code: '999999',
          }),
        ).rejects.toBeInstanceOf(UnauthorizedException);

        const verified = await demoService.verifyRegistration({
          email: 'demo@example.test',
          code: '123456',
        });
        expect(verified.body.user.email).toBe('demo@example.test');
      } finally {
        await demoModule.close();
      }
    });

    it('uses the fixed demo OTP for password reset and skips email enqueue', async () => {
      const { demoDeps, demoModule, demoService } = await createDemoService({
        isProduction: false,
        demoOtpCode: '654321',
      });
      try {
        demoDeps.users.findByEmail.mockResolvedValue({
          id: 'user-1',
          email: 'person@example.test',
          fullName: 'Person Name',
          isSuspended: false,
        });

        await demoService.forgotPassword({ email: 'person@example.test' });
        expect(demoDeps.notificationsQueue.add).not.toHaveBeenCalled();

        await expect(
          demoService.verifyResetCode({
            email: 'person@example.test',
            code: '000000',
          }),
        ).rejects.toBeInstanceOf(UnauthorizedException);

        const res = await demoService.verifyResetCode({
          email: 'person@example.test',
          code: '654321',
        });
        expect(res.resetToken).toBeTruthy();
      } finally {
        await demoModule.close();
      }
    });

    it('ignores demoOtpCode when isProduction is true', async () => {
      const { demoDeps, demoModule, demoService } = await createDemoService({
        isProduction: true,
        demoOtpCode: '123456',
      });
      try {
        demoDeps.users.findByEmail.mockResolvedValue({
          id: 'user-1',
          email: 'person@example.test',
          fullName: 'Person Name',
          isSuspended: false,
        });

        await demoService.forgotPassword({ email: 'person@example.test' });
        expect(demoDeps.notificationsQueue.add).toHaveBeenCalledTimes(1);
      } finally {
        await demoModule.close();
      }
    });
  });
});
