import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from '@absher/common';
import { NotificationsModule } from '../src/notifications.module.js';

describe('Notifications App (e2e)', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [NotificationsModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /v1/notifications/health/live returns 200 ok', async () => {
    await request(app.getHttpServer())
      .get('/v1/notifications/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET /v1/notifications returns 200 ok', async () => {
    await request(app.getHttpServer())
      .get('/v1/notifications')
      .expect(200)
      .expect({ status: 'ok', service: 'notifications' });
  });
});
