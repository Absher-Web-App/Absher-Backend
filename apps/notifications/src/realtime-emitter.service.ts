import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';
import { REDIS } from '@absher/common';
import {
  REALTIME_EVENTS,
  REALTIME_NAMESPACE,
  userRoom,
} from '@absher/contracts';
import { notificationsConfig } from './notifications.config.js';
import type { NotificationResponse } from './notifications.dto.js';

@Injectable()
export class RealtimeEmitterService implements OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeEmitterService.name);
  private readonly redis: Redis;
  private readonly dedicatedRedis: Redis | null = null;
  private readonly emitter: Emitter;

  constructor(
    @Inject(REDIS) sharedRedis: Redis,
    @Optional()
    @Inject(notificationsConfig.KEY)
    cfg?: ConfigType<typeof notificationsConfig>,
  ) {
    if (cfg && cfg.redisPubsubUrl !== cfg.redisUrl) {
      this.dedicatedRedis = new Redis(cfg.redisPubsubUrl, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      });
      this.dedicatedRedis.on('error', (err) => {
        this.logger.warn(
          `Redis pubsub emitter connection error: ${err.message}`,
        );
      });
      this.redis = this.dedicatedRedis;
    } else {
      this.redis = sharedRedis;
    }

    // @socket.io/redis-emitter calls redisClient.publish(...) synchronously without
    // awaiting it; attach .catch() here so enableOfflineQueue: false rejections
    // never become unhandled promise rejections.
    const safePublishClient = {
      publish: (channel: string, message: string | Buffer) =>
        this.redis.publish(channel, message).catch((err: unknown) => {
          this.logger.warn(
            `Redis emitter publish failed on ${channel}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return 0;
        }),
    };

    this.emitter = new Emitter(
      safePublishClient,
      undefined,
      REALTIME_NAMESPACE,
    );
  }

  emitNotification(userId: string, notification: NotificationResponse): void {
    if (this.redis.status !== 'ready') {
      return;
    }

    try {
      this.emitter
        .to(userRoom(userId))
        .emit(REALTIME_EVENTS.NOTIFICATION_NEW, notification);
    } catch (error) {
      this.logger.warn(
        `Failed to emit live notification to user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.dedicatedRedis) return;
    if (this.dedicatedRedis.status === 'ready') {
      try {
        await this.dedicatedRedis.quit();
        return;
      } catch {
        // Fall through to disconnect if connection dropped mid-quit.
      }
    }
    if (this.dedicatedRedis.status !== 'end') {
      this.dedicatedRedis.disconnect();
    }
  }
}
