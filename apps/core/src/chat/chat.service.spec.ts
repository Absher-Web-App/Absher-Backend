import { getQueueToken } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { type JwtPayload, REDIS } from '@absher/common';
import {
  CHAT_UNREAD_NOTIFICATIONS_QUEUE,
  NOTIFICATIONS_QUEUE,
  REALTIME_EVENTS,
} from '@absher/contracts';
import { chatConfig } from '../config/chat.config.js';
import { ChatService } from './chat.service.js';
import { Conversation } from './entities/conversation.entity.js';
import { Message } from './entities/message.entity.js';
import { RealtimeGateway } from './realtime.gateway.js';

describe('ChatService', () => {
  let service: ChatService;

  const clientId = '11111111-1111-4111-8111-111111111111';
  const providerId = '22222222-2222-4222-8222-222222222222';
  const outsiderId = '33333333-3333-4333-8333-333333333333';
  const postId = '44444444-4444-4444-8444-444444444444';
  const offerId = '55555555-5555-4555-8555-555555555555';
  const conversationId = '66666666-6666-4666-8666-666666666666';

  const clientViewer: JwtPayload = {
    sub: clientId,
    email: 'client@example.test',
    role: 'client',
  };
  const providerViewer: JwtPayload = {
    sub: providerId,
    email: 'provider@example.test',
    role: 'provider',
  };
  const outsiderViewer: JwtPayload = {
    sub: outsiderId,
    email: 'other@example.test',
    role: 'provider',
  };

  const makeConversation = (
    overrides: Partial<Conversation> = {},
  ): Conversation =>
    ({
      id: conversationId,
      offerId,
      postId,
      clientId,
      providerId,
      status: 'active',
      closedReason: null,
      lastActivityAt: new Date('2026-12-03T09:00:00.000Z'),
      lastMessagePreview: null,
      clientLastReadAt: null,
      providerLastReadAt: null,
      createdAt: new Date('2026-12-03T08:50:00.000Z'),
      closedAt: null,
      client: { id: clientId, fullName: 'Ali Client', avatarUrl: null },
      provider: { id: providerId, fullName: 'Sara Provider', avatarUrl: null },
      post: {
        id: postId,
        status: 'assigned',
        category: { id: 'cat-1', nameAr: 'غسيل سيارة', nameEn: 'Car Wash' },
      },
      ...overrides,
    }) as Conversation;

  const mockConvQb = {
    innerJoin: vi.fn().mockReturnThis(),
    addSelect: vi.fn().mockReturnThis(),
    setLock: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    getOne: vi.fn(),
    getMany: vi.fn(),
    getManyAndCount: vi.fn(),
  };

  const mockMsgQb = {
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    addSelect: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    getRawAndEntities: vi.fn(),
  };

  const mockConvRepo = {
    findOne: vi.fn(),
    findOneBy: vi.fn(),
    findOneByOrFail: vi.fn(),
    update: vi.fn(),
    query: vi.fn(),
    createQueryBuilder: vi.fn(() => mockConvQb),
  };

  const mockMsgRepo = {
    create: vi.fn((data: Partial<Message>) => data),
    save: vi.fn(),
    findOneByOrFail: vi.fn(),
    createQueryBuilder: vi.fn(() => mockMsgQb),
  };

  const mockManager = {
    query: vi.fn(),
    getRepository: vi.fn((entity: unknown) =>
      entity === Message ? mockMsgRepo : mockConvRepo,
    ),
  };

  const mockDataSource = {
    query: vi.fn(),
    transaction: vi.fn(
      async <T>(cb: (manager: typeof mockManager) => Promise<T>) =>
        cb(mockManager),
    ),
  };

  const mockGateway = {
    emitToUsers: vi.fn(),
    hasActiveSocket: vi.fn(),
    disconnectUser: vi.fn(),
  };

  const mockRedis = {
    status: 'ready',
    set: vi.fn(),
    del: vi.fn(),
  };

  const mockNotificationsQueue = {
    add: vi.fn(),
  };

  const mockUnreadNotificationsQueue = {
    add: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockRedis.status = 'ready';
    mockConvRepo.createQueryBuilder.mockReturnValue(mockConvQb);
    mockMsgRepo.createQueryBuilder.mockReturnValue(mockMsgQb);
    mockManager.getRepository.mockImplementation((entity: unknown) =>
      entity === Message ? mockMsgRepo : mockConvRepo,
    );

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        ChatService,
        { provide: getRepositoryToken(Conversation), useValue: mockConvRepo },
        { provide: getRepositoryToken(Message), useValue: mockMsgRepo },
        { provide: DataSource, useValue: mockDataSource },
        { provide: RealtimeGateway, useValue: mockGateway },
        { provide: REDIS, useValue: mockRedis },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: mockNotificationsQueue,
        },
        {
          provide: getQueueToken(CHAT_UNREAD_NOTIFICATIONS_QUEUE),
          useValue: mockUnreadNotificationsQueue,
        },
        {
          provide: chatConfig.KEY,
          useValue: { unreadNotifyDelayMs: 5000, cooldownSeconds: 300 },
        },
      ],
    }).compile();

    service = moduleRef.get(ChatService);
  });

  it('rejects non-participants with uniform 404 (anti-oracle) on getConversation and sendMessage', async () => {
    mockConvQb.getOne.mockResolvedValueOnce(makeConversation());
    await expect(
      service.getConversation(conversationId, outsiderViewer),
    ).rejects.toThrow(NotFoundException);

    mockConvQb.getOne.mockResolvedValueOnce(makeConversation());
    await expect(
      service.sendMessage(conversationId, outsiderViewer, { body: 'Hi' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects empty/whitespace message bodies and invalid cursors with 400', async () => {
    await expect(
      service.sendMessage(conversationId, clientViewer, { body: '   ' }),
    ).rejects.toThrow(BadRequestException);

    mockConvRepo.findOne.mockResolvedValueOnce(makeConversation());
    await expect(
      service.listMessages(conversationId, clientViewer, {
        limit: 20,
        cursor: 'not-valid',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects sending messages when conversation is closed (409) or user is suspended (403)', async () => {
    mockConvQb.getOne.mockResolvedValueOnce(
      makeConversation({ status: 'closed', closedReason: 'completed' }),
    );
    mockManager.query
      .mockResolvedValueOnce([
        { status: 'completed', category_name_en: 'Car Wash' },
      ])
      .mockResolvedValueOnce([
        {
          id: clientId,
          full_name: 'Ali',
          email: 'client@example.test',
          is_suspended: false,
        },
        {
          id: providerId,
          full_name: 'Sara',
          email: 'provider@example.test',
          is_suspended: false,
        },
      ]);

    await expect(
      service.sendMessage(conversationId, clientViewer, {
        body: 'Still there?',
      }),
    ).rejects.toThrow(ConflictException);

    mockConvQb.getOne.mockResolvedValueOnce(makeConversation());
    mockManager.query
      .mockResolvedValueOnce([
        { status: 'assigned', category_name_en: 'Car Wash' },
      ])
      .mockResolvedValueOnce([
        {
          id: clientId,
          full_name: 'Ali',
          email: 'client@example.test',
          is_suspended: true,
        },
        {
          id: providerId,
          full_name: 'Sara',
          email: 'provider@example.test',
          is_suspended: false,
        },
      ]);

    await expect(
      service.sendMessage(conversationId, clientViewer, { body: 'Hello' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('persists message, emits live event, and enqueues offline notification with cooldown', async () => {
    const createdAt = new Date('2026-12-03T09:05:00.000Z');
    const savedMsg = {
      id: '77777777-7777-4777-8777-777777777777',
      conversationId,
      senderId: clientId,
      body: 'I am outside gate 2',
      clientMessageId: null,
      createdAt,
    };

    mockConvQb.getOne.mockResolvedValueOnce(makeConversation());
    mockManager.query
      .mockResolvedValueOnce([
        { status: 'assigned', category_name_en: 'Car Wash' },
      ])
      .mockResolvedValueOnce([
        {
          id: clientId,
          full_name: 'Ali Client',
          email: 'client@example.test',
          is_suspended: false,
        },
        {
          id: providerId,
          full_name: 'Sara Provider',
          email: 'provider@example.test',
          is_suspended: false,
        },
      ]);
    mockMsgRepo.save.mockResolvedValueOnce(savedMsg);
    mockGateway.hasActiveSocket.mockResolvedValueOnce(false);
    mockRedis.set.mockResolvedValueOnce('OK');

    const result = await service.sendMessage(conversationId, clientViewer, {
      body: '  I am outside gate 2  ',
    });

    expect(result).toEqual({
      id: savedMsg.id,
      conversationId,
      senderId: clientId,
      body: 'I am outside gate 2',
      clientMessageId: null,
      createdAt: createdAt.toISOString(),
    });
    expect(mockConvRepo.update).toHaveBeenCalledWith(
      { id: conversationId },
      expect.objectContaining({
        lastActivityAt: createdAt,
        lastMessagePreview: 'I am outside gate 2',
        clientLastReadAt: createdAt,
      }),
    );
    expect(mockGateway.emitToUsers).toHaveBeenCalledWith(
      [clientId, providerId],
      REALTIME_EVENTS.CHAT_MESSAGE_NEW,
      result,
    );
    expect(mockRedis.set).toHaveBeenCalledWith(
      `chat:notify:${conversationId}:${providerId}`,
      '1',
      'EX',
      300,
      'NX',
    );
    expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
      'chat.message_received',
      expect.objectContaining({
        eventId: `chat-msg-${savedMsg.id}`,
        recipientUserId: providerId,
        senderName: 'Ali Client',
      }),
      { jobId: `notify-chat-msg-${savedMsg.id}` },
    );
  });

  it('handles duplicate clientMessageId idempotently without updating conversation or re-emitting', async () => {
    const clientMessageId = '88888888-8888-4888-8888-888888888888';
    const existingMsg = {
      id: '77777777-7777-4777-8777-777777777777',
      conversationId,
      senderId: providerId,
      body: 'Already stored',
      clientMessageId,
      createdAt: new Date('2026-12-03T09:05:00.000Z'),
    } as Message;

    mockConvQb.getOne.mockResolvedValueOnce(makeConversation());
    mockManager.query
      .mockResolvedValueOnce([
        { status: 'assigned', category_name_en: 'Car Wash' },
      ])
      .mockResolvedValueOnce([
        {
          id: clientId,
          full_name: 'Ali Client',
          email: 'client@example.test',
          is_suspended: false,
        },
        {
          id: providerId,
          full_name: 'Sara Provider',
          email: 'provider@example.test',
          is_suspended: false,
        },
      ])
      // ON CONFLICT DO NOTHING RETURNING * returns empty rows on duplicate retry
      .mockResolvedValueOnce([]);
    mockMsgRepo.findOneByOrFail.mockResolvedValueOnce(existingMsg);

    const result = await service.sendMessage(conversationId, providerViewer, {
      body: 'Already stored',
      clientMessageId,
    });

    expect(result.id).toBe(existingMsg.id);
    expect(mockConvRepo.update).not.toHaveBeenCalled();
    expect(mockGateway.emitToUsers).not.toHaveBeenCalled();
    expect(mockNotificationsQueue.add).not.toHaveBeenCalled();
  });

  it('batches unread counts in a single GROUP BY query when listing conversations', async () => {
    mockConvQb.getManyAndCount.mockResolvedValueOnce([[makeConversation()], 1]);
    mockConvRepo.query.mockResolvedValueOnce([
      { conversation_id: conversationId, unread_count: 3 },
    ]);

    const res = await service.listMyConversations(clientViewer, {
      page: 1,
      limit: 20,
    });

    expect(mockConvRepo.query).toHaveBeenCalledTimes(1);
    expect(res.data[0].unreadCount).toBe(3);
    expect(res.data[0].counterparty).toEqual({
      id: providerId,
      fullName: 'Sara Provider',
      avatarUrl: null,
    });
    expect(res.data[0].counterparty).not.toHaveProperty('phone');
    expect(res.data[0].counterparty).not.toHaveProperty('email');
  });

  it('schedules a delayed unread check instead of immediate notification when recipient has an active socket', async () => {
    const createdAt = new Date('2026-12-03T09:10:00.000Z');
    const savedMsg = {
      id: '99999999-9999-4999-8999-999999999999',
      conversationId,
      senderId: clientId,
      body: 'Are you still on the way?',
      clientMessageId: null,
      createdAt,
    };

    mockConvQb.getOne.mockResolvedValueOnce(makeConversation());
    mockManager.query
      .mockResolvedValueOnce([
        { status: 'assigned', category_name_en: 'Car Wash' },
      ])
      .mockResolvedValueOnce([
        {
          id: clientId,
          full_name: 'Ali Client',
          email: 'client@example.test',
          is_suspended: false,
        },
        {
          id: providerId,
          full_name: 'Sara Provider',
          email: 'provider@example.test',
          is_suspended: false,
        },
      ]);
    mockMsgRepo.save.mockResolvedValueOnce(savedMsg);
    mockGateway.hasActiveSocket.mockResolvedValueOnce(true);

    await service.sendMessage(conversationId, clientViewer, {
      body: 'Are you still on the way?',
    });

    expect(mockNotificationsQueue.add).not.toHaveBeenCalled();
    expect(mockRedis.set).not.toHaveBeenCalled();
    expect(mockUnreadNotificationsQueue.add).toHaveBeenCalledWith(
      'check-unread',
      {
        conversationId,
        messageId: savedMsg.id,
        recipientId: providerId,
      },
      {
        jobId: `chat-unread-${savedMsg.id}`,
        delay: 5000,
      },
    );
  });

  it('enqueues chat.message_received in notifyIfUnread only when the message is still unread and respects cooldown', async () => {
    const messageId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    // Already read -> skips notification without touching cooldown or queue
    mockDataSource.query.mockResolvedValueOnce([
      {
        message_id: messageId,
        post_id: postId,
        category_name_en: 'Car Wash',
        sender_name: 'Ali Client',
        sender_suspended: false,
        recipient_id: providerId,
        recipient_name: 'Sara Provider',
        recipient_email: 'provider@example.test',
        recipient_suspended: false,
        is_unread: false,
      },
    ]);
    await service.notifyIfUnread({
      conversationId,
      messageId,
      recipientId: providerId,
    });
    expect(mockRedis.set).not.toHaveBeenCalled();
    expect(mockNotificationsQueue.add).not.toHaveBeenCalled();

    // Still unread -> acquires cooldown and enqueues bell notification
    mockDataSource.query.mockResolvedValueOnce([
      {
        message_id: messageId,
        post_id: postId,
        category_name_en: 'Car Wash',
        sender_name: 'Ali Client',
        sender_suspended: false,
        recipient_id: providerId,
        recipient_name: 'Sara Provider',
        recipient_email: 'provider@example.test',
        recipient_suspended: false,
        is_unread: true,
      },
    ]);
    mockRedis.set.mockResolvedValueOnce('OK');

    await service.notifyIfUnread({
      conversationId,
      messageId,
      recipientId: providerId,
    });

    expect(mockRedis.set).toHaveBeenCalledWith(
      `chat:notify:${conversationId}:${providerId}`,
      '1',
      'EX',
      300,
      'NX',
    );
    expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
      'chat.message_received',
      expect.objectContaining({
        eventId: `chat-msg-${messageId}`,
        type: 'chat.message_received',
        recipientUserId: providerId,
        postId,
        conversationId,
        senderName: 'Ali Client',
        categoryName: 'Car Wash',
      }),
      { jobId: `notify-chat-msg-${messageId}` },
    );
  });

  it('clears the per-conversation notification cooldown when marking a conversation as read', async () => {
    mockConvRepo.findOne.mockResolvedValueOnce(makeConversation());
    mockConvRepo.update.mockResolvedValueOnce({ affected: 1 });
    mockRedis.del.mockResolvedValueOnce(1);

    const res = await service.markAsRead(conversationId, providerViewer);

    expect(res.conversationId).toBe(conversationId);
    expect(mockConvRepo.update).toHaveBeenCalledWith(
      { id: conversationId },
      { providerLastReadAt: expect.any(Date) },
    );
    expect(mockRedis.del).toHaveBeenCalledWith(
      `chat:notify:${conversationId}:${providerId}`,
    );
    expect(mockGateway.emitToUsers).toHaveBeenCalledWith(
      [clientId],
      REALTIME_EVENTS.CHAT_CONVERSATION_READ,
      expect.objectContaining({
        conversationId,
        readerId: providerId,
      }),
    );
  });
});
