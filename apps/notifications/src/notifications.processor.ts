import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { isEmail } from 'class-validator';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';
import { MailerService } from './mailer.service.js';
import { NotificationsService } from './notifications.service.js';

type Message = { title: string; body: string };

function messageFor(job: NotificationJob): Message {
  const category = job.categoryName
    ? `your ${job.categoryName} request`
    : 'your request';
  switch (job.type) {
    case 'offer.created':
      return {
        title: 'New offer received',
        body: `You received a new offer${job.amount === undefined ? '' : ` of ${job.amount} SAR`} on ${category}.`,
      };
    case 'offer.accepted':
      return { title: 'Offer accepted', body: 'Your offer was accepted.' };
    case 'provider.departed':
      return {
        title: 'Provider on the way',
        body: `Your provider is on the way for ${category}.`,
      };
    case 'post.cancelled':
      return { title: 'Job cancelled', body: 'The client cancelled the job.' };
    case 'job.completed':
      return {
        title: 'Job completed',
        body: 'The client marked the job as completed.',
      };
    case 'provider.verification_updated':
      if (!['verified', 'rejected'].includes(job.verificationStatus ?? '')) {
        throw new UnrecoverableError('Invalid provider verification status');
      }
      return {
        title: 'Verification updated',
        body:
          job.verificationStatus === 'verified'
            ? 'Your provider verification was approved.'
            : `Your provider verification was rejected.${job.rejectionReason ? ` Reason: ${job.rejectionReason}` : ''}`,
      };
    default:
      throw new UnrecoverableError('Unknown notification event');
  }
}

@Processor(NOTIFICATIONS_QUEUE)
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    @Inject(NotificationsService)
    private readonly notifications: Pick<NotificationsService, 'record'>,
    @Inject(MailerService) private readonly mailer: Pick<MailerService, 'send'>,
  ) {
    super();
  }

  async process(job: Job<NotificationJob>): Promise<void> {
    const message = messageFor(job.data);
    await this.notifications.record(job.data, message);
    if (
      typeof job.data.recipientEmail !== 'string' ||
      !isEmail(job.data.recipientEmail)
    ) {
      throw new UnrecoverableError('Invalid notification recipient email');
    }
    try {
      await this.mailer.send(
        job.data.recipientEmail,
        message.title,
        message.body,
      );
    } catch (error) {
      this.logger.warn(
        `Email attempt failed for job ${job.id} (attempt ${job.attemptsMade + 1})`,
      );
      throw error;
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<NotificationJob> | undefined, error: Error): void {
    if (
      job &&
      (error.name === 'UnrecoverableError' ||
        job.attemptsMade >= (job.opts.attempts ?? 1))
    ) {
      this.logger.error(
        `Notification job ${job.id} retained in the failed queue after ${job.attemptsMade} attempt(s)`,
      );
    }
  }
}
