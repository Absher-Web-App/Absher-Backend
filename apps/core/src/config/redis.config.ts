import { registerAs } from '@nestjs/config';

export const redisConfig = registerAs('redis', () => {
  const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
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
});
