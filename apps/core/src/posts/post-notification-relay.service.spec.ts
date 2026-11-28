import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { DataSource, EntityManager } from 'typeorm';
import type { NotificationJob } from '@absher/contracts';
import { PostNotificationRelay } from './post-notification-relay.service.js';

const event: NotificationJob = {
  eventId: '11111111-1111-4111-8111-111111111111',
  type: 'provider.departed',
  recipientUserId: '22222222-2222-4222-8222-222222222222',
  recipientEmail: 'recipient@example.test',
  recipientName: 'Recipient',
};

describe('PostNotificationRelay', () => {
  const query = vi.fn();
  const transaction = vi.fn(
    async (callback: (manager: EntityManager) => Promise<unknown>) =>
      callback({ query } as unknown as EntityManager),
  );
  const add = vi.fn();
  const redis = { status: 'ready' };
  let relay: PostNotificationRelay;

  beforeEach(() => {
    vi.clearAllMocks();
    redis.status = 'ready';
    relay = new PostNotificationRelay(
      { transaction } as unknown as DataSource,
      redis as Redis,
      { add } as unknown as Queue<NotificationJob>,
    );
  });

  afterEach(async () => {
    await relay.beforeApplicationShutdown();
    vi.useRealTimers();
  });

  it('does not touch the outbox while Redis is disconnected', async () => {
    redis.status = 'reconnecting';
    await relay.dispatchPending();
    expect(transaction).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it('keeps a failed event and schedules a retry', async () => {
    query
      .mockResolvedValueOnce([{ event_id: event.eventId, payload: event }])
      .mockResolvedValueOnce([]);
    add.mockRejectedValueOnce(new Error('Queue unavailable'));
    await relay.dispatchPending();
    expect(add).toHaveBeenCalledWith(
      'provider.departed',
      event,
      expect.objectContaining({
        jobId: `notify-${event.eventId}`,
        attempts: 3,
        removeOnFail: false,
      }),
    );
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('UPDATE notification_outbox'),
      [event.eventId],
    );
    expect(query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM'),
      expect.anything(),
    );
  });

  it('starts automatically, delivers pending events, and stops polling on shutdown', async () => {
    vi.useFakeTimers();
    query
      .mockResolvedValueOnce([{ event_id: event.eventId, payload: event }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    add.mockResolvedValue({});
    relay.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(add).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM notification_outbox'),
      [event.eventId],
    );
    await relay.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(5000);
    expect(add).toHaveBeenCalledTimes(1);
  });
});
