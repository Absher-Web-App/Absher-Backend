import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import type { NotificationJob } from '@absher/contracts';
import { MailerService } from './mailer.service.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';
import { RealtimeEmitterService } from './realtime-emitter.service.js';

const payload: NotificationJob = {
  eventId: 'test-event',
  type: 'offer.created',
  recipientUserId: 'test-user',
  recipientEmail: 'person@example.com',
  recipientName: 'Test Person',
  amount: 65,
};

function makeRecordedRow(data: NotificationJob) {
  return {
    id: 'notif-1',
    eventId: data.eventId,
    userId: data.recipientUserId ?? 'test-user',
    type: data.type,
    title: 'New offer received',
    body: 'You received a new offer of 65 SYP on your request.',
    postId: data.postId ?? null,
    isRead: false,
    readAt: null,
    createdAt: new Date('2026-12-03T09:00:00.000Z'),
  };
}

function mocks() {
  return {
    record: vi
      .fn<NotificationsService['record']>()
      .mockResolvedValue(makeRecordedRow(payload)),
    send: vi.fn<MailerService['send']>().mockResolvedValue(),
    emitNotification: vi.fn<RealtimeEmitterService['emitNotification']>(),
  };
}

const job = (data: NotificationJob) =>
  ({ id: 'test-job', attemptsMade: 0, data }) as Job<NotificationJob>;

describe('NotificationsProcessor', () => {
  let moduleRef: TestingModule;
  let processor: NotificationsProcessor;
  let record: ReturnType<typeof mocks>['record'];
  let send: ReturnType<typeof mocks>['send'];
  let emitNotification: ReturnType<typeof mocks>['emitNotification'];

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ record, send, emitNotification } = mocks());
    moduleRef = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: NotificationsService, useValue: { record } },
        { provide: MailerService, useValue: { send } },
        { provide: RealtimeEmitterService, useValue: { emitNotification } },
      ],
    }).compile();
    processor = moduleRef.get(NotificationsProcessor);
  });

  afterEach(async () => moduleRef.close());
  it('persists the notification before sending email, emits once on insert, and skips duplicate emit on retry', async () => {
    const error = new Error('Temporary SMTP failure');
    send.mockRejectedValueOnce(error);
    await expect(processor.process(job(payload))).rejects.toBe(error);
    expect(record).toHaveBeenCalledBefore(send);
    expect(emitNotification).toHaveBeenCalledTimes(1);
    expect(emitNotification).toHaveBeenCalledWith(
      'test-user',
      expect.objectContaining({
        id: 'notif-1',
        type: 'offer.created',
        isRead: false,
      }),
    );

    record.mockResolvedValueOnce(null);
    await processor.process(job(payload));
    expect(record).toHaveBeenLastCalledWith(
      payload,
      expect.objectContaining({ title: 'New offer received' }),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(emitNotification).toHaveBeenCalledTimes(1);
  });

  it('persists and live-emits chat.message_received without sending an email', async () => {
    const chatJob: NotificationJob = {
      eventId: 'chat-msg-1',
      type: 'chat.message_received',
      recipientUserId: 'test-user',
      recipientEmail: 'person@example.com',
      recipientName: 'Test Person',
      postId: 'post-1',
      conversationId: 'conv-1',
      senderName: 'Sara Provider',
      categoryName: 'Car Wash',
    };
    record.mockResolvedValueOnce({
      ...makeRecordedRow(chatJob),
      type: 'chat.message_received',
      title: 'New chat message',
      body: 'Sara Provider sent you a message about your Car Wash request.',
      postId: 'post-1',
    });

    await processor.process(job(chatJob));

    expect(record).toHaveBeenCalledWith(chatJob, {
      title: 'New chat message',
      body: 'Sara Provider sent you a message about your Car Wash request.',
    });
    expect(emitNotification).toHaveBeenCalledWith(
      'test-user',
      expect.objectContaining({
        type: 'chat.message_received',
        title: 'New chat message',
      }),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a verification event without a valid result', async () => {
    await expect(
      processor.process(
        job({ ...payload, type: 'provider.verification_updated' }),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('preserves the inbox entry and sends malformed addresses straight to the failed queue', async () => {
    await expect(
      processor.process(job({ ...payload, recipientEmail: 'not-an-email' })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(record).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it('emails password reset OTPs without persisting them to the bell inbox', async () => {
    await processor.process(
      job({
        eventId: 'pwd-reset-1',
        type: 'auth.password_reset',
        recipientUserId: 'test-user',
        recipientEmail: 'person@example.com',
        recipientName: 'Test Person',
        resetCode: '482910',
        expiresInMinutes: 10,
      }),
    );
    expect(record).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      'person@example.com',
      'Absher password reset code',
      expect.stringContaining('482910'),
      expect.stringContaining('482910'),
    );
  });

  it('rejects password reset jobs missing a valid 6-digit code', async () => {
    await expect(
      processor.process(
        job({
          eventId: 'pwd-reset-bad',
          type: 'auth.password_reset',
          recipientUserId: 'test-user',
          recipientEmail: 'person@example.com',
          recipientName: 'Test Person',
        }),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('emails registration verification OTPs without persisting them to the bell inbox', async () => {
    await processor.process(
      job({
        eventId: 'reg-otp-1',
        type: 'auth.email_verification',
        recipientEmail: 'newuser@example.com',
        recipientName: 'New User',
        verificationCode: '739104',
        expiresInMinutes: 10,
      }),
    );
    expect(record).not.toHaveBeenCalled();
    expect(emitNotification).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      'newuser@example.com',
      'Absher email verification code',
      expect.stringContaining('739104'),
      expect.stringContaining('739104'),
    );
  });

  it('rejects registration verification jobs missing a valid 6-digit code', async () => {
    await expect(
      processor.process(
        job({
          eventId: 'reg-otp-bad',
          type: 'auth.email_verification',
          recipientEmail: 'newuser@example.com',
          recipientName: 'New User',
        }),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
