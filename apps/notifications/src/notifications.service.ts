import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { NotificationJob } from '@absher/contracts';
import { Notification } from './entities/notification.entity.js';
import {
  type ListNotificationsQuery,
  toNotificationResponse,
} from './notifications.dto.js';

@Injectable()
export class NotificationsService {
  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
  ) {}

  async list(
    userId: string,
    { unreadOnly, page, limit }: ListNotificationsQuery,
  ) {
    return this.notifications.manager.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const repo = manager.getRepository(Notification);
        const [rows, total] = await repo.findAndCount({
          where: { userId, ...(unreadOnly ? { isRead: false } : {}) },
          order: { createdAt: 'DESC', id: 'DESC' },
          skip: (page - 1) * limit,
          take: limit,
        });
        const unreadCount = unreadOnly
          ? total
          : await repo.countBy({ userId, isRead: false });
        return {
          data: rows.map(toNotificationResponse),
          unreadCount,
          total,
          page,
          limit,
        };
      },
    );
  }

  async markRead(userId: string, id: string) {
    await this.notifications.update(
      { userId, id, isRead: false },
      { isRead: true, readAt: () => 'NOW()' },
    );
    const row = await this.notifications.findOneBy({ userId, id });
    if (!row) throw new NotFoundException('Notification not found');
    return toNotificationResponse(row);
  }

  async markAllRead(userId: string) {
    const result = await this.notifications.update(
      { userId, isRead: false },
      { isRead: true, readAt: () => 'NOW()' },
    );
    return { updatedCount: result.affected ?? 0 };
  }

  async record(
    job: NotificationJob,
    message: { title: string; body: string },
  ): Promise<void> {
    await this.notifications.query(
      `INSERT INTO notifications (event_id, user_id, type, post_id, title, body)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (event_id) DO NOTHING`,
      [
        job.eventId,
        job.recipientUserId,
        job.type,
        job.postId ?? null,
        message.title,
        message.body,
      ],
    );
  }
}
