import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import type { Redis } from 'ioredis';
import { DataSource, type EntityManager, type Repository } from 'typeorm';
import { type JwtPayload, REDIS } from '@absher/common';
import {
  CHAT_UNREAD_NOTIFICATIONS_QUEUE,
  type ChatUnreadCheckJob,
  type ConversationClosedReason,
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  type PostStatus,
  REALTIME_EVENTS,
} from '@absher/contracts';
import {
  CHAT_NOTIFY_COOLDOWN_SECONDS,
  chatConfig,
  DEFAULT_CHAT_UNREAD_NOTIFY_DELAY_MS,
} from '../config/chat.config.js';
import type { User } from '../users/entities/user.entity.js';
import type {
  ConversationSummaryDto,
  CursorMessagesDto,
  ListConversationsQueryDto,
  ListMessagesQueryDto,
  MarkReadResponseDto,
  MessageResponseDto,
  PaginatedConversationsDto,
  SendMessageDto,
} from './chat.dto.js';
import { Conversation } from './entities/conversation.entity.js';
import { Message } from './entities/message.entity.js';
import { RealtimeGateway } from './realtime.gateway.js';

const ACTIVE_CHAT_POST_STATUSES = new Set<PostStatus>([
  'assigned',
  'on_the_way',
  'in_progress',
]);

const PREVIEW_MAX_LENGTH = 120;

export interface OpenConversationInput {
  offerId: string;
  postId: string;
  clientId: string;
  providerId: string;
}

interface RawInsertedMessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  client_message_id: string | null;
  created_at: Date | string;
}

interface RawPostStateRow {
  status: PostStatus;
  category_name_en: string | null;
}

interface RawUserStateRow {
  id: string;
  full_name: string;
  email: string;
  is_suspended: boolean;
}

interface RawUnreadCheckRow {
  message_id: string;
  post_id: string;
  category_name_en: string | null;
  sender_name: string;
  sender_suspended: boolean;
  recipient_id: string;
  recipient_name: string;
  recipient_email: string;
  recipient_suspended: boolean;
  is_unread: boolean;
}

interface ChatNotificationInput {
  conversationId: string;
  messageId: string;
  postId: string;
  categoryName?: string;
  senderName: string;
  recipient: RawUserStateRow;
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly unreadNotifyDelayMs: number;
  private readonly cooldownSeconds: number;

  constructor(
    @InjectRepository(Conversation)
    private readonly conversationsRepo: Repository<Conversation>,
    @InjectRepository(Message)
    private readonly messagesRepo: Repository<Message>,
    private readonly dataSource: DataSource,
    private readonly gateway: RealtimeGateway,
    @Inject(REDIS)
    private readonly redis: Redis,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
    @InjectQueue(CHAT_UNREAD_NOTIFICATIONS_QUEUE)
    private readonly unreadNotificationsQueue: Queue<ChatUnreadCheckJob>,
    @Optional()
    @Inject(chatConfig.KEY)
    cfg?: ConfigType<typeof chatConfig>,
  ) {
    this.unreadNotifyDelayMs =
      cfg?.unreadNotifyDelayMs ?? DEFAULT_CHAT_UNREAD_NOTIFY_DELAY_MS;
    this.cooldownSeconds = cfg?.cooldownSeconds ?? CHAT_NOTIFY_COOLDOWN_SECONDS;
  }

  async openForOffer(
    manager: EntityManager,
    input: OpenConversationInput,
  ): Promise<Conversation> {
    await manager.query(
      `INSERT INTO conversations (offer_id, post_id, client_id, provider_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (offer_id) DO NOTHING`,
      [input.offerId, input.postId, input.clientId, input.providerId],
    );
    const conversation = await manager
      .getRepository(Conversation)
      .findOneByOrFail({ offerId: input.offerId });
    return conversation;
  }

  notifyConversationOpened(conversation: Conversation): void {
    this.gateway.emitToUsers(
      [conversation.clientId, conversation.providerId],
      REALTIME_EVENTS.CHAT_CONVERSATION_OPENED,
      {
        conversationId: conversation.id,
        offerId: conversation.offerId,
        postId: conversation.postId,
        clientId: conversation.clientId,
        providerId: conversation.providerId,
        status: conversation.status,
        createdAt: conversation.createdAt.toISOString(),
      },
    );
  }

  async closeForOffer(
    manager: EntityManager,
    offerId: string,
    reason: ConversationClosedReason,
  ): Promise<Conversation | null> {
    const repo = manager.getRepository(Conversation);
    const existing = await repo.findOneBy({ offerId });
    if (!existing) {
      return null;
    }
    if (existing.status === 'closed') {
      return existing;
    }

    const closedAt = new Date();
    await repo.update(
      { id: existing.id, status: 'active' },
      { status: 'closed', closedReason: reason, closedAt },
    );

    return repo.findOneBy({ id: existing.id });
  }

  notifyConversationClosed(conversation: Conversation | null): void {
    if (!conversation) return;
    this.gateway.emitToUsers(
      [conversation.clientId, conversation.providerId],
      REALTIME_EVENTS.CHAT_CONVERSATION_CLOSED,
      {
        conversationId: conversation.id,
        offerId: conversation.offerId,
        postId: conversation.postId,
        status: conversation.status,
        closedReason: conversation.closedReason,
        closedAt: conversation.closedAt?.toISOString() ?? null,
      },
    );
  }

  async disconnectUser(userId: string): Promise<void> {
    await this.gateway.disconnectUser(userId);
  }

  async listMyConversations(
    viewer: JwtPayload,
    query: ListConversationsQueryDto,
  ): Promise<PaginatedConversationsDto> {
    const qb = this.buildConversationQuery().where(
      '(c.client_id = :viewerId OR c.provider_id = :viewerId)',
      {
        viewerId: viewer.sub,
      },
    );

    if (query.status) {
      qb.andWhere('c.status = :status', { status: query.status });
    }

    const [rows, total] = await qb
      .orderBy('c.last_activity_at', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();

    const unreadCounts = await this.getUnreadCounts(
      rows.map((row) => row.id),
      viewer.sub,
    );

    return {
      data: rows.map((row) =>
        this.toConversationSummaryDto(
          row,
          viewer.sub,
          unreadCounts.get(row.id) ?? 0,
        ),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getConversationByPost(
    postId: string,
    viewer: JwtPayload,
  ): Promise<ConversationSummaryDto> {
    const rows = await this.buildConversationQuery()
      .where('c.post_id = :postId', { postId })
      .andWhere('(c.client_id = :viewerId OR c.provider_id = :viewerId)', {
        viewerId: viewer.sub,
      })
      .orderBy('c.created_at', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .take(1)
      .getMany();

    const conversation = rows[0];
    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    const unreadCounts = await this.getUnreadCounts(
      [conversation.id],
      viewer.sub,
    );

    return this.toConversationSummaryDto(
      conversation,
      viewer.sub,
      unreadCounts.get(conversation.id) ?? 0,
    );
  }

  async getConversation(
    conversationId: string,
    viewer: JwtPayload,
  ): Promise<ConversationSummaryDto> {
    const conversation = await this.buildConversationQuery()
      .where('c.id = :conversationId', { conversationId })
      .getOne();

    if (
      !conversation ||
      (conversation.clientId !== viewer.sub &&
        conversation.providerId !== viewer.sub)
    ) {
      throw new NotFoundException('Conversation not found');
    }

    const unreadCounts = await this.getUnreadCounts(
      [conversation.id],
      viewer.sub,
    );

    return this.toConversationSummaryDto(
      conversation,
      viewer.sub,
      unreadCounts.get(conversation.id) ?? 0,
    );
  }

  async listMessages(
    conversationId: string,
    viewer: JwtPayload,
    query: ListMessagesQueryDto,
  ): Promise<CursorMessagesDto> {
    const conversation = await this.conversationsRepo.findOne({
      where: { id: conversationId },
      select: { id: true, clientId: true, providerId: true },
    });

    if (
      !conversation ||
      (viewer.role !== 'admin' &&
        conversation.clientId !== viewer.sub &&
        conversation.providerId !== viewer.sub)
    ) {
      throw new NotFoundException('Conversation not found');
    }

    const qb = this.messagesRepo
      .createQueryBuilder('msg')
      .where('msg.conversation_id = :conversationId', { conversationId });

    if (query.cursor !== undefined) {
      const parsed = this.parseMessageCursor(query.cursor);
      qb.andWhere(
        '(msg.created_at < :cursorCreatedAt OR (msg.created_at = :cursorCreatedAt AND msg.id < :cursorId))',
        {
          cursorCreatedAt: parsed.createdAt,
          cursorId: parsed.id,
        },
      );
    }

    const { entities, raw } = await qb
      .addSelect(
        `to_char(msg.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        'cursor_created',
      )
      .orderBy('msg.created_at', 'DESC')
      .addOrderBy('msg.id', 'DESC')
      .limit(query.limit + 1)
      .getRawAndEntities<{ cursor_created: string }>();

    const hasMore = entities.length > query.limit;
    const pageRows = entities.slice(0, query.limit);
    const last = pageRows.at(-1);

    const nextCursor =
      hasMore && last
        ? Buffer.from(
            `${raw[query.limit - 1].cursor_created}|${last.id}`,
          ).toString('base64url')
        : null;

    return {
      data: pageRows.map((msg) => this.toMessageResponseDto(msg)),
      nextCursor,
      hasMore,
    };
  }

  async sendMessage(
    conversationId: string,
    viewer: JwtPayload,
    dto: SendMessageDto,
  ): Promise<MessageResponseDto> {
    const trimmedBody = dto.body.trim();
    if (!trimmedBody) {
      throw new BadRequestException('Message body must not be empty');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const conversation = await manager
        .getRepository(Conversation)
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.id = :conversationId', { conversationId })
        .getOne();

      // Anti-oracle: always verify participation before status or suspension checks.
      if (
        !conversation ||
        (conversation.clientId !== viewer.sub &&
          conversation.providerId !== viewer.sub)
      ) {
        throw new NotFoundException('Conversation not found');
      }

      const [postRows, userRows] = await Promise.all([
        manager.query<RawPostStateRow[]>(
          `SELECT jp.status, sc.name_en AS category_name_en
           FROM job_posts jp
           LEFT JOIN service_categories sc ON sc.id = jp.category_id
           WHERE jp.id = $1`,
          [conversation.postId],
        ),
        manager.query<RawUserStateRow[]>(
          `SELECT id, full_name, email, is_suspended
           FROM users
           WHERE id IN ($1, $2)`,
          [conversation.clientId, conversation.providerId],
        ),
      ]);

      const post = postRows[0];
      const sender = userRows.find((u) => u.id === viewer.sub);
      const recipientId =
        conversation.clientId === viewer.sub
          ? conversation.providerId
          : conversation.clientId;
      const recipient = userRows.find((u) => u.id === recipientId);

      if (!sender || sender.is_suspended) {
        throw new ForbiddenException('Account is suspended');
      }
      if (!recipient || recipient.is_suspended) {
        throw new ForbiddenException(
          'Cannot send messages while counterparty account is suspended',
        );
      }

      if (
        conversation.status !== 'active' ||
        !post ||
        !ACTIVE_CHAT_POST_STATUSES.has(post.status)
      ) {
        throw new ConflictException('Conversation is closed');
      }

      let message: Message;
      let deduplicated = false;

      if (dto.clientMessageId) {
        const insertedRows = await manager.query<RawInsertedMessageRow[]>(
          `INSERT INTO messages (conversation_id, sender_id, body, client_message_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (conversation_id, sender_id, client_message_id)
           WHERE client_message_id IS NOT NULL
           DO NOTHING
           RETURNING id, conversation_id, sender_id, body, client_message_id, created_at`,
          [conversation.id, viewer.sub, trimmedBody, dto.clientMessageId],
        );

        if (insertedRows.length === 0) {
          const existing = await manager
            .getRepository(Message)
            .findOneByOrFail({
              conversationId: conversation.id,
              senderId: viewer.sub,
              clientMessageId: dto.clientMessageId,
            });
          message = existing;
          deduplicated = true;
        } else {
          message = this.mapRawMessage(insertedRows[0]);
        }
      } else {
        const messageRepo = manager.getRepository(Message);
        message = await messageRepo.save(
          messageRepo.create({
            conversationId: conversation.id,
            senderId: viewer.sub,
            body: trimmedBody,
            clientMessageId: null,
          }),
        );
      }

      if (!deduplicated) {
        const preview = this.buildPreview(trimmedBody);
        const readColumn =
          conversation.clientId === viewer.sub
            ? { clientLastReadAt: message.createdAt }
            : { providerLastReadAt: message.createdAt };

        await manager.getRepository(Conversation).update(
          { id: conversation.id },
          {
            lastActivityAt: message.createdAt,
            lastMessagePreview: preview,
            ...readColumn,
          },
        );
      }

      return {
        message,
        deduplicated,
        clientId: conversation.clientId,
        providerId: conversation.providerId,
        postId: conversation.postId,
        categoryName: post.category_name_en ?? undefined,
        senderName: sender.full_name,
        recipient,
      };
    });

    const response = this.toMessageResponseDto(result.message);

    if (!result.deduplicated) {
      this.gateway.emitToUsers(
        [result.clientId, result.providerId],
        REALTIME_EVENTS.CHAT_MESSAGE_NEW,
        response,
      );

      await this.maybeNotifyUnreadRecipient({
        conversationId,
        messageId: result.message.id,
        postId: result.postId,
        categoryName: result.categoryName,
        senderName: result.senderName,
        recipient: result.recipient,
      });
    }

    return response;
  }

  async markAsRead(
    conversationId: string,
    viewer: JwtPayload,
  ): Promise<MarkReadResponseDto> {
    const conversation = await this.conversationsRepo.findOne({
      where: { id: conversationId },
      select: { id: true, clientId: true, providerId: true },
    });

    if (
      !conversation ||
      (conversation.clientId !== viewer.sub &&
        conversation.providerId !== viewer.sub)
    ) {
      throw new NotFoundException('Conversation not found');
    }

    const readAt = new Date();
    const isClient = conversation.clientId === viewer.sub;
    await this.conversationsRepo.update(
      { id: conversation.id },
      isClient ? { clientLastReadAt: readAt } : { providerLastReadAt: readAt },
    );

    if (this.redis.status === 'ready') {
      try {
        await this.redis.del(
          this.notifyCooldownKey(conversation.id, viewer.sub),
        );
      } catch (error) {
        this.logger.warn(
          `Failed to clear chat notification cooldown for conversation ${conversation.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const readAtIso = readAt.toISOString();
    const counterpartyId = isClient
      ? conversation.providerId
      : conversation.clientId;

    this.gateway.emitToUsers(
      [counterpartyId],
      REALTIME_EVENTS.CHAT_CONVERSATION_READ,
      {
        conversationId: conversation.id,
        readerId: viewer.sub,
        readAt: readAtIso,
      },
    );

    return {
      conversationId: conversation.id,
      readAt: readAtIso,
    };
  }

  async listConversationsForAdmin(
    postId: string,
  ): Promise<ConversationSummaryDto[]> {
    const rows = await this.buildConversationQuery()
      .where('c.post_id = :postId', { postId })
      .orderBy('c.created_at', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .getMany();

    return rows.map((row) =>
      this.toConversationSummaryDto(row, row.clientId, 0),
    );
  }

  private buildConversationQuery() {
    return this.conversationsRepo
      .createQueryBuilder('c')
      .innerJoin('c.client', 'client')
      .addSelect(['client.id', 'client.fullName', 'client.avatarUrl'])
      .innerJoin('c.provider', 'provider')
      .addSelect(['provider.id', 'provider.fullName', 'provider.avatarUrl'])
      .innerJoin('c.post', 'post')
      .addSelect(['post.id', 'post.status'])
      .innerJoin('post.category', 'category')
      .addSelect(['category.id', 'category.nameAr', 'category.nameEn']);
  }

  private async getUnreadCounts(
    conversationIds: string[],
    viewerId: string,
  ): Promise<Map<string, number>> {
    if (conversationIds.length === 0) {
      return new Map();
    }

    const rows = await this.conversationsRepo.query<
      { conversation_id: string; unread_count: number }[]
    >(
      `SELECT
         m.conversation_id,
         COUNT(*)::int AS unread_count
       FROM messages m
       INNER JOIN conversations c ON c.id = m.conversation_id
       WHERE m.conversation_id = ANY($1)
         AND m.sender_id <> $2
         AND m.created_at > COALESCE(
           CASE
             WHEN c.client_id = $2 THEN c.client_last_read_at
             ELSE c.provider_last_read_at
           END,
           '-infinity'::timestamptz
         )
       GROUP BY m.conversation_id`,
      [conversationIds, viewerId],
    );

    return new Map(
      rows.map((row) => [row.conversation_id, Number(row.unread_count)]),
    );
  }

  /**
   * Called by the delayed unread-message worker to notify an online recipient
   * if they still have not read the message after the grace period.
   */
  async notifyIfUnread(input: ChatUnreadCheckJob): Promise<void> {
    const rows = await this.dataSource.query<RawUnreadCheckRow[]>(
      `SELECT
         m.id AS message_id,
         c.post_id,
         sc.name_en AS category_name_en,
         sender.full_name AS sender_name,
         sender.is_suspended AS sender_suspended,
         recipient.id AS recipient_id,
         recipient.full_name AS recipient_name,
         recipient.email AS recipient_email,
         recipient.is_suspended AS recipient_suspended,
         (m.created_at > COALESCE(
           CASE
             WHEN c.client_id = $3 THEN c.client_last_read_at
             ELSE c.provider_last_read_at
           END,
           '-infinity'::timestamptz
         )) AS is_unread
       FROM messages m
       INNER JOIN conversations c ON c.id = m.conversation_id
       INNER JOIN users sender ON sender.id = m.sender_id
       INNER JOIN users recipient ON recipient.id = $3
       LEFT JOIN job_posts jp ON jp.id = c.post_id
       LEFT JOIN service_categories sc ON sc.id = jp.category_id
       WHERE m.id = $1
         AND c.id = $2
         AND m.sender_id <> $3
         AND ($3 = c.client_id OR $3 = c.provider_id)`,
      [input.messageId, input.conversationId, input.recipientId],
    );

    const row = rows[0];
    if (
      !row ||
      row.sender_suspended ||
      row.recipient_suspended ||
      !row.is_unread
    ) {
      return;
    }

    await this.enqueueChatNotification({
      conversationId: input.conversationId,
      messageId: row.message_id,
      postId: row.post_id,
      categoryName: row.category_name_en ?? undefined,
      senderName: row.sender_name,
      recipient: {
        id: row.recipient_id,
        full_name: row.recipient_name,
        email: row.recipient_email,
        is_suspended: row.recipient_suspended,
      },
    });
  }

  private async maybeNotifyUnreadRecipient(
    input: ChatNotificationInput,
  ): Promise<void> {
    try {
      const online = await this.gateway.hasActiveSocket(input.recipient.id);
      if (!online) {
        await this.enqueueChatNotification(input);
        return;
      }

      // Online recipients may be on another page or have the tab hidden.
      // Schedule a short delayed check so active readers auto-marking read
      // are not spammed, while unread messages still trigger a bell alert.
      await this.unreadNotificationsQueue.add(
        'check-unread',
        {
          conversationId: input.conversationId,
          messageId: input.messageId,
          recipientId: input.recipient.id,
        },
        {
          jobId: `chat-unread-${input.messageId}`,
          delay: this.unreadNotifyDelayMs,
        },
      );
    } catch (error) {
      this.logger.warn(
        `Failed to schedule chat notification for conversation ${input.conversationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async enqueueChatNotification(
    input: ChatNotificationInput,
  ): Promise<void> {
    if (this.redis.status === 'ready') {
      const cooldownKey = this.notifyCooldownKey(
        input.conversationId,
        input.recipient.id,
      );
      const acquired = await this.redis.set(
        cooldownKey,
        '1',
        'EX',
        this.cooldownSeconds,
        'NX',
      );
      if (acquired !== 'OK') {
        return;
      }
    }

    const eventId = `chat-msg-${input.messageId}`;
    await this.notificationsQueue.add(
      'chat.message_received',
      {
        eventId,
        type: 'chat.message_received',
        recipientUserId: input.recipient.id,
        recipientEmail: input.recipient.email,
        recipientName: input.recipient.full_name,
        postId: input.postId,
        conversationId: input.conversationId,
        senderName: input.senderName,
        categoryName: input.categoryName,
      },
      { jobId: `notify-${eventId}` },
    );
  }

  private notifyCooldownKey(
    conversationId: string,
    recipientId: string,
  ): string {
    return `chat:notify:${conversationId}:${recipientId}`;
  }

  private parseMessageCursor(cursor: string): {
    createdAt: string;
    id: string;
  } {
    const [createdAt, id, ...rest] = Buffer.from(cursor, 'base64url')
      .toString()
      .split('|');

    const validTimestamp =
      typeof createdAt === 'string' &&
      /^[0-9]{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(createdAt) &&
      !createdAt.startsWith('0000-') &&
      Number.isFinite(Date.parse(createdAt)) &&
      new Date(createdAt).toISOString() === `${createdAt.slice(0, 23)}Z`;

    if (!validTimestamp || !id || !isUUID(id) || rest.length > 0) {
      throw new BadRequestException('Invalid message cursor');
    }

    return { createdAt, id };
  }

  private buildPreview(body: string): string {
    const normalized = body.replace(/\s+/g, ' ').trim();
    if (normalized.length <= PREVIEW_MAX_LENGTH) {
      return normalized;
    }
    return `${normalized.slice(0, PREVIEW_MAX_LENGTH - 1)}…`;
  }

  private mapRawMessage(row: RawInsertedMessageRow): Message {
    const msg = new Message();
    msg.id = row.id;
    msg.conversationId = row.conversation_id;
    msg.senderId = row.sender_id;
    msg.body = row.body;
    msg.clientMessageId = row.client_message_id;
    msg.createdAt =
      row.created_at instanceof Date
        ? row.created_at
        : new Date(row.created_at);
    return msg;
  }

  private toConversationSummaryDto(
    row: Conversation,
    viewerId: string,
    unreadCount: number,
  ): ConversationSummaryDto {
    const counterpartyUser: Pick<User, 'id' | 'fullName' | 'avatarUrl'> =
      row.clientId === viewerId ? row.provider : row.client;

    return {
      id: row.id,
      offerId: row.offerId,
      postId: row.postId,
      clientId: row.clientId,
      providerId: row.providerId,
      status: row.status,
      closedReason: row.closedReason,
      counterparty: {
        id: counterpartyUser.id,
        fullName: counterpartyUser.fullName,
        avatarUrl: counterpartyUser.avatarUrl,
      },
      post: {
        id: row.post.id,
        status: row.post.status,
        categoryNameAr: row.post.category.nameAr,
        categoryNameEn: row.post.category.nameEn,
      },
      lastMessagePreview: row.lastMessagePreview,
      lastActivityAt: row.lastActivityAt.toISOString(),
      unreadCount,
      clientLastReadAt: row.clientLastReadAt?.toISOString() ?? null,
      providerLastReadAt: row.providerLastReadAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
    };
  }

  private toMessageResponseDto(msg: Message): MessageResponseDto {
    return {
      id: msg.id,
      conversationId: msg.conversationId,
      senderId: msg.senderId,
      body: msg.body,
      clientMessageId: msg.clientMessageId,
      createdAt: msg.createdAt.toISOString(),
    };
  }
}
