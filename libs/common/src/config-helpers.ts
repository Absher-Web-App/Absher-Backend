export interface ParsedRedisConfig {
  url: string;
  host: string;
  port: number;
  username: string | undefined;
  password: string | undefined;
  db: number;
}

export function parseRedisUrl(
  url = process.env.REDIS_URL ?? 'redis://localhost:6379',
): ParsedRedisConfig {
  const parsed = new URL(url);
  const dbSegment = parsed.pathname.replace('/', '');
  const db = dbSegment ? Number(dbSegment) : 0;

  return {
    url,
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: Number.isNaN(db) ? 0 : db,
  };
}

export interface DatabaseSslOptions {
  rejectUnauthorized: boolean;
  ca?: string;
}

export interface ParsedDatabaseConfig {
  url: string;
  ssl: boolean;
  rejectUnauthorized: boolean;
  ca: string | undefined;
}

export function resolveDatabaseSslConfig(): DatabaseSslOptions | false {
  const ssl =
    process.env.DATABASE_SSL !== undefined
      ? process.env.DATABASE_SSL === 'true'
      : process.env.NODE_ENV === 'production';

  if (!ssl) {
    return false;
  }

  const ca = process.env.DATABASE_SSL_CA
    ? process.env.DATABASE_SSL_CA.replace(/\\n/g, '\n')
    : undefined;

  return {
    rejectUnauthorized:
      process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
    ...(ca ? { ca } : {}),
  };
}

export function parseDatabaseConfig(
  urlEnvKey = 'DATABASE_URL',
): ParsedDatabaseConfig {
  const sslOptions = resolveDatabaseSslConfig();

  return {
    url: process.env[urlEnvKey] ?? '',
    ssl: sslOptions !== false,
    rejectUnauthorized: sslOptions ? sslOptions.rejectUnauthorized : true,
    ca: sslOptions ? sslOptions.ca : undefined,
  };
}
