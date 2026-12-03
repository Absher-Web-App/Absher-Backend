import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import type { NotificationJob } from '@absher/contracts';
import { MailerService } from './mailer.service.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';

const payload: NotificationJob = {
  eventId: 'test-event',
  type: 'offer.created',
  recipientUserId: 'test-user',
  recipientEmail: 'person@example.com',
  recipientName: 'Test Person',
  amount: 65,
};

function mocks() {
  return {
    record: vi.fn<NotificationsService['record']>().mockResolvedValue(),
    send: vi.fn<MailerService['send']>().mockResolvedValue(),
  };
}

const job = (data: NotificationJob) =>
  ({ id: 'test-job', attemptsMade: 0, data }) as Job<NotificationJob>;

describe('NotificationsProcessor', () => {
  let moduleRef: TestingModule;
  let processor: NotificationsProcessor;
  let record: ReturnType<typeof mocks>['record'];
  let send: ReturnType<typeof mocks>['send'];

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ record, send } = mocks());
    moduleRef = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: NotificationsService, useValue: { record } },
        { provide: MailerService, useValue: { send } },
      ],
    }).compile();
    processor = moduleRef.get(NotificationsProcessor);
  });

  afterEach(async () => moduleRef.close());
  it('persists the notification before sending email and propagates SMTP failures for retry', async () => {
    const error = new Error('Temporary SMTP failure');
    send.mockRejectedValueOnce(error);
    await expect(processor.process(job(payload))).rejects.toBe(error);
    expect(record).toHaveBeenCalledBefore(send);
    await processor.process(job(payload));
    expect(record).toHaveBeenLastCalledWith(
      payload,
      expect.objectContaining({ title: 'New offer received' }),
    );
    expect(send).toHaveBeenCalledTimes(2);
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
});
