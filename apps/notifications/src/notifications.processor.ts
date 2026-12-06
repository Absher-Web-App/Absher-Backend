import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { isEmail } from 'class-validator';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';
import { renderNotificationEmail } from './email-template.js';
import { MailerService } from './mailer.service.js';
import { toNotificationResponse } from './notifications.dto.js';
import { NotificationsService } from './notifications.service.js';
import { RealtimeEmitterService } from './realtime-emitter.service.js';

type Message = { title: string; body: string };

function messageFor(job: NotificationJob): Message {
  const category = job.categoryName
    ? `your ${job.categoryName} request`
    : 'your request';
  switch (job.type) {
    case 'offer.created':
      return {
        title: 'New offer received',
        body: `You received a new offer${job.amount === undefined ? '' : ` of ${job.amount} SYP`} on ${category}.`,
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
    case 'auth.password_reset':
      if (!job.resetCode || !/^\d{6}$/.test(job.resetCode)) {
        throw new UnrecoverableError('Invalid password reset code');
      }
      return {
        title: 'Absher password reset code',
        body: `Hello ${job.recipientName || 'there'},\n\nYour Absher password reset verification code is: ${job.resetCode}\n\nThis code expires in ${job.expiresInMinutes ?? 10} minutes. If you did not request a password reset, you can safely ignore this email.`,
      };
    case 'auth.email_verification':
      if (!job.verificationCode || !/^\d{6}$/.test(job.verificationCode)) {
        throw new UnrecoverableError('Invalid email verification code');
      }
      return {
        title: 'Absher email verification code',
        body: `Hello ${job.recipientName || 'there'},\n\nYour Absher email verification code is: ${job.verificationCode}\n\nThis code expires in ${job.expiresInMinutes ?? 10} minutes. If you did not create an Absher account, you can safely ignore this email.`,
      };
    case 'chat.message_received': {
      const sender = job.senderName?.trim() || 'Your counterparty';
      return {
        title: 'New chat message',
        body: `${sender} sent you a message about ${category}.`,
      };
    }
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
    @Inject(RealtimeEmitterService)
    private readonly realtimeEmitter: Pick<
      RealtimeEmitterService,
      'emitNotification'
    >,
  ) {
    super();
  }

  async process(job: Job<NotificationJob>): Promise<void> {
    const message = messageFor(job.data);
    const isOtpEmail =
      job.data.type === 'auth.password_reset' ||
      job.data.type === 'auth.email_verification';
    // OTP codes are ephemeral and must not be stored in the bell notification inbox.
    if (!isOtpEmail) {
      if (!job.data.recipientUserId) {
        throw new UnrecoverableError('Missing notification recipient user id');
      }
      const inserted = await this.notifications.record(job.data, message);
      if (inserted) {
        this.realtimeEmitter.emitNotification(
          job.data.recipientUserId,
          toNotificationResponse(inserted),
        );
      }
    }
    if (job.data.type === 'chat.message_received') {
      return;
    }
    if (
      typeof job.data.recipientEmail !== 'string' ||
      !isEmail(job.data.recipientEmail)
    ) {
      throw new UnrecoverableError('Invalid notification recipient email');
    }
    try {
      const html = renderNotificationEmail(job.data, message);
      await this.mailer.send(
        job.data.recipientEmail,
        message.title,
        message.body,
        html,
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
