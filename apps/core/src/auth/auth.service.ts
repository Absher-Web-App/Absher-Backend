import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS } from '@absher/common';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';
import { jwtConfig } from '../config/jwt.config.js';
import { ProvidersService } from '../providers/providers.service.js';
import { UsersService } from '../users/users.service.js';
import { AuthRateLimitService } from './auth-rate-limit.service.js';
import { ExpiredRefreshTokenException } from './expired-refresh-token.exception.js';
import {
  type AccessTokenResponse,
  type AuthResponse,
  type ForgotPasswordRequest,
  type LoginRequest,
  type RegisterClientRequest,
  type RegisterProviderRequest,
  type ResetPasswordRequest,
  UserResponse,
  type VerifyResetCodeRequest,
  type VerifyResetCodeResponse,
} from './auth.dto.js';

// Match the bcrypt work for unknown accounts.
const DUMMY_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const DAY_MS = 86_400_000;
const PASSWORD_RESET_TTL_SECONDS = 600;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;

interface StoredResetOtp {
  hash: string;
  userId: string;
  attempts: number;
}

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function resetOtpKey(email: string): string {
  return `auth:pwd_reset:otp:${digest(email)}`;
}

function resetTokenKey(token: string): string {
  return `auth:pwd_reset:token:${digest(token)}`;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly db: DataSource,
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    private readonly providers: ProvidersService,
    @Inject(jwtConfig.KEY)
    private readonly config: ConfigType<typeof jwtConfig>,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
    private readonly rateLimit: AuthRateLimitService,
  ) {}

  get refreshMaxAge(): number {
    return this.config.refreshTtlDays * DAY_MS;
  }

  registerClient(dto: RegisterClientRequest) {
    return this.register(dto, 'client');
  }

  registerProvider(dto: RegisterProviderRequest) {
    return this.register(dto, 'provider');
  }

  private async register(
    dto: RegisterProviderRequest,
    role: 'client' | 'provider',
  ) {
    const passwordHash = await hash(dto.password, 10);
    const session = this.createSession();
    return this.db.transaction(async (manager) => {
      const user = await this.users.createAccount(
        {
          fullName: dto.fullName,
          email: dto.email,
          phone: dto.phone,
          city: dto.city,
          role,
          passwordHash,
          ...session.fields,
        },
        manager,
      );
      if (role === 'provider') {
        await this.providers.createInitialProfile(
          user.id,
          dto.bio ?? null,
          manager,
        );
      }
      return this.authResponse(user, session.token);
    });
  }

  async login(dto: LoginRequest, clientIp?: string) {
    await this.rateLimit.assertLoginAllowed(clientIp, dto.email);

    const user = await this.users.findByEmail(dto.email);
    const matches = await compare(
      dto.password,
      user?.passwordHash ?? DUMMY_HASH,
    );
    if (!user || !matches || Buffer.byteLength(dto.password, 'utf8') > 72) {
      await this.rateLimit.recordLoginFailure(clientIp, dto.email);
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.rateLimit.clearLoginSuccess(clientIp, dto.email);
    const session = this.createSession();
    await this.users.updateRefreshSession(user.id, session.fields);
    return this.authResponse(user, session.token);
  }

  async refresh(
    token: string | undefined,
  ): Promise<{ body: AccessTokenResponse; token: string }> {
    const invalid = () =>
      new UnauthorizedException('Invalid or expired refresh token');
    if (!token) throw invalid();
    const refreshTokenHash = digest(token);
    await this.rateLimit.consumeRefreshTokenReplay(refreshTokenHash);
    const user = await this.users.findByRefreshTokenHash(refreshTokenHash);
    if (!user) throw invalid();

    const session = this.createSession();
    const rotated = await this.users.rotateRefreshSession(
      user.id,
      refreshTokenHash,
      session.fields,
    );
    if (!rotated) {
      const expired = await this.users.clearExpiredRefreshSession(
        user.id,
        refreshTokenHash,
      );
      if (expired) throw new ExpiredRefreshTokenException();
      throw invalid();
    }
    return { body: this.accessToken(user), token: session.token };
  }

  async logout(userId: string): Promise<void> {
    await this.users.updateRefreshSession(userId, {
      refreshTokenHash: null,
      refreshTokenExpiresAt: null,
    });
  }

  /**
   * Generates a 6-digit single-use OTP in Redis and emails it via BullMQ.
   * Always returns without error for unknown/suspended emails to prevent enumeration.
   */
  async forgotPassword(dto: ForgotPasswordRequest): Promise<void> {
    const user = await this.users.findByEmail(dto.email);
    if (!user || user.isSuspended) return;

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const payload: StoredResetOtp = {
      hash: digest(code),
      userId: user.id,
      attempts: 0,
    };
    await this.redis.set(
      resetOtpKey(user.email),
      JSON.stringify(payload),
      'EX',
      PASSWORD_RESET_TTL_SECONDS,
    );

    const eventId = randomUUID();
    const job: NotificationJob = {
      eventId,
      type: 'auth.password_reset',
      recipientUserId: user.id,
      recipientEmail: user.email,
      recipientName: user.fullName,
      resetCode: code,
      expiresInMinutes: PASSWORD_RESET_TTL_SECONDS / 60,
    };
    try {
      await this.notificationsQueue.add(job.type, job, {
        jobId: `notify-${eventId}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnFail: false,
      });
    } catch (error) {
      this.logger.error(
        `Failed to enqueue ${job.type} notification (eventId=${eventId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Verifies a 6-digit OTP and exchanges it for a short-lived single-use reset token. */
  async verifyResetCode(
    dto: VerifyResetCodeRequest,
  ): Promise<VerifyResetCodeResponse> {
    const invalid = () =>
      new UnauthorizedException('Invalid or expired verification code');
    const key = resetOtpKey(dto.email);
    const raw = await this.redis.get(key);
    if (!raw) throw invalid();

    let stored: StoredResetOtp;
    try {
      stored = JSON.parse(raw) as StoredResetOtp;
    } catch {
      await this.redis.del(key);
      throw invalid();
    }

    const expected = Buffer.from(stored.hash, 'hex');
    const actual = Buffer.from(digest(dto.code), 'hex');
    const matches =
      expected.length === actual.length && timingSafeEqual(expected, actual);

    if (!matches) {
      const nextAttempts = stored.attempts + 1;
      if (nextAttempts >= PASSWORD_RESET_MAX_ATTEMPTS) {
        await this.redis.del(key);
      } else {
        await this.redis.set(
          key,
          JSON.stringify({ ...stored, attempts: nextAttempts }),
          'KEEPTTL',
        );
      }
      throw invalid();
    }

    const consumed = await this.redis.del(key);
    if (!consumed) throw invalid();

    const resetToken = randomBytes(32).toString('base64url');
    await this.redis.set(
      resetTokenKey(resetToken),
      stored.userId,
      'EX',
      PASSWORD_RESET_TTL_SECONDS,
    );
    return { resetToken };
  }

  /** Atomically consumes a reset token, updates the password, and revokes all refresh sessions. */
  async resetPassword(dto: ResetPasswordRequest): Promise<void> {
    const userId = await this.redis.getdel(resetTokenKey(dto.resetToken));
    if (!userId) {
      throw new UnauthorizedException('Invalid or expired reset token');
    }

    const passwordHash = await hash(dto.password, 10);
    const updated = await this.users.updatePasswordAndRevokeSession(
      userId,
      passwordHash,
    );
    if (!updated) {
      throw new UnauthorizedException('Invalid or expired reset token');
    }
  }

  private createSession() {
    const token = randomBytes(32).toString('base64url');
    return {
      token,
      fields: {
        refreshTokenHash: digest(token),
        refreshTokenExpiresAt: new Date(Date.now() + this.refreshMaxAge),
      },
    };
  }

  private accessToken(
    user: Awaited<ReturnType<UsersService['getMe']>>,
  ): AccessTokenResponse {
    const accessToken = this.jwt.sign({
      sub: user.id,
      email: user.email,
      role: user.role,
    });
    const { exp, iat } = this.jwt.decode<{ exp: number; iat: number }>(
      accessToken,
    );
    return { accessToken, expiresIn: exp - iat };
  }

  private authResponse(
    user: Awaited<ReturnType<UsersService['getMe']>>,
    token: string,
  ): { body: AuthResponse; token: string } {
    return {
      body: {
        user: UserResponse.from(user),
        ...this.accessToken(user),
      },
      token,
    };
  }
}
