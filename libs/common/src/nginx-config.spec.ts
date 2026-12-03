import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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

  it('proxies /socket.io/ to core_upstream with WebSocket upgrades and stripped identity headers', () => {
    const socketIdx = conf.indexOf('location ^~ /socket.io/');
    const coreApiIdx = conf.indexOf('location /v1/');
    expect(socketIdx).toBeGreaterThan(-1);
    expect(socketIdx).toBeLessThan(coreApiIdx);

    const socketBlock = conf.slice(socketIdx, coreApiIdx);
    expect(socketBlock).toContain('proxy_pass http://core_upstream;');
    expect(socketBlock).toContain('proxy_set_header Upgrade $http_upgrade;');
    expect(socketBlock).toContain(
      'proxy_set_header Connection $connection_upgrade;',
    );
    expect(socketBlock).toContain('proxy_buffering off;');
    expect(socketBlock).toContain('proxy_set_header X-User-Id "";');
    expect(socketBlock).toContain('proxy_set_header X-User-Role "";');
    expect(socketBlock).toContain('proxy_set_header X-User-Email "";');
    expect(socketBlock).toContain(
      'proxy_set_header X-Forwarded-For $remote_addr;',
    );
  });
});
