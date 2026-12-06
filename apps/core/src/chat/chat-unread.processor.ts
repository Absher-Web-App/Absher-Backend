import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  CHAT_UNREAD_NOTIFICATIONS_QUEUE,
  type ChatUnreadCheckJob,
} from '@absher/contracts';
import { ChatService } from './chat.service.js';

@Processor(CHAT_UNREAD_NOTIFICATIONS_QUEUE)
export class ChatUnreadProcessor extends WorkerHost {
  private readonly logger = new Logger(ChatUnreadProcessor.name);

  constructor(private readonly chatService: ChatService) {
    super();
  }

  async process(job: Job<ChatUnreadCheckJob>): Promise<void> {
    try {
      await this.chatService.notifyIfUnread(job.data);
    } catch (error) {
      this.logger.warn(
        `Unread chat check failed for job ${job.id} (attempt ${job.attemptsMade + 1}): ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<ChatUnreadCheckJob> | undefined, error: Error): void {
    if (
      job &&
      (error.name === 'UnrecoverableError' ||
        job.attemptsMade >= (job.opts.attempts ?? 1))
    ) {
      this.logger.error(
        `Unread chat notification job ${job.id} failed permanently after ${job.attemptsMade} attempt(s)`,
      );
    }
  }
}
