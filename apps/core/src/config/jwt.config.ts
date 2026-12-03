import { registerAs } from '@nestjs/config';

export const jwtConfig = registerAs('jwt', () => ({
  isProduction: process.env.NODE_ENV === 'production',
  secret: process.env.JWT_SECRET ?? '',
  expiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
  refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 7),
}));
