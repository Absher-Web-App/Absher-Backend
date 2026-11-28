import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS } from '@absher/common';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';

const POLL_INTERVAL_MS = 1000;
const ENQUEUE_TIMEOUT_MS = 3000;
const MAX_BATCH_SIZE = 20;

@Injectable()
export class PostNotificationRelay
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(PostNotificationRelay.name);
  private timer?: NodeJS.Timeout;
  private current?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly db: DataSource,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly queue: Queue<NotificationJob>,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule(0);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.current = this.dispatchPending()
        .catch(() =>
          this.logger.error('Failed to process the notification outbox'),
        )
        .finally(() => {
          this.current = undefined;
          if (!this.stopping) this.schedule(POLL_INTERVAL_MS);
        });
    }, delay);
    this.timer.unref();
  }

  async dispatchPending(): Promise<void> {
    for (let i = 0; i < MAX_BATCH_SIZE && this.redis.status === 'ready'; i++) {
      const result = await this.db.transaction(async (manager) => {
        const [row] = (await manager.query(
          `SELECT event_id, payload FROM notification_outbox
           WHERE next_attempt_at <= NOW()
           ORDER BY next_attempt_at, created_at, event_id
           FOR UPDATE SKIP LOCKED LIMIT 1`,
        )) as Array<{ event_id: string; payload: NotificationJob }>;
        if (!row) return 'empty';
        try {
          await this.enqueue(row.payload);
        } catch {
          await manager.query(
            `UPDATE notification_outbox
             SET attempts = attempts + 1,
                 next_attempt_at = NOW() + (LEAST(60, POWER(2, LEAST(attempts, 6))) * INTERVAL '1 second')
             WHERE event_id = $1`,
            [row.event_id],
          );
          this.logger.warn(
            `Queue unavailable; notification ${row.event_id} will be retried`,
          );
          return 'retry';
        }
        await manager.query(
          'DELETE FROM notification_outbox WHERE event_id = $1',
          [row.event_id],
        );
        return 'sent';
      });
      if (result !== 'sent') return;
    }
  }

  private async enqueue(payload: NotificationJob): Promise<void> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.queue.add(payload.type, payload, {
          jobId: `notify-${payload.eventId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnFail: false,
          removeOnComplete: 1000,
        }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Notification enqueue timed out')),
            ENQUEUE_TIMEOUT_MS,
          );
          timeout.unref();
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
