import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import type { ChatUnreadCheckJob } from '@absher/contracts';
import { ChatUnreadProcessor } from './chat-unread.processor.js';
import { ChatService } from './chat.service.js';

describe('ChatUnreadProcessor', () => {
  let processor: ChatUnreadProcessor;
  const mockChatService = {
    notifyIfUnread: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        ChatUnreadProcessor,
        { provide: ChatService, useValue: mockChatService },
      ],
    }).compile();

    processor = moduleRef.get(ChatUnreadProcessor);
  });

  it('delegates unread checks to ChatService.notifyIfUnread', async () => {
    const data: ChatUnreadCheckJob = {
      conversationId: 'conv-1',
      messageId: 'msg-1',
      recipientId: 'user-1',
    };
    mockChatService.notifyIfUnread.mockResolvedValueOnce(undefined);

    await processor.process({
      id: 'chat-unread-msg-1',
      attemptsMade: 0,
      data,
    } as Job<ChatUnreadCheckJob>);

    expect(mockChatService.notifyIfUnread).toHaveBeenCalledWith(data);
  });

  it('re-throws transient errors so BullMQ schedules a retry', async () => {
    const err = new Error('Temporary DB error');
    mockChatService.notifyIfUnread.mockRejectedValueOnce(err);

    await expect(
      processor.process({
        id: 'chat-unread-msg-1',
        attemptsMade: 0,
        data: {
          conversationId: 'conv-1',
          messageId: 'msg-1',
          recipientId: 'user-1',
        },
      } as Job<ChatUnreadCheckJob>),
    ).rejects.toBe(err);
  });
});
