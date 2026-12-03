import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getQueueToken } from '@nestjs/bullmq';
import { type Queue, QueueEvents } from 'bullmq';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { configureApp } from '@absher/common';
import { Notification } from '../src/entities/notification.entity.js';
import { NotificationsModule } from '../src/notifications.module.js';
import { NotificationsService } from '../src/notifications.service.js';

describe('Notifications inbox (e2e)', () => {
  let app: INestApplication<Server>;
  const owner = randomUUID();
  const stranger = randomUUID();
  const mailpitApi = process.env.TEST_MAILPIT_URL ?? 'http://127.0.0.1:18025';
  const bearer = (sub: string) =>
    `Bearer ${new JwtService({ secret: process.env.JWT_SECRET }).sign({ sub, email: 'test@example.test', role: 'client' }, { expiresIn: '5m' })}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [NotificationsModule],
    }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(async () => {
    const db = app.get(DataSource);
    if (
      !new URL((db.options as { url: string }).url).pathname.endsWith('_test')
    ) {
      throw new Error('Refusing to truncate a non-test notifications database');
    }
    await db.query('TRUNCATE notifications RESTART IDENTITY CASCADE');
  });

  afterAll(async () => {
    if (app) {
      await app
        .get(DataSource)
        .getRepository(Notification)
        .delete({ userId: In([owner, stranger]) });
      await app.close();
    }
  });

  it('deduplicates events and enforces inbox ownership and read state', async () => {
    const service = app.get(NotificationsService);
    const job = {
      eventId: randomUUID(),
      type: 'provider.departed' as const,
      recipientUserId: owner,
      recipientEmail: 'test@example.test',
      recipientName: 'Test',
    };
    const message = {
      title: 'Provider on the way',
      body: 'Your provider is on the way.',
    };
    await service.record(job, message);
    await service.record(job, message);
    await service.record({ ...job, eventId: randomUUID() }, message);
    await service.record(
      { ...job, recipientUserId: stranger, eventId: randomUUID() },
      message,
    );
    const http = request(app.getHttpServer());
    await http.get('/v1/notifications').expect(401);
    const inbox = await http
      .get('/v1/notifications')
      .set('Authorization', bearer(owner))
      .expect(200);
    expect(inbox.body).toMatchObject({ total: 2, unreadCount: 2 });
    const { id } = inbox.body.data[0];
    const mark = (userId: string) =>
      http
        .patch(`/v1/notifications/${id}/read`)
        .set('Authorization', bearer(userId));
    await mark(stranger).expect(404);
    const first = await mark(owner).expect(200);
    const second = await mark(owner).expect(200);
    expect(first.body).toMatchObject({
      isRead: true,
      readAt: expect.any(String),
    });
    expect(second.body.readAt).toBe(first.body.readAt);
    await http
      .post('/v1/notifications/read-all')
      .set('Authorization', bearer(owner))
      .expect(200, { updatedCount: 1 });
    const unread = await http
      .get('/v1/notifications')
      .query({ unreadOnly: true })
      .set('Authorization', bearer(owner))
      .expect(200);
    expect(unread.body).toMatchObject({ unreadCount: 0, data: [] });
    const other = await http
      .get('/v1/notifications')
      .set('Authorization', bearer(stranger))
      .expect(200);
    expect(other.body.unreadCount).toBe(1);
    await http.get('/v1/health/live').expect(200, { status: 'ok' });
  });

  it('consumes a queued event, sends SMTP mail, and exposes the inbox entry', async () => {
    const queue = app.get<Queue<NotificationJob>>(
      getQueueToken(NOTIFICATIONS_QUEUE),
    );
    const events = new QueueEvents(NOTIFICATIONS_QUEUE, {
      connection: { url: process.env.REDIS_URL },
    });
    try {
      await events.waitUntilReady();
      const eventId = randomUUID();
      const job = await queue.add(
        'job.completed',
        {
          eventId,
          type: 'job.completed',
          recipientUserId: owner,
          recipientEmail: `${eventId}@example.test`,
          recipientName: 'Worker Test',
        },
        { jobId: `notify-${eventId}`, removeOnComplete: false },
      );
      await job.waitUntilFinished(events, 5000);
      const row = await app
        .get(DataSource)
        .getRepository(Notification)
        .findOneBy({ eventId });
      expect(row).toMatchObject({ userId: owner, title: 'Job completed' });
      const response = await fetch(
        `${mailpitApi}/api/v1/search?query=${encodeURIComponent(`${eventId}@example.test`)}`,
      );
      expect(response.ok).toBe(true);
      const mailbox = (await response.json()) as {
        messages: Array<{ Subject: string }> | null;
      };
      expect(mailbox.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ Subject: 'Job completed' }),
        ]),
      );
      if (row)
        await app.get(DataSource).getRepository(Notification).delete(row.id);
      await job.remove();
    } finally {
      await events.close();
    }
  });
});
