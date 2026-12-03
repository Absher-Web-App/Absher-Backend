export interface ParsedRedisConfig {
  url: string;
  host: string;
  port: number;
  username: string | undefined;
  password: string | undefined;
  db: number;
  tls: Record<string, never> | undefined;
}

export function nonEmptyEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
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
    tls: parsed.protocol === 'rediss:' ? {} : undefined,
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

function parseBooleanEnv(key: string): boolean | undefined {
  const raw = process.env[key];
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`${key} must be true or false`);
}

export function resolveDatabaseSslConfig(
  url?: string,
): DatabaseSslOptions | false {
  if (url) validateDatabaseUrlTls(url);
  const production = process.env.NODE_ENV === 'production';
  const ssl = parseBooleanEnv('DATABASE_SSL') ?? production;
  const rejectUnauthorized =
    parseBooleanEnv('DATABASE_SSL_REJECT_UNAUTHORIZED') ?? true;
  if (production && (!ssl || !rejectUnauthorized)) {
    throw new Error('Production databases require verified TLS');
  }

  if (!ssl) {
    return false;
  }

  const ca = process.env.DATABASE_SSL_CA
    ? process.env.DATABASE_SSL_CA.replace(/\\n/g, '\n')
    : undefined;

  return {
    rejectUnauthorized,
    ...(ca ? { ca } : {}),
  };
}

export type TrustProxySetting = boolean | string | string[];

/**
 * Parses TRUST_PROXY into a bounded Express `trust proxy` setting.
 * Never allows blanket `true` (which trusts arbitrary client X-Forwarded-For).
 */
export function parseTrustProxy(
  raw = process.env.TRUST_PROXY,
): TrustProxySetting {
  const normalized = raw?.trim();
  if (!normalized) {
    return 'uniquelocal';
  }

  const lower = normalized.toLowerCase();
  if (lower === 'false' || lower === '0') {
    return false;
  }
  if (lower === 'true') {
    throw new Error(
      'TRUST_PROXY=true is unsafe and disallowed; specify a named subnet (e.g. uniquelocal, loopback) or explicit proxy CIDR/IP',
    );
  }

  const entries = normalized
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  return entries.length === 1 ? entries[0]! : entries;
}

export function validateDatabaseUrlTls(url: string): void {
  if (!url) return;
  const parsed = new URL(url);
  if (
    [...parsed.searchParams.keys()].some(
      (key) =>
        key.toLowerCase().startsWith('ssl') ||
        key.toLowerCase() === 'uselibpqcompat',
    )
  ) {
    throw new Error(
      'Configure database TLS using DATABASE_SSL, DATABASE_SSL_CA, and DATABASE_SSL_REJECT_UNAUTHORIZED, not URL parameters',
    );
  }
}

export function parseDatabaseConfig(
  urlEnvKey = 'DATABASE_URL',
): ParsedDatabaseConfig {
  const url = process.env[urlEnvKey] ?? '';
  validateDatabaseUrlTls(url);
  const sslOptions = resolveDatabaseSslConfig();
  return {
    url,
    ssl: sslOptions !== false,
    rejectUnauthorized: sslOptions ? sslOptions.rejectUnauthorized : true,
    ca: sslOptions ? sslOptions.ca : undefined,
  };
}
