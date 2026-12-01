import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { parseTrustProxy } from './config-helpers.js';

describe('nginx/nginx.conf gateway policy', () => {
  const conf = readFileSync(resolve(process.cwd(), 'nginx/nginx.conf'), 'utf8');

  it('blocks /internal and /uploads with 404', () => {
    expect(conf).toMatch(/location\s+\^~\s+\/internal\s*\{\s*return\s+404;/);
    expect(conf).toMatch(/location\s+\^~\s+\/uploads\s*\{\s*return\s+404;/);
  });

  it('strips spoofable client identity headers and overwrites X-Forwarded-For', () => {
    expect(conf).toContain('proxy_set_header X-User-Id "";');
    expect(conf).toContain('proxy_set_header X-User-Role "";');
    expect(conf).toContain('proxy_set_header X-User-Email "";');
    expect(conf).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(conf).not.toContain('$proxy_add_x_forwarded_for');
  });

  it('routes payments, notifications, core API, and both Swagger docs paths before fail-closed fallback', () => {
    const paymentsDocsIdx = conf.indexOf(
      'location ~ ^/docs/payments(-json|-yaml)?(/|$)',
    );
    const coreDocsIdx = conf.indexOf('location ~ ^/docs(-json|-yaml)?(/|$)');
    const paymentsApiIdx = conf.indexOf('location ~ ^/v1/payments(/|$)');
    const notificationsApiIdx = conf.indexOf(
      'location ~ ^/v1/notifications(/|$)',
    );
    const coreApiIdx = conf.indexOf('location /v1/');
    const fallbackIdx = conf.indexOf('location / {');

    expect(paymentsDocsIdx).toBeGreaterThan(-1);
    expect(coreDocsIdx).toBeGreaterThan(paymentsDocsIdx);
    expect(paymentsApiIdx).toBeGreaterThan(-1);
    expect(notificationsApiIdx).toBeGreaterThan(-1);
    expect(coreApiIdx).toBeGreaterThan(paymentsApiIdx);
    expect(coreApiIdx).toBeGreaterThan(notificationsApiIdx);
    expect(fallbackIdx).toBeGreaterThan(coreDocsIdx);
    expect(conf.slice(fallbackIdx)).toMatch(/return\s+404;/);
  });
});

describe('docker-compose.yml trusted proxy', () => {
  const compose = readFileSync(
    resolve(process.cwd(), 'docker-compose.yml'),
    'utf8',
  );
  const service = (name: string) =>
    new RegExp(`^  ${name}:\\r?\\n((?:    .*|\\s*)(?:\\r?\\n|$))+`, 'm').exec(
      compose,
    )?.[0] ?? '';
  const nginxIp = /ipv4_address: (\S+)/.exec(service('nginx'))?.[1];

  it.each(['core', 'payments'])(
    '%s trusts only the fixed Nginx address',
    (name) => {
      const setting = /TRUST_PROXY: (\S+)/.exec(service(name))?.[1];
      expect(nginxIp).toBeDefined();
      expect(setting).toBe(nginxIp);

      const app = express();
      app.set('trust proxy', parseTrustProxy(setting));
      const trusts = app.get('trust proxy fn') as (
        address: string,
        hop: number,
      ) => boolean;
      expect(trusts(nginxIp!, 0)).toBe(true);
      // Node reports IPv4 peers on its dual-stack socket in this form.
      expect(trusts(`::ffff:${nginxIp}`, 0)).toBe(true);
      // The Docker gateway (direct calls to core's port) and other containers.
      expect(trusts('172.30.0.1', 0)).toBe(false);
      expect(trusts('172.30.0.128', 0)).toBe(false);
    },
  );

  it('keeps the Nginx address outside the dynamic range', () => {
    expect(nginxIp).toBe('172.30.0.10');
    expect(compose).toContain('subnet: 172.30.0.0/24');
    expect(compose).toContain('ip_range: 172.30.0.128/25');
  });
});
