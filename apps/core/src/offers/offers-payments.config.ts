import { registerAs } from '@nestjs/config';
import { nonEmptyEnv } from '@absher/common';

function parseOptionalBoolean(
  raw: string | undefined,
  envKey: string,
): boolean | undefined {
  const normalized = nonEmptyEnv(raw)?.toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`${envKey} must be true or false`);
}

export const offersPaymentsConfig = registerAs('offersPayments', () => {
  const isProduction = process.env.NODE_ENV === 'production';
  const demoSkipRaw = nonEmptyEnv(process.env.DEMO_SKIP_PAYMENT_HOLD);
  if (isProduction && demoSkipRaw) {
    throw new Error('DEMO_SKIP_PAYMENT_HOLD is forbidden in production');
  }

  const demoSkip = parseOptionalBoolean(
    process.env.DEMO_SKIP_PAYMENT_HOLD,
    'DEMO_SKIP_PAYMENT_HOLD',
  );
  const configuredUrl = nonEmptyEnv(process.env.PAYMENTS_SERVICE_URL);

  return {
    isProduction,
    paymentsServiceUrl: (configuredUrl ?? 'http://localhost:3002').replace(
      /\/+$/,
      '',
    ),
    internalApiKey: process.env.INTERNAL_API_KEY ?? '',
    skipPaymentHold: !isProduction && (demoSkip ?? !configuredUrl),
  };
});
