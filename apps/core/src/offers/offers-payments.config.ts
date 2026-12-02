import { registerAs } from '@nestjs/config';

export const offersPaymentsConfig = registerAs('offersPayments', () => ({
  paymentsServiceUrl: (
    process.env.PAYMENTS_SERVICE_URL ?? 'http://localhost:3002'
  ).replace(/\/+$/, ''),
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',
}));
