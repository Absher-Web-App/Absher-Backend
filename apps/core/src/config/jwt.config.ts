import { registerAs } from '@nestjs/config';
import { nonEmptyEnv } from '@absher/common';

export const jwtConfig = registerAs('jwt', () => {
  const isProduction = process.env.NODE_ENV === 'production';
  const demoOtpCode = nonEmptyEnv(process.env.DEMO_OTP_CODE);
  if (isProduction && demoOtpCode) {
    throw new Error('DEMO_OTP_CODE is forbidden in production');
  }
  return {
    isProduction,
    secret: process.env.JWT_SECRET ?? '',
    expiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
    refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 7),
    demoOtpCode,
  };
});
