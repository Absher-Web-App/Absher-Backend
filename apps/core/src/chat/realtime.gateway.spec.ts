import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Socket } from 'socket.io';
import { REALTIME_EVENTS, userRoom } from '@absher/contracts';
import { jwtConfig } from '../config/jwt.config.js';
import { UsersService } from '../users/users.service.js';
import { Conversation } from './entities/conversation.entity.js';
import { RealtimeGateway } from './realtime.gateway.js';

describe('RealtimeGateway', () => {
  let gateway: RealtimeGateway;

  const clientId = '11111111-1111-4111-8111-111111111111';
  const providerId = '22222222-2222-4222-8222-222222222222';
  const conversationId = '66666666-6666-4666-8666-666666666666';

  const mockJwtService = {
    verifyAsync: vi.fn(),
  };
  const mockUsersService = {
    findById: vi.fn(),
  };
  const mockConvRepo = {
    findOne: vi.fn(),
  };

  const makeSocket = (overrides: Partial<Socket> = {}): Socket =>
    ({
      handshake: { auth: {}, headers: {} },
      data: {},
      join: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn(),
      ...overrides,
    }) as unknown as Socket;

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        { provide: JwtService, useValue: mockJwtService },
        {
          provide: jwtConfig.KEY,
          useValue: { secret: 'secret', expiresIn: '15m' },
        },
        { provide: UsersService, useValue: mockUsersService },
        { provide: getRepositoryToken(Conversation), useValue: mockConvRepo },
      ],
    }).compile();

    gateway = moduleRef.get(RealtimeGateway);
    const emitMock = vi.fn();
    gateway.server = {
      to: vi.fn(() => ({ emit: emitMock })),
      in: vi.fn(() => ({ fetchSockets: vi.fn().mockResolvedValue([]) })),
    } as never;
  });

  it('disconnects sockets missing a Bearer token or carrying an invalid/suspended token', async () => {
    const noTokenSocket = makeSocket();
    await gateway.handleConnection(noTokenSocket);
    expect(noTokenSocket.disconnect).toHaveBeenCalledWith(true);

    const suspendedSocket = makeSocket({
      handshake: { auth: { token: 'valid.jwt' }, headers: {} } as never,
    });
    mockJwtService.verifyAsync.mockResolvedValueOnce({
      sub: clientId,
      email: 'client@example.test',
      role: 'client',
    });
    mockUsersService.findById.mockResolvedValueOnce({
      id: clientId,
      isSuspended: true,
    });

    await gateway.handleConnection(suspendedSocket);
    expect(suspendedSocket.disconnect).toHaveBeenCalledWith(true);
    expect(suspendedSocket.join).not.toHaveBeenCalled();
  });

  it('joins user room on valid JWT handshake', async () => {
    const socket = makeSocket({
      handshake: { auth: { token: 'valid.jwt' }, headers: {} } as never,
    });
    mockJwtService.verifyAsync.mockResolvedValueOnce({
      sub: clientId,
      email: 'client@example.test',
      role: 'client',
      exp: Math.floor(Date.now() / 1000) + 900,
    });
    mockUsersService.findById.mockResolvedValueOnce({
      id: clientId,
      isSuspended: false,
    });

    await gateway.handleConnection(socket);

    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(socket.join).toHaveBeenCalledWith(userRoom(clientId));
  });

  it('disconnects expired sockets on chat:typing and forwards valid typing to counterparty', async () => {
    const expiredSocket = makeSocket({
      data: {
        user: {
          sub: clientId,
          email: 'c@example.test',
          role: 'client',
          exp: Math.floor(Date.now() / 1000) - 10,
        },
      },
    });
    await gateway.handleTyping(expiredSocket, {
      conversationId,
      isTyping: true,
    });
    expect(expiredSocket.disconnect).toHaveBeenCalledWith(true);

    const activeSocket = makeSocket({
      data: {
        user: {
          sub: clientId,
          email: 'c@example.test',
          role: 'client',
          exp: Math.floor(Date.now() / 1000) + 300,
        },
      },
    });
    mockConvRepo.findOne.mockResolvedValueOnce({
      id: conversationId,
      clientId,
      providerId,
      status: 'active',
    });

    await gateway.handleTyping(activeSocket, {
      conversationId,
      isTyping: true,
    });

    expect(gateway.server!.to).toHaveBeenCalledWith([userRoom(providerId)]);
    const toResult = (gateway.server!.to as ReturnType<typeof vi.fn>).mock
      .results[0].value;
    expect(toResult.emit).toHaveBeenCalledWith(REALTIME_EVENTS.CHAT_TYPING, {
      conversationId,
      userId: clientId,
      isTyping: true,
    });
  });
});
