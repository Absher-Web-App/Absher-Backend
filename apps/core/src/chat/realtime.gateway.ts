import { Inject, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import type { Server, Socket } from 'socket.io';
import type { Repository } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import {
  REALTIME_EVENTS,
  REALTIME_NAMESPACE,
  userRoom,
} from '@absher/contracts';
import { jwtConfig } from '../config/jwt.config.js';
import { UsersService } from '../users/users.service.js';
import { Conversation } from './entities/conversation.entity.js';

interface SocketJwtPayload extends JwtPayload {
  exp?: number;
}

interface AuthenticatedSocketData {
  user?: SocketJwtPayload;
  lastTypingAt?: number;
}

interface TypingEventPayload {
  conversationId?: unknown;
  isTyping?: unknown;
}

const TYPING_COOLDOWN_MS = 400;

@WebSocketGateway({ namespace: REALTIME_NAMESPACE })
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server?: Server;

  constructor(
    private readonly jwtService: JwtService,
    @Inject(jwtConfig.KEY)
    private readonly jwtCfg: ConfigType<typeof jwtConfig>,
    private readonly usersService: UsersService,
    @InjectRepository(Conversation)
    private readonly conversationsRepo: Repository<Conversation>,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const token = this.extractBearerToken(client);
    if (!token) {
      client.disconnect(true);
      return;
    }

    try {
      const payload = await this.jwtService.verifyAsync<SocketJwtPayload>(
        token,
        { secret: this.jwtCfg.secret },
      );
      if (!payload?.sub || !isUUID(payload.sub)) {
        client.disconnect(true);
        return;
      }

      const user = await this.usersService.findById(payload.sub);
      if (!user || user.isSuspended) {
        client.disconnect(true);
        return;
      }

      const data = client.data as AuthenticatedSocketData;
      data.user = {
        sub: payload.sub,
        email: payload.email,
        role: payload.role,
        exp: payload.exp,
      };
      await client.join(userRoom(payload.sub));
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(_client: Socket): void {
    // Rooms are cleaned up automatically by Socket.IO on disconnect.
  }

  @SubscribeMessage(REALTIME_EVENTS.CHAT_TYPING)
  async handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: TypingEventPayload,
  ): Promise<void> {
    const data = client.data as AuthenticatedSocketData;
    const user = data.user;
    if (!user) {
      client.disconnect(true);
      return;
    }

    if (typeof user.exp === 'number' && user.exp * 1000 <= Date.now()) {
      client.disconnect(true);
      return;
    }

    if (
      !payload ||
      typeof payload.conversationId !== 'string' ||
      !isUUID(payload.conversationId) ||
      typeof payload.isTyping !== 'boolean'
    ) {
      return;
    }

    const now = Date.now();
    if (data.lastTypingAt && now - data.lastTypingAt < TYPING_COOLDOWN_MS) {
      return;
    }
    data.lastTypingAt = now;

    const conversation = await this.conversationsRepo.findOne({
      where: { id: payload.conversationId },
      select: { id: true, clientId: true, providerId: true, status: true },
    });
    if (
      !conversation ||
      conversation.status !== 'active' ||
      (conversation.clientId !== user.sub &&
        conversation.providerId !== user.sub)
    ) {
      return;
    }

    const recipientId =
      conversation.clientId === user.sub
        ? conversation.providerId
        : conversation.clientId;

    this.emitToUsers([recipientId], REALTIME_EVENTS.CHAT_TYPING, {
      conversationId: conversation.id,
      userId: user.sub,
      isTyping: payload.isTyping,
    });
  }

  emitToUsers(userIds: string[], event: string, payload: unknown): void {
    if (!this.server || userIds.length === 0) return;
    const rooms = Array.from(new Set(userIds)).map((id) => userRoom(id));
    this.server.to(rooms).emit(event, payload);
  }

  async hasActiveSocket(userId: string): Promise<boolean> {
    if (!this.server) return false;
    try {
      const sockets = await this.server.in(userRoom(userId)).fetchSockets();
      return sockets.length > 0;
    } catch (error) {
      this.logger.warn(
        `Failed to inspect socket occupancy for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  async disconnectUser(userId: string): Promise<void> {
    if (!this.server) return;
    try {
      const sockets = await this.server.in(userRoom(userId)).fetchSockets();
      for (const socket of sockets) {
        socket.disconnect(true);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to disconnect sockets for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private extractBearerToken(client: Socket): string | null {
    const authToken = (client.handshake.auth as { token?: unknown } | undefined)
      ?.token;
    if (typeof authToken === 'string' && authToken.trim().length > 0) {
      const trimmed = authToken.trim();
      return trimmed.startsWith('Bearer ')
        ? trimmed.slice(7).trim() || null
        : trimmed;
    }

    const header = client.handshake.headers?.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice(7).trim() || null;
    }

    return null;
  }
}
