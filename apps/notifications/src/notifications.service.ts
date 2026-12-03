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
  ): Promise<Notification | null> {
    const rows = await this.notifications.query<
      {
        id: string;
        event_id: string;
        user_id: string;
        type: NotificationJob['type'];
        title: string;
        body: string;
        post_id: string | null;
        is_read: boolean;
        read_at: Date | string | null;
        created_at: Date | string;
      }[]
    >(
      `INSERT INTO notifications (event_id, user_id, type, post_id, title, body)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (event_id) DO NOTHING
      RETURNING id, event_id, user_id, type, title, body, post_id, is_read, read_at, created_at`,
      [
        job.eventId,
        job.recipientUserId,
        job.type,
        job.postId ?? null,
        message.title,
        message.body,
      ],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }

    const entity = new Notification();
    entity.id = row.id;
    entity.eventId = row.event_id;
    entity.userId = row.user_id;
    entity.type = row.type;
    entity.title = row.title;
    entity.body = row.body;
    entity.postId = row.post_id;
    entity.isRead = row.is_read;
    entity.readAt = row.read_at
      ? row.read_at instanceof Date
        ? row.read_at
        : new Date(row.read_at)
      : null;
    entity.createdAt =
      row.created_at instanceof Date
        ? row.created_at
        : new Date(row.created_at);
    return entity;
  }
}
