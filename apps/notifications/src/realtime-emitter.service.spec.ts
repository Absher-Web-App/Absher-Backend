import { Test, type TestingModule } from '@nestjs/testing';
import { REDIS } from '@absher/common';
import { REALTIME_EVENTS } from '@absher/contracts';
import type { NotificationResponse } from './notifications.dto.js';
import { RealtimeEmitterService } from './realtime-emitter.service.js';

describe('RealtimeEmitterService', () => {
  let service: RealtimeEmitterService;
  const mockRedis = {
    status: 'ready',
    publish: vi.fn(),
  };

  const sampleNotification: NotificationResponse = {
    id: '11111111-1111-4111-8111-111111111111',
    type: 'offer.created',
    title: 'New offer received',
    body: 'You received a new offer.',
    postId: '22222222-2222-4222-8222-222222222222',
    isRead: false,
    readAt: null,
    createdAt: '2026-12-03T09:00:00.000Z',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockRedis.status = 'ready';
    mockRedis.publish.mockResolvedValue(1);
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        RealtimeEmitterService,
        { provide: REDIS, useValue: mockRedis },
      ],
    }).compile();
    service = moduleRef.get(RealtimeEmitterService);
  });

  it('publishes notification:new to the user room on /realtime when Redis is ready', () => {
    service.emitNotification('user-123', sampleNotification);

    expect(mockRedis.publish).toHaveBeenCalledWith(
      'socket.io#/realtime#user-user-123#',
      expect.any(Buffer),
    );
    expect(REALTIME_EVENTS.NOTIFICATION_NEW).toBe('notification:new');
  });

  it('skips publishing without throwing when Redis is not ready', () => {
    mockRedis.status = 'reconnecting';

    expect(() =>
      service.emitNotification('user-123', sampleNotification),
    ).not.toThrow();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('swallows async publish rejections safely so Redis drops never crash the worker', async () => {
    mockRedis.publish.mockRejectedValueOnce(
      new Error('Stream is not writeable'),
    );

    expect(() =>
      service.emitNotification('user-123', sampleNotification),
    ).not.toThrow();
    await Promise.resolve();
  });
});
