import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  HealthIndicatorService,
  HealthCheckService,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import type { Redis } from 'ioredis';
import { Public, REDIS } from '@absher/common';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: TypeOrmHealthIndicator,
    private readonly indicator: HealthIndicatorService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get()
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.db.pingCheck('database'),
      async () => {
        const redis = this.indicator.check('redis');
        try {
          if ((await this.redis.ping()) === 'PONG') return redis.up();
        } catch {
          // Report Redis as down without leaking connection information.
        }
        return redis.down();
      },
    ]);
  }
}
