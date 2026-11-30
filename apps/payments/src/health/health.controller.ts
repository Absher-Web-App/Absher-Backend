import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  type HealthCheckResult,
  HealthCheckService,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import type { Redis } from 'ioredis';
import { Public, REDIS } from '@absher/common';

@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: TypeOrmHealthIndicator,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Public()
  @Get('live')
  getLive(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Public()
  @Get()
  @HealthCheck()
  getReady(): Promise<HealthCheckResult> {
    return this.health.check([
      () => this.db.pingCheck('database'),
      async () => {
        const pong = await this.redis.ping();
        if (pong !== 'PONG') {
          throw new Error(`Unexpected Redis PING response: ${pong}`);
        }
        return { redis: { status: 'up' } };
      },
    ]);
  }
}
