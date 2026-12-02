import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { Repository } from 'typeorm';
import { configureApp, REDIS } from '@absher/common';
import { AppModule } from '../app.module.js';
import { ServiceCategory } from './entities/service-category.entity.js';

describe('Categories HTTP (e2e)', () => {
  let app: INestApplication<Server>;
  let repo: Repository<ServiceCategory>;
  let redis: Redis;
  let adminToken: string;
  let clientToken: string;
  const createdIds: string[] = [];

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/core_test'
    ) {
      throw new Error('Categories E2E requires local core_test');
    }
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    repo = app.get(getRepositoryToken(ServiceCategory));
    redis = app.get(REDIS);
    const jwt = new JwtService({ secret: process.env.JWT_SECRET });
    adminToken = jwt.sign({
      sub: '22222222-2222-4222-8222-222222222201',
      email: 'admin@example.test',
      role: 'admin',
    });
    clientToken = jwt.sign({
      sub: '22222222-2222-4222-8222-222222222202',
      email: 'client@example.test',
      role: 'client',
    });
  });

  afterEach(async () => {
    if (createdIds.length) await repo.delete(createdIds.splice(0));
    await redis.del('categories:active');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('creates, lists, disables, and hides a category from the public list', async () => {
    const slug = `test-${randomUUID()}`;
    const created = await request(app.getHttpServer())
      .post('/v1/categories')
      .auth(adminToken, { type: 'bearer' })
      .send({
        nameAr: 'خدمة اختبار',
        nameEn: 'Test Service',
        slug,
        iconName: 'test',
      })
      .expect(201);
    createdIds.push(created.body.id as string);
    expect(created.headers.location).toBe(`/v1/categories/${created.body.id}`);
    expect(created.body).toMatchObject({
      slug,
      isActive: true,
    });

    const listed = await request(app.getHttpServer())
      .get('/v1/categories')
      .expect(200);
    expect(listed.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: created.body.id }),
      ]),
    );

    const updated = await request(app.getHttpServer())
      .patch(`/v1/categories/${created.body.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ isActive: false })
      .expect(200);
    expect(updated.body.isActive).toBe(false);

    const afterUpdate = await request(app.getHttpServer())
      .get('/v1/categories')
      .expect(200);
    expect(afterUpdate.body.data).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: created.body.id }),
      ]),
    );
  });

  it('requires admin and rejects invalid input or duplicate slug', async () => {
    await request(app.getHttpServer())
      .post('/v1/categories')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/categories')
      .auth(clientToken, { type: 'bearer' })
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post('/v1/categories')
      .auth(adminToken, { type: 'bearer' })
      .send({ slug: 'INVALID' })
      .expect(400);
    const payload = {
      nameAr: 'خدمة اختبار',
      nameEn: 'Test Service',
      slug: `test-${randomUUID()}`,
      iconName: 'test',
    };
    const first = await request(app.getHttpServer())
      .post('/v1/categories')
      .auth(adminToken, { type: 'bearer' })
      .send(payload)
      .expect(201);
    createdIds.push(first.body.id as string);
    for (const field of ['nameAr', 'nameEn', 'iconName', 'isActive', 'slug']) {
      await request(app.getHttpServer())
        .patch(`/v1/categories/${first.body.id}`)
        .auth(adminToken, { type: 'bearer' })
        .send({ [field]: null })
        .expect(400);
    }
    await request(app.getHttpServer())
      .patch(`/v1/categories/${first.body.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/categories')
      .auth(adminToken, { type: 'bearer' })
      .send(payload)
      .expect(409);
    await request(app.getHttpServer())
      .patch(`/v1/categories/${first.body.id}`)
      .auth(clientToken, { type: 'bearer' })
      .send({ isActive: false })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/v1/categories/${first.body.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ slug: 'changed' })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/v1/categories/11111111-1111-4111-8111-111111111999')
      .auth(adminToken, { type: 'bearer' })
      .send({ isActive: false })
      .expect(404);
  });
});
