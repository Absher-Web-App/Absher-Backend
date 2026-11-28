import { UnrecoverableError, type Job } from 'bullmq';
import type { NotificationJob } from '@absher/contracts';
import type { MailerService } from './mailer.service.js';
import { NotificationsProcessor } from './notifications.processor.js';
import type { NotificationsService } from './notifications.service.js';

const payload: NotificationJob = {
  eventId: 'test-event',
  type: 'offer.created',
  recipientUserId: 'test-user',
  recipientEmail: 'person@example.com',
  recipientName: 'Test Person',
  amount: 65,
};

function setup() {
  const record = vi.fn<NotificationsService['record']>().mockResolvedValue();
  const send = vi.fn<MailerService['send']>().mockResolvedValue();
  const processor = new NotificationsProcessor({ record }, { send });
  const job = (data: NotificationJob) =>
    ({ id: 'test-job', attemptsMade: 0, data }) as Job<NotificationJob>;
  return { record, send, processor, job };
}

describe('NotificationsProcessor', () => {
  it('persists the notification before sending email and propagates SMTP failures for retry', async () => {
    const { record, send, processor, job } = setup();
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
    const { record, send, processor, job } = setup();
    await expect(
      processor.process(
        job({ ...payload, type: 'provider.verification_updated' }),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('preserves the inbox entry and sends malformed addresses straight to the failed queue', async () => {
    const { record, send, processor, job } = setup();
    await expect(
      processor.process(job({ ...payload, recipientEmail: 'not-an-email' })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(record).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
});
