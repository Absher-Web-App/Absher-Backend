import swc from 'unplugin-swc';
import tsconfigPaths from 'vite-tsconfig-paths';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [tsconfigPaths(), swc.vite({ module: { type: 'es6' } })],
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    fileParallelism: false,
    // Use TEST_* values first, then the app's own settings from the shell,
    // then the local test services. The test files refuse databases whose
    // names are not test databases, but REDIS_URL is used as given.
    env: {
      NODE_ENV: 'test',
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        process.env.DATABASE_URL ??
        'postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_test',
      PAYMENTS_DATABASE_URL:
        process.env.TEST_PAYMENTS_DATABASE_URL ??
        process.env.PAYMENTS_DATABASE_URL ??
        'postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_payments_test',
      NOTIFICATIONS_DATABASE_URL:
        process.env.TEST_NOTIFICATIONS_DATABASE_URL ??
        process.env.NOTIFICATIONS_DATABASE_URL ??
        'postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_notifications_test',
      REDIS_URL:
        process.env.TEST_REDIS_URL ??
        process.env.REDIS_URL ??
        'redis://127.0.0.1:16379',
      SMTP_HOST: process.env.TEST_SMTP_HOST ?? '127.0.0.1',
      SMTP_PORT: process.env.TEST_SMTP_PORT ?? '11025',
      SMTP_USER: '',
      SMTP_PASS: '',
      MAIL_FROM: 'test@example.test',
      JWT_SECRET: 'local-e2e-jwt-secret-not-for-production',
      INTERNAL_API_KEY: 'local-e2e-internal-key-not-for-production',
    },
  },
});
