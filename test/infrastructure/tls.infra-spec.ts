import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Redis } from 'ioredis';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { resolveDatabaseSslConfig } from '../../libs/common/src/config-helpers.js';

const { Client } = createRequire(import.meta.url)('pg');
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 60_000 }).trim();
const names: string[] = [];
let dir: string;
let ca: string;
let pgPort: number;
let redisPort: number;
const port = (name: string, internal: number) =>
  Number(docker('port', name, `${internal}/tcp`).split(':').at(-1));

async function ready(check: () => Promise<void>) {
  let last: unknown;
  for (let i = 0; i < 60; i++) {
    try {
      await check();
      return;
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw last;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'backend-tls-test-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=Backend Test CA',
      '-keyout',
      join(dir, 'ca.key'),
      '-out',
      join(dir, 'ca.crt'),
    ],
    { stdio: 'pipe' },
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-keyout',
      join(dir, 'server.key'),
      '-out',
      join(dir, 'server.csr'),
    ],
    { stdio: 'pipe' },
  );
  await writeFile(
    join(dir, 'extensions.cnf'),
    'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n',
  );
  execFileSync(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      join(dir, 'server.csr'),
      '-CA',
      join(dir, 'ca.crt'),
      '-CAkey',
      join(dir, 'ca.key'),
      '-CAcreateserial',
      '-days',
      '1',
      '-extfile',
      join(dir, 'extensions.cnf'),
      '-out',
      join(dir, 'server.crt'),
    ],
    { stdio: 'pipe' },
  );
  ca = await readFile(join(dir, 'ca.crt'), 'utf8');
  const id = randomUUID().slice(0, 8);
  const pg = `backend-tls-pg-${id}`;
  const redis = `backend-tls-redis-${id}`;
  names.push(pg, redis);
  docker(
    'run',
    '-d',
    '--name',
    pg,
    '-e',
    'POSTGRES_PASSWORD=isolated-test-password',
    '-v',
    `${dir}:/certs:ro`,
    '-p',
    '127.0.0.1::5432',
    'postgres:17-alpine',
    'sh',
    '-c',
    'cp /certs/server.key /tmp/server.key; chown postgres:postgres /tmp/server.key; chmod 600 /tmp/server.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/certs/server.crt -c ssl_key_file=/tmp/server.key',
  );
  docker(
    'run',
    '-d',
    '--name',
    redis,
    '-v',
    `${dir}:/certs:ro`,
    '-p',
    '127.0.0.1::6379',
    'redis:7-alpine',
    'redis-server',
    '--port',
    '0',
    '--tls-port',
    '6379',
    '--tls-cert-file',
    '/certs/server.crt',
    '--tls-key-file',
    '/certs/server.key',
    '--tls-ca-cert-file',
    '/certs/ca.crt',
    '--tls-auth-clients',
    'no',
    '--requirepass',
    'p@ss',
  );
  pgPort = port(pg, 5432);
  redisPort = port(redis, 6379);
  await ready(async () => {
    const client = new Client({
      host: 'localhost',
      port: pgPort,
      user: 'postgres',
      password: 'isolated-test-password',
      connectionTimeoutMillis: 2000,
      ssl: { rejectUnauthorized: true, ca },
    });
    try {
      await client.connect();
    } finally {
      await client.end();
    }
  });
  await ready(async () => {
    const client = new Redis(
      `rediss://default:p%40ss@localhost:${redisPort}/2`,
      {
        lazyConnect: true,
        tls: { ca },
        retryStrategy: () => null,
        connectTimeout: 2000,
      },
    );
    client.on('error', () => {});
    try {
      await client.connect();
      expect(await client.ping()).toBe('PONG');
    } finally {
      client.disconnect();
    }
  });
});

afterAll(async () => {
  for (const name of names) {
    try {
      docker('rm', '-f', name);
    } catch {
      /* May not have started. */
    }
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('PostgreSQL accepts a trusted matching certificate and rejects untrusted or mismatched certificates', async () => {
  const saved = { ...process.env };
  process.env.NODE_ENV = 'production';
  process.env.DATABASE_SSL_CA = ca;
  delete process.env.DATABASE_SSL;
  delete process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
  try {
    const ssl = resolveDatabaseSslConfig();
    const connect = async (host: string, options: unknown) => {
      const client = new Client({
        host,
        port: pgPort,
        user: 'postgres',
        password: 'isolated-test-password',
        connectionTimeoutMillis: 3000,
        ssl: options,
      });
      try {
        await client.connect();
        return await client.query('SELECT 1 AS ok');
      } finally {
        await client.end();
      }
    };
    await expect(connect('localhost', ssl)).resolves.toMatchObject({
      rows: [{ ok: 1 }],
    });
    await expect(
      connect('localhost', { rejectUnauthorized: true }),
    ).rejects.toThrow();
    await expect(connect('127.0.0.1', ssl)).rejects.toThrow();
  } finally {
    process.env = saved;
  }
});

it('BullMQ and shared Redis preserve rediss, encoded credentials, DB index, and verified certificates', async () => {
  const connection = {
    url: `rediss://default:p%40ss@localhost:${redisPort}/2`,
    tls: { ca },
  };
  const queueName = `tls-${randomUUID()}`;
  const queue = new Queue(queueName, { connection });
  const events = new QueueEvents(queueName, { connection });
  const worker = new Worker(queueName, async (job) => job.data.value + 1, {
    connection,
  });
  const shared = new Redis(connection.url, { tls: { ca } });
  try {
    await Promise.all([events.waitUntilReady(), worker.waitUntilReady()]);
    const job = await queue.add('tls-job', { value: 41 }, { attempts: 3 });
    expect(await job.waitUntilFinished(events, 10_000)).toBe(42);
    expect(await shared.exists(`bull:${queueName}:${job.id}`)).toBe(1);
    const db0 = new Redis(connection.url.replace('/2', '/0'), { tls: { ca } });
    try {
      expect(await db0.exists(`bull:${queueName}:${job.id}`)).toBe(0);
    } finally {
      await db0.quit();
    }
    const untrusted = new Redis(connection.url, {
      lazyConnect: true,
      retryStrategy: () => null,
      connectTimeout: 2000,
    });
    untrusted.on('error', () => {});
    try {
      await expect(untrusted.connect()).rejects.toThrow();
    } finally {
      untrusted.disconnect();
    }
  } finally {
    await Promise.all([
      worker.close(),
      events.close(),
      queue.close(),
      shared.quit(),
    ]);
  }
});
