import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import {
  PAYMENT_SETTLEMENTS_QUEUE,
  type SettlePaymentJob,
} from '@absher/contracts';
import { PaymentsService } from './payments.service.js';

@Processor(PAYMENT_SETTLEMENTS_QUEUE)
export class SettlementsProcessor extends WorkerHost {
  private readonly logger = new Logger(SettlementsProcessor.name);

  constructor(private readonly paymentsService: PaymentsService) {
    super();
  }

  async process(job: Job<SettlePaymentJob>): Promise<void> {
    try {
      await this.paymentsService.settlePayment(job.data);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Settlement job ${job.id} (offer=${job.data.offerId}, action=${job.data.action}) failed on attempt ${job.attemptsMade}: ${message}`,
      );
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<SettlePaymentJob> | undefined, err: Error): void {
    const maxAttempts = job?.opts.attempts ?? 1;
    if (
      err instanceof UnrecoverableError ||
      !job ||
      job.attemptsMade >= maxAttempts
    ) {
      this.logger.error(
        `DLQ: settlement job ${job?.id ?? 'unknown'} failed permanently (${job?.attemptsMade ?? 0}/${maxAttempts}): ${err.message}`,
      );
    }
  }
}
