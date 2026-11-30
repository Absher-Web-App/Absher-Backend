import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp } from '@absher/common';
import { AppModule } from '../src/app.module.js';

describe('Core App (e2e)', () => {
  let app: INestApplication<Server>;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /v1/health/live returns 200 ok', async () => {
    await request(app.getHttpServer())
      .get('/v1/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET /v1/health returns 200 ok when Postgres and Redis are ready', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/health')
      .expect(200);

    expect(res.body).toMatchObject({
      status: 'ok',
      details: {
        database: { status: 'up' },
        redis: { status: 'up' },
      },
    });
  });

  it('core_test has all migrated schema tables from InitCore', async () => {
    const expectedTables = [
      'users',
      'service_categories',
      'provider_profiles',
      'job_posts',
      'offers',
      'post_cancellations',
      'reviews',
      'admin_notes',
    ];

    const rows: Array<{ table_name: string }> = await dataSource.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)`,
      [expectedTables],
    );

    expect(rows.map((r) => r.table_name).sort()).toEqual(expectedTables.sort());
  });
});
