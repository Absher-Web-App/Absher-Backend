import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  type HealthCheckResult,
  HealthCheckService,
  HealthIndicatorService,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { Public, REDIS } from '@absher/common';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: TypeOrmHealthIndicator,
    private readonly indicator: HealthIndicatorService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Public()
  @SkipThrottle()
  @Get('live')
  @ApiOperation({
    operationId: 'getHealthLive',
    summary: 'Liveness probe (process-only)',
  })
  getLive(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Public()
  @SkipThrottle()
  @Get()
  @HealthCheck()
  @ApiOperation({
    operationId: 'getHealthReady',
    summary: 'Readiness probe (PostgreSQL + Redis)',
  })
  getReady(): Promise<HealthCheckResult> {
    return this.health.check([
      () => this.db.pingCheck('database'),
      async () => {
        const redis = this.indicator.check('redis');
        try {
          if ((await this.redis.ping()) === 'PONG') return redis.up();
        } catch {
          // Redis is unavailable; report failed readiness below.
        }
        return redis.down();
      },
    ]);
  }
}
