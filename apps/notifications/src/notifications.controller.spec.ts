import { Test, type TestingModule } from '@nestjs/testing';
import type { JwtPayload } from '@absher/common';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

describe('NotificationsController', () => {
  let controller: NotificationsController;
  let service: {
    list: ReturnType<typeof vi.fn>;
    markRead: ReturnType<typeof vi.fn>;
    markAllRead: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    service = {
      list: vi.fn(),
      markRead: vi.fn(),
      markAllRead: vi.fn(),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [{ provide: NotificationsService, useValue: service }],
    }).compile();
    controller = moduleRef.get(NotificationsController);
  });

  it('lists only the caller inbox', async () => {
    const query = { page: 1, limit: 20, unreadOnly: false };
    service.list.mockResolvedValue({
      data: [],
      unreadCount: 0,
      total: 0,
      ...query,
    });
    const user: JwtPayload = {
      sub: '11111111-1111-4111-8111-111111111111',
      email: 'test@example.test',
      role: 'client',
    };
    await expect(controller.list(user, query)).resolves.toMatchObject({
      total: 0,
    });
    expect(service.list).toHaveBeenCalledWith(user.sub, query);
  });

  it('marks only the caller notification as read', async () => {
    const user: JwtPayload = {
      sub: '11111111-1111-4111-8111-111111111111',
      email: 'test@example.test',
      role: 'client',
    };
    const id = '22222222-2222-4222-8222-222222222222';
    service.markRead.mockResolvedValue({ id, isRead: true });
    await expect(controller.markRead(user, id)).resolves.toEqual({
      id,
      isRead: true,
    });
    expect(service.markRead).toHaveBeenCalledWith(user.sub, id);
  });

  it('marks all unread notifications for the caller', async () => {
    const user: JwtPayload = {
      sub: '11111111-1111-4111-8111-111111111111',
      email: 'test@example.test',
      role: 'client',
    };
    service.markAllRead.mockResolvedValue({ updatedCount: 2 });
    await expect(controller.markAllRead(user)).resolves.toEqual({
      updatedCount: 2,
    });
    expect(service.markAllRead).toHaveBeenCalledWith(user.sub);
  });
});
