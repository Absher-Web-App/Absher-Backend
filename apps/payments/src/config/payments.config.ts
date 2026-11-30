import { registerAs } from '@nestjs/config';

export const paymentsConfig = registerAs('payments', () => ({
  port: Number(process.env.PAYMENTS_PORT ?? 3002),
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',
  platformFeePercent: Number(process.env.PLATFORM_FEE_PERCENT ?? 10),
}));
