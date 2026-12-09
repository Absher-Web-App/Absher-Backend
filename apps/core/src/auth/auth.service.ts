import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS, RateLimitExceededException } from '@absher/common';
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
  type RegistrationOtpResponse,
  type ResendRegistrationCodeRequest,
  type ResetPasswordRequest,
  UserResponse,
  type VerifyRegistrationRequest,
  type VerifyResetCodeRequest,
  type VerifyResetCodeResponse,
} from './auth.dto.js';

// Match the bcrypt work for unknown accounts.
const DUMMY_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const DAY_MS = 86_400_000;
const PASSWORD_RESET_TTL_SECONDS = 600;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;
const REGISTRATION_OTP_TTL_SECONDS = 600;
const REGISTRATION_OTP_MAX_ATTEMPTS = 5;
const REGISTRATION_RESEND_COOLDOWN_SECONDS = 60;
const REGISTRATION_MAX_RESENDS = 5;

interface StoredResetOtp {
  hash: string;
  userId: string;
  attempts: number;
}

interface PendingRegistration {
  hash: string;
  attempts: number;
  resendCount: number;
  lastSentAt: number;
  registration: {
    fullName: string;
    email: string;
    phone: string;
    city: string;
    role: 'client' | 'provider';
    passwordHash: string;
    bio: string | null;
  };
}

function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase();
}

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function registrationOtpKey(email: string): string {
  return `auth:reg:otp:${digest(normalizeEmailAddress(email))}`;
}

function resetOtpKey(email: string): string {
  return `auth:pwd_reset:otp:${digest(normalizeEmailAddress(email))}`;
}

function resetTokenKey(token: string): string {
  return `auth:pwd_reset:token:${digest(token)}`;
}

function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function hashesMatch(expectedHex: string, rawCode: string): boolean {
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(digest(rawCode), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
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

  private get demoOtpCode(): string | undefined {
    if (this.config.isProduction) return undefined;
    return this.config.demoOtpCode;
  }

  private nextOtpCode(): string {
    return this.demoOtpCode ?? generateOtpCode();
  }

  registerClient(dto: RegisterClientRequest): Promise<RegistrationOtpResponse> {
    return this.startRegistration(dto, 'client');
  }

  registerProvider(
    dto: RegisterProviderRequest,
  ): Promise<RegistrationOtpResponse> {
    return this.startRegistration(dto, 'provider');
  }

  /**
   * Validates uniqueness, stages pending signup data (with bcrypt-hashed password)
   * in Redis, and emails a 6-digit single-use verification OTP via BullMQ.
   */
  private async startRegistration(
    dto: RegisterProviderRequest,
    role: 'client' | 'provider',
  ): Promise<RegistrationOtpResponse> {
    const email = normalizeEmailAddress(dto.email);
    const existingAccount = await this.users.findByEmailOrPhone(
      email,
      dto.phone,
    );
    if (existingAccount) {
      throw new ConflictException({
        code: 'ALREADY_EXISTS',
        message: 'An account with this email or phone already exists',
      });
    }
    if (Buffer.byteLength(dto.password, 'utf8') > 72) {
      throw new BadRequestException('password must not exceed 72 UTF-8 bytes');
    }

    const key = registrationOtpKey(email);
    const previousRaw = await this.redis.get(key);
    let previousPending: PendingRegistration | null = null;
    if (previousRaw) {
      try {
        previousPending = JSON.parse(previousRaw) as PendingRegistration;
      } catch {
        previousPending = null;
      }
    }
    if (
      previousPending &&
      previousPending.resendCount >= REGISTRATION_MAX_RESENDS
    ) {
      throw new RateLimitExceededException(
        await this.remainingTtlSeconds(key, REGISTRATION_OTP_TTL_SECONDS),
      );
    }

    const passwordHash = await hash(dto.password, 10);
    const code = this.nextOtpCode();
    const pending: PendingRegistration = {
      hash: digest(code),
      attempts: 0,
      resendCount: previousPending ? previousPending.resendCount + 1 : 0,
      lastSentAt: Date.now(),
      registration: {
        fullName: dto.fullName,
        email,
        phone: dto.phone,
        city: dto.city,
        role,
        passwordHash,
        bio: role === 'provider' ? (dto.bio ?? null) : null,
      },
    };
    await this.redis.set(
      key,
      JSON.stringify(pending),
      'EX',
      REGISTRATION_OTP_TTL_SECONDS,
    );

    if (!this.demoOtpCode) {
      try {
        await this.enqueueRegistrationOtp(email, dto.fullName, code);
      } catch (error) {
        if (previousRaw && previousPending) {
          await this.redis
            .set(key, previousRaw, 'EX', REGISTRATION_OTP_TTL_SECONDS)
            .catch(() => undefined);
        } else {
          await this.redis.del(key).catch(() => undefined);
        }
        this.logger.error(
          `Failed to enqueue registration verification email for ${email}`,
          error instanceof Error ? error.stack : String(error),
        );
        throw new ServiceUnavailableException({
          code: 'SERVICE_UNAVAILABLE',
          message: 'Verification email service temporarily unavailable',
        });
      }
    }

    return {
      email,
      expiresInSeconds: REGISTRATION_OTP_TTL_SECONDS,
      resendCooldownSeconds: REGISTRATION_RESEND_COOLDOWN_SECONDS,
    };
  }

  /** Verifies the registration OTP and atomically creates the user account and session. */
  async verifyRegistration(
    dto: VerifyRegistrationRequest,
  ): Promise<{ body: AuthResponse; token: string }> {
    const email = normalizeEmailAddress(dto.email);
    const pending = await this.consumeOtpRecord<PendingRegistration>(
      registrationOtpKey(email),
      dto.code,
      REGISTRATION_OTP_MAX_ATTEMPTS,
    );

    const session = this.createSession();
    return this.db.transaction(async (manager) => {
      const user = await this.users.createAccount(
        {
          fullName: pending.registration.fullName,
          email: pending.registration.email,
          phone: pending.registration.phone,
          city: pending.registration.city,
          role: pending.registration.role,
          passwordHash: pending.registration.passwordHash,
          ...session.fields,
        },
        manager,
      );
      if (pending.registration.role === 'provider') {
        await this.providers.createInitialProfile(
          user.id,
          pending.registration.bio,
          manager,
        );
      }
      return this.authResponse(user, session.token);
    });
  }

  /** Re-sends a fresh 6-digit OTP for an active pending registration after cooldown. */
  async resendRegistrationCode(
    dto: ResendRegistrationCodeRequest,
  ): Promise<RegistrationOtpResponse> {
    const email = normalizeEmailAddress(dto.email);
    const key = registrationOtpKey(email);
    const raw = await this.redis.get(key);
    if (!raw) {
      throw new UnauthorizedException(
        'Registration verification has expired or does not exist',
      );
    }

    let stored: PendingRegistration;
    try {
      stored = JSON.parse(raw) as PendingRegistration;
    } catch {
      await this.redis.del(key);
      throw new UnauthorizedException(
        'Registration verification has expired or does not exist',
      );
    }

    const cooldownMs = REGISTRATION_RESEND_COOLDOWN_SECONDS * 1000;
    const elapsedMs = Date.now() - stored.lastSentAt;
    if (elapsedMs < cooldownMs) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((cooldownMs - elapsedMs) / 1000),
      );
      throw new RateLimitExceededException(retryAfterSeconds);
    }
    if (stored.resendCount >= REGISTRATION_MAX_RESENDS) {
      throw new RateLimitExceededException(
        await this.remainingTtlSeconds(key, REGISTRATION_OTP_TTL_SECONDS),
      );
    }

    const code = this.nextOtpCode();
    const updated: PendingRegistration = {
      ...stored,
      hash: digest(code),
      attempts: 0,
      resendCount: stored.resendCount + 1,
      lastSentAt: Date.now(),
    };
    await this.redis.set(
      key,
      JSON.stringify(updated),
      'EX',
      REGISTRATION_OTP_TTL_SECONDS,
    );

    if (!this.demoOtpCode) {
      try {
        await this.enqueueRegistrationOtp(
          email,
          stored.registration.fullName,
          code,
        );
      } catch (error) {
        await this.redis
          .set(key, raw, 'EX', REGISTRATION_OTP_TTL_SECONDS)
          .catch(() => undefined);
        this.logger.error(
          `Failed to enqueue registration resend email for ${email}`,
          error instanceof Error ? error.stack : String(error),
        );
        throw new ServiceUnavailableException({
          code: 'SERVICE_UNAVAILABLE',
          message: 'Verification email service temporarily unavailable',
        });
      }
    }

    return {
      email,
      expiresInSeconds: REGISTRATION_OTP_TTL_SECONDS,
      resendCooldownSeconds: REGISTRATION_RESEND_COOLDOWN_SECONDS,
    };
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
    const user = await this.users.findByEmail(normalizeEmailAddress(dto.email));
    if (!user || user.isSuspended) return;

    const code = this.nextOtpCode();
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

    if (this.demoOtpCode) return;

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
      await this.enqueueNotificationJob(job);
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
    const stored = await this.consumeOtpRecord<StoredResetOtp>(
      resetOtpKey(dto.email),
      dto.code,
      PASSWORD_RESET_MAX_ATTEMPTS,
    );

    const resetToken = randomBytes(32).toString('base64url');
    await this.redis.set(
      resetTokenKey(resetToken),
      stored.userId,
      'EX',
      PASSWORD_RESET_TTL_SECONDS,
    );
    return { resetToken };
  }

  private async enqueueRegistrationOtp(
    email: string,
    fullName: string,
    code: string,
  ): Promise<void> {
    const eventId = randomUUID();
    await this.enqueueNotificationJob({
      eventId,
      type: 'auth.email_verification',
      recipientEmail: email,
      recipientName: fullName,
      verificationCode: code,
      expiresInMinutes: REGISTRATION_OTP_TTL_SECONDS / 60,
    });
  }

  private async enqueueNotificationJob(job: NotificationJob): Promise<void> {
    await this.notificationsQueue.add(job.type, job, {
      jobId: `notify-${job.eventId}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnFail: false,
    });
  }

  private async remainingTtlSeconds(
    key: string,
    fallbackSeconds: number,
  ): Promise<number> {
    if (typeof this.redis.ttl !== 'function') return fallbackSeconds;
    const ttl = await this.redis.ttl(key);
    return ttl > 0 ? ttl : fallbackSeconds;
  }

  private async consumeOtpRecord<T extends { hash: string; attempts: number }>(
    key: string,
    code: string,
    maxAttempts: number,
  ): Promise<T> {
    const invalid = () =>
      new UnauthorizedException('Invalid or expired verification code');
    const raw = await this.redis.get(key);
    if (!raw) throw invalid();

    let stored: T;
    try {
      stored = JSON.parse(raw) as T;
    } catch {
      await this.redis.del(key);
      throw invalid();
    }

    if (!hashesMatch(stored.hash, code)) {
      const nextAttempts = stored.attempts + 1;
      if (nextAttempts >= maxAttempts) {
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
    return stored;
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
