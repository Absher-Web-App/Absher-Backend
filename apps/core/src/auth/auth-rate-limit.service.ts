import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { normalizeIp } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { REDIS, RateLimitExceededException } from '@absher/common';
import { authThrottleConfig } from '../config/auth-throttle.config.js';

const CHECK_LOGIN_FAILURE_LIMITS_SCRIPT = `
local maxBlockMs = 0
for i = 1, #KEYS do
  local limit = tonumber(ARGV[i])
  local raw = redis.call('GET', KEYS[i])
  if raw then
    local count = tonumber(raw)
    if count and count >= limit then
      local pttl = redis.call('PTTL', KEYS[i])
      if pttl > maxBlockMs then
        maxBlockMs = pttl
      end
    end
  end
end
return maxBlockMs
`;

const RECORD_LOGIN_FAILURE_SCRIPT = `
local windowMs = tonumber(ARGV[1])
for i = 1, #KEYS do
  local count = redis.call('INCR', KEYS[i])
  local pttl = redis.call('PTTL', KEYS[i])
  if count == 1 or pttl < 0 then
    redis.call('PEXPIRE', KEYS[i], windowMs)
  end
end
return 1
`;

const CONSUME_REFRESH_REPLAY_SCRIPT = `
local ttlMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local hits = redis.call('INCR', KEYS[1])
local pttl = redis.call('PTTL', KEYS[1])
if hits == 1 or pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ttlMs)
  pttl = ttlMs
end
if hits > limit then
  return pttl
end
return 0
`;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeClientIp(ip: string | undefined): string {
  if (!ip) return 'unknown';
  return normalizeIp(ip) || 'unknown';
}

function normalizeEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

@Injectable()
export class AuthRateLimitService {
  private readonly logger = new Logger(AuthRateLimitService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(authThrottleConfig.KEY)
    private readonly config: ConfigType<typeof authThrottleConfig>,
  ) {}

  private loginFailureKeys(ip: string | undefined, email: string) {
    const normalizedIp = normalizeClientIp(ip);
    const normalizedEmail = normalizeEmailKey(email);
    const ipHash = sha256(normalizedIp);
    const emailHash = sha256(normalizedEmail);
    const pairHash = sha256(`${normalizedIp}|${normalizedEmail}`);
    return {
      ipEmailKey: `auth:login_fail:ip_email:${pairHash}`,
      ipKey: `auth:login_fail:ip:${ipHash}`,
      emailKey: `auth:login_fail:email:${emailHash}`,
    };
  }

  /**
   * Checks failure-only login abuse buckets before running bcrypt.
   * Fails closed with 503 if Redis is unreachable so brute-force protection cannot be bypassed.
   */
  async assertLoginAllowed(
    ip: string | undefined,
    email: string,
  ): Promise<void> {
    const { ipEmailKey, ipKey, emailKey } = this.loginFailureKeys(ip, email);

    let blockedMs: number;
    try {
      blockedMs = Number(
        await this.redis.eval(
          CHECK_LOGIN_FAILURE_LIMITS_SCRIPT,
          3,
          ipEmailKey,
          ipKey,
          emailKey,
          this.config.loginFailureIpEmailLimit,
          this.config.loginFailureIpLimit,
          this.config.loginFailureEmailLimit,
        ),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Login rate limiter storage unavailable (fail-closed): ${message}`,
      );
      throw new ServiceUnavailableException({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Rate limiting service temporarily unavailable',
      });
    }

    if (blockedMs > 0) {
      throw new RateLimitExceededException(
        Math.max(1, Math.ceil(blockedMs / 1000)),
      );
    }
  }

  /**
   * Increments failure-only buckets for (ip, email), ip (spray), and email (distributed brute-force).
   * Fails closed with 503 if Redis is unreachable.
   */
  async recordLoginFailure(
    ip: string | undefined,
    email: string,
  ): Promise<void> {
    const { ipEmailKey, ipKey, emailKey } = this.loginFailureKeys(ip, email);

    try {
      await this.redis.eval(
        RECORD_LOGIN_FAILURE_SCRIPT,
        3,
        ipEmailKey,
        ipKey,
        emailKey,
        this.config.loginFailureWindowMs,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to record login failure in Redis (fail-closed): ${message}`,
      );
      throw new ServiceUnavailableException({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Rate limiting service temporarily unavailable',
      });
    }
  }

  /**
   * Clears per-(ip, email) and per-email failure counters after a valid login.
   * Intentionally preserves the per-IP spray counter so attackers cannot reset IP spray budgets
   * using a throwaway valid account. Fails open on Redis error after credentials already succeeded.
   */
  async clearLoginSuccess(
    ip: string | undefined,
    email: string,
  ): Promise<void> {
    const { ipEmailKey, emailKey } = this.loginFailureKeys(ip, email);
    try {
      await this.redis.del(ipEmailKey, emailKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Unable to clear login failure counters after valid login: ${message}`,
      );
    }
  }

  /**
   * Caps repeated replays of the exact same presented refresh token hash (e.g., buggy retry loop)
   * without penalizing other users on the same IP. Fails open if Redis is unavailable.
   */
  async consumeRefreshTokenReplay(refreshTokenHash: string): Promise<void> {
    const key = `auth:refresh_replay:${refreshTokenHash}`;
    let blockedMs: number;
    try {
      blockedMs = Number(
        await this.redis.eval(
          CONSUME_REFRESH_REPLAY_SCRIPT,
          1,
          key,
          this.config.refreshTokenReplayTtlMs,
          this.config.refreshTokenReplayLimit,
        ),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Refresh token replay limiter unavailable, failing open: ${message}`,
      );
      return;
    }

    if (blockedMs > 0) {
      throw new RateLimitExceededException(
        Math.max(1, Math.ceil(blockedMs / 1000)),
      );
    }
  }
}
