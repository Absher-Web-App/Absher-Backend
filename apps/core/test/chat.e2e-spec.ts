import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Job, type Queue, QueueEvents } from 'bullmq';
import type { Redis } from 'ioredis';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp, REDIS } from '@absher/common';
import {
  CHAT_UNREAD_NOTIFICATIONS_QUEUE,
  type ChatUnreadCheckJob,
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  PAYMENT_SETTLEMENTS_QUEUE,
  REALTIME_EVENTS,
  REALTIME_NAMESPACE,
  type SettlePaymentJob,
} from '@absher/contracts';
import { AppModule } from '../src/app.module.js';
import { ServiceCategory } from '../src/categories/entities/service-category.entity.js';
import { attachRedisIoAdapter } from '../src/chat/redis-io.adapter.js';
import { chatConfig } from '../src/config/chat.config.js';
import { redisPubsubConfig } from '../src/config/redis.config.js';
import { uploadConfig } from '../src/config/upload.config.js';
import { offersPaymentsConfig } from '../src/offers/offers-payments.config.js';
import { ProvidersService } from '../src/providers/providers.service.js';
import { User } from '../src/users/entities/user.entity.js';
import { NotificationsModule } from '../../notifications/src/notifications.module.js';
import { MailerService } from '../../notifications/src/mailer.service.js';
import { NotificationsProcessor } from '../../notifications/src/notifications.processor.js';
import { PaymentsModule } from '../../payments/src/payments.module.js';

const TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBXsAAAAASUVORK5CYII=',
  'base64',
);

function waitForEvent<T>(
  socket: Socket,
  event: string,
  timeoutMs = 5000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);

    const onEvent = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, onEvent);
  });
}

function connectRealtimeSocket(
  baseUrl: string,
  token?: string,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(`${baseUrl}${REALTIME_NAMESPACE}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      ...(token !== undefined ? { auth: { token } } : {}),
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out connecting Socket.IO client'));
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

describe('Chat & Live Notifications End-to-End (Core + Payments + Notifications + Socket.IO + Redis)', () => {
  let coreApp: INestApplication<Server>;
  let paymentsApp: INestApplication<Server>;
  let notificationsApp: INestApplication<Server>;
  let coreDb: DataSource;
  let paymentsDb: DataSource;
  let notificationsDb: DataSource;
  let redis: Redis;
  let coreBaseUrl: string;
  let uploadDir: string;
  let settlementEvents: QueueEvents;
  const activeSockets: Socket[] = [];

  let userSeq = 0;
  let categorySeq = 0;

  const mockSendMail = vi.fn().mockResolvedValue(undefined);

  const coreHttp = () => request(coreApp.getHttpServer());

  const notificationsQueue = () =>
    coreApp.get<Queue<NotificationJob>>(getQueueToken(NOTIFICATIONS_QUEUE), {
      strict: false,
    });

  const settlementsQueue = () =>
    coreApp.get<Queue<SettlePaymentJob>>(
      getQueueToken(PAYMENT_SETTLEMENTS_QUEUE),
      { strict: false },
    );

  const unreadNotificationsQueue = () =>
    coreApp.get<Queue<ChatUnreadCheckJob>>(
      getQueueToken(CHAT_UNREAD_NOTIFICATIONS_QUEUE),
      { strict: false },
    );

  const trackSocket = (socket: Socket): Socket => {
    activeSockets.push(socket);
    return socket;
  };

  const closeTrackedSockets = () => {
    while (activeSockets.length > 0) {
      const sock = activeSockets.pop();
      if (sock?.connected) {
        sock.disconnect();
      } else {
        sock?.close();
      }
    }
  };

  const clearRedisTestKeys = async (): Promise<void> => {
    for (const pattern of ['throttle:*', 'chat:notify:*', 'auth:reg:*']) {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await redis.scan(
          cursor,
          'MATCH',
          pattern,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } while (cursor !== '0');
    }
  };

  const drainQueue = async <T>(queue: Queue<T>): Promise<void> => {
    const jobs = await queue.getJobs([
      'waiting',
      'delayed',
      'prioritized',
      'completed',
      'failed',
    ]);
    await Promise.all(jobs.map((job) => job?.remove().catch(() => undefined)));
  };

  const registerViaOtp = async (
    role: 'client' | 'provider',
    payload: {
      fullName: string;
      email: string;
      phone: string;
      city: string;
      password: string;
      bio?: string;
    },
  ) => {
    await coreHttp()
      .post(`/v1/auth/register/${role}`)
      .send(payload)
      .expect(202);

    const emailCall = await vi.waitFor(() => {
      const match = mockSendMail.mock.calls.findLast(
        ([to]) => to === payload.email.trim().toLowerCase(),
      );
      if (!match) throw new Error('Waiting for registration OTP email');
      return match;
    });
    const codeMatch = /\b(\d{6})\b/.exec(String(emailCall[2]));
    if (!codeMatch?.[1]) {
      throw new Error('Could not extract 6-digit OTP from registration email');
    }

    return coreHttp()
      .post('/v1/auth/register/verify')
      .send({ email: payload.email, code: codeMatch[1] })
      .expect(201);
  };

  const registerClient = async (label = 'Client') => {
    userSeq += 1;
    const res = await registerViaOtp('client', {
      fullName: `${label} ${userSeq}`,
      email: `chat-client-${userSeq}@absher-e2e.test`,
      phone: `+96390${String(2000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
    });

    return {
      user: res.body.user as { id: string; email: string; fullName: string },
      token: res.body.accessToken as string,
    };
  };

  const registerVerifiedProvider = async (label = 'Provider') => {
    userSeq += 1;
    const res = await registerViaOtp('provider', {
      fullName: `${label} ${userSeq}`,
      email: `chat-provider-${userSeq}@absher-e2e.test`,
      phone: `+96395${String(2000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
      bio: 'Verified provider',
    });

    const token = res.body.accessToken as string;
    const providerId = res.body.user.id as string;

    await coreHttp()
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', TEST_PNG, 'id.png')
      .expect(200);

    await coreApp
      .get(ProvidersService)
      .setVerificationResult(providerId, 'verified');

    return {
      user: res.body.user as { id: string; email: string; fullName: string },
      token,
    };
  };

  const registerAdmin = async () => {
    userSeq += 1;
    const email = `chat-admin-${userSeq}@absher-e2e.test`;
    await registerViaOtp('client', {
      fullName: `Admin ${userSeq}`,
      email,
      phone: `+96399${String(2000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
    });

    await coreDb.getRepository(User).update({ email }, { role: 'admin' });

    const loginRes = await coreHttp()
      .post('/v1/auth/login')
      .send({ email, password: 'StrongTestPassword123!' })
      .expect(200);

    return {
      user: loginRes.body.user as {
        id: string;
        email: string;
        fullName: string;
      },
      token: loginRes.body.accessToken as string,
    };
  };

  const seedCategory = async (): Promise<ServiceCategory> => {
    categorySeq += 1;
    const repo = coreDb.getRepository(ServiceCategory);
    return repo.save(
      repo.create({
        nameAr: `خدمة محادثة ${categorySeq}`,
        nameEn: `Chat Service ${categorySeq}`,
        slug: `chat-e2e-${categorySeq}`,
        iconName: 'wrench',
        isActive: true,
      }),
    );
  };

  const createPostAndAcceptOffer = async (
    clientToken: string,
    providerToken: string,
    categoryId: string,
  ) => {
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const postRes = await coreHttp()
      .post('/v1/posts')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        categoryId,
        description: 'Need quick errand help with live chat coordination',
        city: 'Damascus',
        area: 'Al-Malki',
        exactAddress: 'Tower 5, Gate B',
        latitude: 33.513807,
        longitude: 36.276528,
        maxPrice: 120,
        timingType: 'asap',
        expiresAt,
      })
      .expect(201);

    const postId = postRes.body.id as string;

    const offerRes = await coreHttp()
      .post(`/v1/posts/${postId}/offers`)
      .set('Authorization', `Bearer ${providerToken}`)
      .send({ offeredPrice: 95, note: 'Ready now' })
      .expect(201);

    const offerId = offerRes.body.id as string;

    await coreHttp()
      .post(`/v1/posts/${postId}/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(200);

    return { postId, offerId };
  };

  beforeAll(async () => {
    const paymentsModule: TestingModule = await Test.createTestingModule({
      imports: [PaymentsModule],
    }).compile();

    paymentsApp = paymentsModule.createNestApplication();
    configureApp(paymentsApp, { excludePrefix: ['internal/payments/hold'] });
    await paymentsApp.init();
    await paymentsApp.listen(0, '127.0.0.1');

    const paymentsPort = (paymentsApp.getHttpServer().address() as AddressInfo)
      .port;
    const paymentsServiceUrl = `http://127.0.0.1:${paymentsPort}`;

    const notificationsModule: TestingModule = await Test.createTestingModule({
      imports: [NotificationsModule],
    })
      .overrideProvider(MailerService)
      .useValue({ send: mockSendMail })
      .compile();

    notificationsApp = notificationsModule.createNestApplication();
    configureApp(notificationsApp);
    await notificationsApp.init();

    uploadDir = await mkdtemp(join(tmpdir(), 'absher-e2e-chat-'));
    const coreModule: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        verificationDir: uploadDir,
        maxFileSizeBytes: 5 * 1024 * 1024,
      })
      .overrideProvider(offersPaymentsConfig.KEY)
      .useValue({
        paymentsServiceUrl,
        internalApiKey: process.env.INTERNAL_API_KEY ?? '',
      })
      .overrideProvider(chatConfig.KEY)
      .useValue({
        unreadNotifyDelayMs: 250,
        cooldownSeconds: 300,
      })
      .compile();

    coreApp = coreModule.createNestApplication();
    configureApp(coreApp);
    await attachRedisIoAdapter(coreApp, {
      redis: coreApp.get(redisPubsubConfig.KEY),
      corsOrigins: ['http://localhost:5173', 'http://localhost:3000'],
    });
    await coreApp.init();
    await coreApp.listen(0, '127.0.0.1');

    const corePort = (coreApp.getHttpServer().address() as AddressInfo).port;
    coreBaseUrl = `http://127.0.0.1:${corePort}`;

    coreDb = coreApp.get(DataSource);
    paymentsDb = paymentsApp.get(DataSource);
    notificationsDb = notificationsApp.get(DataSource);
    redis = coreApp.get<Redis>(REDIS);

    for (const [label, db] of [
      ['core', coreDb],
      ['payments', paymentsDb],
      ['notifications', notificationsDb],
    ] as const) {
      if (
        !new URL((db.options as { url: string }).url).pathname.endsWith('_test')
      ) {
        throw new Error(`Refusing to truncate a non-test ${label} database`);
      }
    }

    settlementEvents = new QueueEvents(PAYMENT_SETTLEMENTS_QUEUE, {
      connection: { url: process.env.REDIS_URL },
    });
    await settlementEvents.waitUntilReady();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    closeTrackedSockets();
    await coreDb.query(
      'TRUNCATE users, service_categories RESTART IDENTITY CASCADE',
    );
    await paymentsDb.query('TRUNCATE TABLE payments RESTART IDENTITY CASCADE');
    await notificationsDb.query(
      'TRUNCATE TABLE notifications RESTART IDENTITY CASCADE',
    );
    await clearRedisTestKeys();
    await drainQueue(notificationsQueue());
    await drainQueue(settlementsQueue());
    await drainQueue(unreadNotificationsQueue());
  });

  afterAll(async () => {
    closeTrackedSockets();
    await settlementEvents?.close();
    if (coreApp) {
      await drainQueue(notificationsQueue());
      await drainQueue(settlementsQueue());
      await drainQueue(unreadNotificationsQueue());
    }
    if (redis) {
      await clearRedisTestKeys();
    }
    await coreApp?.close();
    await notificationsApp?.close();
    await paymentsApp?.close();
    if (uploadDir) {
      await rm(uploadDir, { recursive: true, force: true });
    }
  });

  it('rejects unauthenticated or invalid Socket.IO handshakes', async () => {
    const missingTokenSocket = trackSocket(
      io(`${coreBaseUrl}${REALTIME_NAMESPACE}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
      }),
    );
    await waitForEvent(missingTokenSocket, 'disconnect');
    expect(missingTokenSocket.connected).toBe(false);

    const invalidTokenSocket = trackSocket(
      io(`${coreBaseUrl}${REALTIME_NAMESPACE}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        auth: { token: 'invalid.jwt.token' },
      }),
    );
    await waitForEvent(invalidTokenSocket, 'disconnect');
    expect(invalidTokenSocket.connected).toBe(false);
  });

  it('runs the full real-time chat flow: open on accept, idempotent send, typing, read receipts, cursor pagination, admin view, and lock on complete', async () => {
    const client = await registerClient('Ali');
    const provider = await registerVerifiedProvider('Sara');
    const outsider = await registerVerifiedProvider('Outsider');
    const admin = await registerAdmin();
    const category = await seedCategory();

    const clientSocket = trackSocket(
      await connectRealtimeSocket(coreBaseUrl, client.token),
    );
    const providerSocket = trackSocket(
      await connectRealtimeSocket(coreBaseUrl, provider.token),
    );

    const openedOnClient = waitForEvent<{
      conversationId: string;
      status: string;
    }>(clientSocket, REALTIME_EVENTS.CHAT_CONVERSATION_OPENED);
    const openedOnProvider = waitForEvent<{
      conversationId: string;
      status: string;
    }>(providerSocket, REALTIME_EVENTS.CHAT_CONVERSATION_OPENED);

    const { postId } = await createPostAndAcceptOffer(
      client.token,
      provider.token,
      category.id,
    );

    const [clientOpened, providerOpened] = await Promise.all([
      openedOnClient,
      openedOnProvider,
    ]);
    const conversationId = clientOpened.conversationId;
    expect(providerOpened.conversationId).toBe(conversationId);
    expect(clientOpened.status).toBe('active');

    // Outsider receives anti-oracle 404 on lookup and history
    const outsiderErr = await coreHttp()
      .get(`/v1/conversations/${conversationId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(404);
    expect(outsiderErr.body.error.code).toBe('NOT_FOUND');

    const byPostRes = await coreHttp()
      .get(`/v1/conversations/by-post/${postId}`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    expect(byPostRes.body.id).toBe(conversationId);
    expect(byPostRes.body.counterparty).toEqual({
      id: client.user.id,
      fullName: client.user.fullName,
      avatarUrl: null,
    });
    expect(byPostRes.body.counterparty).not.toHaveProperty('phone');
    expect(byPostRes.body.counterparty).not.toHaveProperty('email');
    expect(byPostRes.body.counterparty).not.toHaveProperty('passwordHash');
    expect(byPostRes.body.counterparty).not.toHaveProperty('refreshTokenHash');

    // Send message with idempotency key -> pushed live to both sockets
    const clientMessageId = randomUUID();
    const liveOnProvider = waitForEvent<{ id: string; body: string }>(
      providerSocket,
      REALTIME_EVENTS.CHAT_MESSAGE_NEW,
    );
    const liveOnClient = waitForEvent<{ id: string; body: string }>(
      clientSocket,
      REALTIME_EVENTS.CHAT_MESSAGE_NEW,
    );

    const msg1Res = await coreHttp()
      .post(`/v1/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'Hello, I am at Gate B', clientMessageId })
      .expect(201);

    const [msgOnProv, msgOnCli] = await Promise.all([
      liveOnProvider,
      liveOnClient,
    ]);
    expect(msgOnProv.id).toBe(msg1Res.body.id);
    expect(msgOnCli.id).toBe(msg1Res.body.id);

    // Duplicate retry returns the exact same message ID without re-emitting
    const retryRes = await coreHttp()
      .post(`/v1/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'Hello, I am at Gate B', clientMessageId })
      .expect(201);
    expect(retryRes.body.id).toBe(msg1Res.body.id);

    // Typing indicator flows from Provider to Client
    const typingPromise = waitForEvent<{
      conversationId: string;
      userId: string;
      isTyping: boolean;
    }>(clientSocket, REALTIME_EVENTS.CHAT_TYPING);
    providerSocket.emit(REALTIME_EVENTS.CHAT_TYPING, {
      conversationId,
      isTyping: true,
    });
    expect(await typingPromise).toEqual({
      conversationId,
      userId: provider.user.id,
      isTyping: true,
    });

    // Unread count & read receipt
    const providerInboxBefore = await coreHttp()
      .get('/v1/conversations')
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    expect(providerInboxBefore.body.data[0].unreadCount).toBe(1);

    const readReceiptPromise = waitForEvent<{
      conversationId: string;
      readerId: string;
    }>(clientSocket, REALTIME_EVENTS.CHAT_CONVERSATION_READ);
    await coreHttp()
      .patch(`/v1/conversations/${conversationId}/read`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    const readReceipt = await readReceiptPromise;
    expect(readReceipt.readerId).toBe(provider.user.id);

    const providerInboxAfter = await coreHttp()
      .get('/v1/conversations')
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    expect(providerInboxAfter.body.data[0].unreadCount).toBe(0);

    // Send 2 more messages and test cursor pagination (limit=2)
    await coreHttp()
      .post(`/v1/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ body: 'On my way now' })
      .expect(201);
    await coreHttp()
      .post(`/v1/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'See you soon' })
      .expect(201);

    const page1 = await coreHttp()
      .get(`/v1/conversations/${conversationId}/messages?limit=2`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.hasMore).toBe(true);
    expect(page1.body.nextCursor).toEqual(expect.any(String));

    const page2 = await coreHttp()
      .get(
        `/v1/conversations/${conversationId}/messages?limit=2&cursor=${encodeURIComponent(page1.body.nextCursor)}`,
      )
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.hasMore).toBe(false);
    expect(page2.body.data[0].id).toBe(msg1Res.body.id);

    // Admin can inspect post conversations & messages; non-admins get 403
    await coreHttp()
      .get(`/v1/admin/posts/${postId}/conversations`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(403);

    const adminConvs = await coreHttp()
      .get(`/v1/admin/posts/${postId}/conversations`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(adminConvs.body.data).toHaveLength(1);
    expect(adminConvs.body.data[0].id).toBe(conversationId);

    const adminMsgs = await coreHttp()
      .get(`/v1/admin/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(adminMsgs.body.data).toHaveLength(3);

    // Completing job (after provider departs and starts work) locks chat to read-only and pushes chat:conversation:closed
    await coreHttp()
      .post(`/v1/posts/${postId}/depart`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    await coreHttp()
      .post(`/v1/posts/${postId}/start`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    const closedPromise = waitForEvent<{
      conversationId: string;
      status: string;
      closedReason: string;
    }>(providerSocket, REALTIME_EVENTS.CHAT_CONVERSATION_CLOSED);

    await coreHttp()
      .post(`/v1/posts/${postId}/complete`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ rating: 5 })
      .expect(200);

    const closedEvent = await closedPromise;
    expect(closedEvent).toMatchObject({
      conversationId,
      status: 'closed',
      closedReason: 'completed',
    });

    const lockedSend = await coreHttp()
      .post(`/v1/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'Thanks!' })
      .expect(409);
    expect(lockedSend.body.error.code).toBe('CONFLICT');

    // History remains readable after completion
    await coreHttp()
      .get(`/v1/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
  });

  it('isolates conversations across Cancel & Re-open so Provider B never sees Provider A chat', async () => {
    const client = await registerClient('Client');
    const providerA = await registerVerifiedProvider('ProviderA');
    const providerB = await registerVerifiedProvider('ProviderB');
    const category = await seedCategory();

    const { postId, offerId: offerAId } = await createPostAndAcceptOffer(
      client.token,
      providerA.token,
      category.id,
    );

    const convARes = await coreHttp()
      .get(`/v1/conversations/by-post/${postId}`)
      .set('Authorization', `Bearer ${providerA.token}`)
      .expect(200);
    const convAId = convARes.body.id as string;

    await coreHttp()
      .post(`/v1/conversations/${convAId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'Secret gate code 9999' })
      .expect(201);

    await coreHttp()
      .post(`/v1/posts/${postId}/cancel-and-reopen`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ reason: 'Provider A could not make it on time' })
      .expect(200);

    // Wait for settlement job for offerA to finish before cleanup
    const job = await settlementsQueue().getJob(`settle-${offerAId}`);
    if (job) {
      await job.waitUntilFinished(settlementEvents, 10_000);
    }

    // Conv A is locked
    await coreHttp()
      .post(`/v1/conversations/${convAId}/messages`)
      .set('Authorization', `Bearer ${providerA.token}`)
      .send({ body: 'Wait!' })
      .expect(409);

    // Provider B submits offer & is accepted on the reopened post
    const offerBRes = await coreHttp()
      .post(`/v1/posts/${postId}/offers`)
      .set('Authorization', `Bearer ${providerB.token}`)
      .send({ offeredPrice: 100 })
      .expect(201);

    await coreHttp()
      .post(`/v1/posts/${postId}/offers/${offerBRes.body.id}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    const convBRes = await coreHttp()
      .get(`/v1/conversations/by-post/${postId}`)
      .set('Authorization', `Bearer ${providerB.token}`)
      .expect(200);
    const convBId = convBRes.body.id as string;
    expect(convBId).not.toBe(convAId);

    // Provider B cannot access Conv A (404) and Conv B has zero messages from Provider A
    await coreHttp()
      .get(`/v1/conversations/${convAId}/messages`)
      .set('Authorization', `Bearer ${providerB.token}`)
      .expect(404);

    const convBMessages = await coreHttp()
      .get(`/v1/conversations/${convBId}/messages`)
      .set('Authorization', `Bearer ${providerB.token}`)
      .expect(200);
    expect(convBMessages.body.data).toEqual([]);
  });

  it('disconnects suspended users immediately and pushes live Bell Notifications from NotificationsProcessor without duplicate emits on retry', async () => {
    const client = await registerClient('BellClient');
    const provider = await registerVerifiedProvider('SuspProvider');
    const admin = await registerAdmin();
    const category = await seedCategory();

    const clientSocket = trackSocket(
      await connectRealtimeSocket(coreBaseUrl, client.token),
    );
    const providerSocket = trackSocket(
      await connectRealtimeSocket(coreBaseUrl, provider.token),
    );

    const { postId } = await createPostAndAcceptOffer(
      client.token,
      provider.token,
      category.id,
    );

    const convRes = await coreHttp()
      .get(`/v1/conversations/by-post/${postId}`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    const convId = convRes.body.id as string;

    // Suspending provider disconnects their live socket and blocks further messages
    const providerDisconnected = waitForEvent(providerSocket, 'disconnect');
    await coreHttp()
      .patch(`/v1/admin/users/${provider.user.id}/suspend`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ isSuspended: true, reason: 'E2E suspension test' })
      .expect(200);
    await providerDisconnected;
    expect(providerSocket.connected).toBe(false);

    await coreHttp()
      .post(`/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'Should be blocked while suspended' })
      .expect(403);

    // Live Bell Notification push via NotificationsProcessor -> @socket.io/redis-emitter -> Redis -> core Socket.IO -> clientSocket
    const receivedNotifications: Array<{
      id: string;
      type: string;
      title: string;
    }> = [];
    clientSocket.on(REALTIME_EVENTS.NOTIFICATION_NEW, (n) => {
      receivedNotifications.push(n);
    });

    const processor = notificationsApp.get(NotificationsProcessor);
    const notifPayload: NotificationJob = {
      eventId: `e2e-live-${randomUUID()}`,
      type: 'offer.created',
      recipientUserId: client.user.id,
      recipientEmail: client.user.email,
      recipientName: client.user.fullName,
      postId,
      categoryName: category.nameEn,
      amount: 95,
    };

    const liveBellPromise = waitForEvent<{
      id: string;
      type: string;
      title: string;
    }>(clientSocket, REALTIME_EVENTS.NOTIFICATION_NEW);

    await processor.process({
      id: 'job-1',
      attemptsMade: 0,
      data: notifPayload,
    } as Job<NotificationJob>);

    const pushed = await liveBellPromise;
    expect(pushed).toMatchObject({
      type: 'offer.created',
      title: 'New offer received',
    });

    // Re-running with the same eventId (BullMQ retry) must NOT emit a duplicate live notification
    await processor.process({
      id: 'job-1',
      attemptsMade: 1,
      data: notifPayload,
    } as Job<NotificationJob>);

    await new Promise((r) => setTimeout(r, 150));
    expect(receivedNotifications).toHaveLength(1);
  });

  it('notifies an online recipient if they do not read the message in time, and suppresses notification when read', async () => {
    const client = await registerClient('UnreadClient');
    const provider = await registerVerifiedProvider('UnreadProvider');
    const category = await seedCategory();

    const clientSocket = trackSocket(
      await connectRealtimeSocket(coreBaseUrl, client.token),
    );
    const providerSocket = trackSocket(
      await connectRealtimeSocket(coreBaseUrl, provider.token),
    );

    const { postId } = await createPostAndAcceptOffer(
      client.token,
      provider.token,
      category.id,
    );

    const convRes = await coreHttp()
      .get(`/v1/conversations/by-post/${postId}`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    const convId = convRes.body.id as string;

    // Drain any earlier offer.accepted notification so we only assert chat notifications
    await new Promise((r) => setTimeout(r, 250));
    await notificationsDb.query(
      'TRUNCATE TABLE notifications RESTART IDENTITY CASCADE',
    );

    // Case 1: Provider is online (socket connected on another page) and does NOT read -> receives chat.message_received
    const unreadBellPromise = waitForEvent<{
      id: string;
      type: string;
      title: string;
      postId: string;
    }>(providerSocket, REALTIME_EVENTS.NOTIFICATION_NEW);

    await coreHttp()
      .post(`/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'hi, did you see this?' })
      .expect(201);

    const pushedUnread = await unreadBellPromise;
    expect(pushedUnread).toMatchObject({
      type: 'chat.message_received',
      title: 'New chat message',
      postId,
    });

    // Case 2: Provider opens chat and marks read -> clears cooldown, and subsequent message read quickly does NOT notify
    await coreHttp()
      .patch(`/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    const receivedAfterRead: unknown[] = [];
    providerSocket.on(REALTIME_EVENTS.NOTIFICATION_NEW, (n) => {
      receivedAfterRead.push(n);
    });

    await coreHttp()
      .post(`/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ body: 'quick follow up' })
      .expect(201);

    // Provider reads immediately within the 250ms grace period
    await coreHttp()
      .patch(`/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    await new Promise((r) => setTimeout(r, 450));
    expect(receivedAfterRead).toHaveLength(0);
    expect(clientSocket.connected).toBe(true);
  });
});
