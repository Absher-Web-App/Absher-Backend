import { registerAs } from '@nestjs/config';

export const DEFAULT_AUTH_THROTTLE = {
  refreshLimit: 60,
  refreshTtlMs: 60_000,
  refreshTokenReplayLimit: 5,
  refreshTokenReplayTtlMs: 60_000,
  loginIpLimit: 30,
  loginIpTtlMs: 60_000,
  loginFailureWindowMs: 900_000,
  loginFailureIpEmailLimit: 5,
  loginFailureIpLimit: 15,
  loginFailureEmailLimit: 10,
  registerLimit: 10,
  registerTtlMs: 60_000,
  registerVerifyLimit: 15,
  registerResendLimit: 5,
  registerOtpTtlMs: 60_000,
  passwordForgotLimit: 5,
  passwordVerifyLimit: 5,
  passwordResetLimit: 10,
  passwordTtlMs: 60_000,
} as const;

function positiveInt(envKey: string, fallback: number): number {
  const raw = process.env[envKey];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const authThrottleConfig = registerAs('authThrottle', () => ({
  refreshLimit: positiveInt(
    'AUTH_THROTTLE_REFRESH_LIMIT',
    DEFAULT_AUTH_THROTTLE.refreshLimit,
  ),
  refreshTtlMs: positiveInt(
    'AUTH_THROTTLE_REFRESH_TTL_MS',
    DEFAULT_AUTH_THROTTLE.refreshTtlMs,
  ),
  refreshTokenReplayLimit: positiveInt(
    'AUTH_THROTTLE_REFRESH_TOKEN_REPLAY_LIMIT',
    DEFAULT_AUTH_THROTTLE.refreshTokenReplayLimit,
  ),
  refreshTokenReplayTtlMs: positiveInt(
    'AUTH_THROTTLE_REFRESH_TOKEN_REPLAY_TTL_MS',
    DEFAULT_AUTH_THROTTLE.refreshTokenReplayTtlMs,
  ),
  loginIpLimit: positiveInt(
    'AUTH_THROTTLE_LOGIN_IP_LIMIT',
    DEFAULT_AUTH_THROTTLE.loginIpLimit,
  ),
  loginIpTtlMs: positiveInt(
    'AUTH_THROTTLE_LOGIN_IP_TTL_MS',
    DEFAULT_AUTH_THROTTLE.loginIpTtlMs,
  ),
  loginFailureWindowMs: positiveInt(
    'AUTH_THROTTLE_LOGIN_FAILURE_WINDOW_MS',
    DEFAULT_AUTH_THROTTLE.loginFailureWindowMs,
  ),
  loginFailureIpEmailLimit: positiveInt(
    'AUTH_THROTTLE_LOGIN_FAILURE_IP_EMAIL_LIMIT',
    DEFAULT_AUTH_THROTTLE.loginFailureIpEmailLimit,
  ),
  loginFailureIpLimit: positiveInt(
    'AUTH_THROTTLE_LOGIN_FAILURE_IP_LIMIT',
    DEFAULT_AUTH_THROTTLE.loginFailureIpLimit,
  ),
  loginFailureEmailLimit: positiveInt(
    'AUTH_THROTTLE_LOGIN_FAILURE_EMAIL_LIMIT',
    DEFAULT_AUTH_THROTTLE.loginFailureEmailLimit,
  ),
  registerLimit: positiveInt(
    'AUTH_THROTTLE_REGISTER_LIMIT',
    DEFAULT_AUTH_THROTTLE.registerLimit,
  ),
  registerTtlMs: positiveInt(
    'AUTH_THROTTLE_REGISTER_TTL_MS',
    DEFAULT_AUTH_THROTTLE.registerTtlMs,
  ),
  registerVerifyLimit: positiveInt(
    'AUTH_THROTTLE_REGISTER_VERIFY_LIMIT',
    DEFAULT_AUTH_THROTTLE.registerVerifyLimit,
  ),
  registerResendLimit: positiveInt(
    'AUTH_THROTTLE_REGISTER_RESEND_LIMIT',
    DEFAULT_AUTH_THROTTLE.registerResendLimit,
  ),
  registerOtpTtlMs: positiveInt(
    'AUTH_THROTTLE_REGISTER_OTP_TTL_MS',
    DEFAULT_AUTH_THROTTLE.registerOtpTtlMs,
  ),
  passwordForgotLimit: positiveInt(
    'AUTH_THROTTLE_PASSWORD_FORGOT_LIMIT',
    DEFAULT_AUTH_THROTTLE.passwordForgotLimit,
  ),
  passwordVerifyLimit: positiveInt(
    'AUTH_THROTTLE_PASSWORD_VERIFY_LIMIT',
    DEFAULT_AUTH_THROTTLE.passwordVerifyLimit,
  ),
  passwordResetLimit: positiveInt(
    'AUTH_THROTTLE_PASSWORD_RESET_LIMIT',
    DEFAULT_AUTH_THROTTLE.passwordResetLimit,
  ),
  passwordTtlMs: positiveInt(
    'AUTH_THROTTLE_PASSWORD_TTL_MS',
    DEFAULT_AUTH_THROTTLE.passwordTtlMs,
  ),
}));
