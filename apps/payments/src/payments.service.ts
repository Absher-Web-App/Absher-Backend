import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { UnrecoverableError } from 'bullmq';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import type { SettlePaymentJob } from '@absher/contracts';
import { paymentsConfig } from './config/payments.config.js';
import type { CreatePaymentHoldDto } from './dto/create-payment-hold.dto.js';
import {
  type PaginatedPaymentsResponse,
  type ProviderEarningsResponse,
  toPaymentResponse,
} from './dto/payment-response.dto.js';
import { Payment } from './entities/payment.entity.js';
import {
  calculateSettlementAmounts,
  formatMinorUnits,
  isSettlementAction,
} from './settlement-math.js';

export interface HoldResult {
  payment: Payment;
  created: boolean;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectRepository(Payment)
    private readonly paymentsRepo: Repository<Payment>,
    private readonly dataSource: DataSource,
    @Inject(paymentsConfig.KEY)
    private readonly paymentsCfg: ConfigType<typeof paymentsConfig>,
  ) {}

  async createHold(
    request: CreatePaymentHoldDto,
    idempotencyKey: string,
  ): Promise<HoldResult> {
    // PostgreSQL returns lowercase UUIDs, so normalize before comparing them.
    const dto: CreatePaymentHoldDto = {
      ...request,
      postId: request.postId.toLowerCase(),
      offerId: request.offerId.toLowerCase(),
      clientId: request.clientId.toLowerCase(),
      providerId: request.providerId.toLowerCase(),
    };
    const existing = await this.findAndValidateReplay(idempotencyKey, dto);
    if (existing) {
      return existing;
    }

    const totalMinor = Math.round(dto.totalAmount * 100);
    const entity = this.paymentsRepo.create({
      postId: dto.postId,
      offerId: dto.offerId,
      clientId: dto.clientId,
      providerId: dto.providerId,
      idempotencyKey,
      totalAmount: formatMinorUnits(totalMinor),
      providerPayoutAmount: '0.00',
      clientRefundAmount: '0.00',
      platformFeeAmount: '0.00',
      status: 'held',
      settledAt: null,
    });

    try {
      const saved = await this.paymentsRepo.save(entity);
      return { payment: saved, created: true };
    } catch (err) {
      if (
        err instanceof QueryFailedError &&
        (err.driverError as { code?: string } | undefined)?.code === '23505'
      ) {
        const replayed = await this.findAndValidateReplay(idempotencyKey, dto);
        if (replayed) {
          return replayed;
        }
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Payment hold already exists for this offer',
        });
      }
      throw err;
    }
  }

  async listClientPayments(
    clientId: string,
    page: number,
    limit: number,
  ): Promise<PaginatedPaymentsResponse> {
    const [rows, total] = await this.paymentsRepo.findAndCount({
      where: { clientId },
      order: { heldAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      data: rows.map(toPaymentResponse),
      total,
      page,
      limit,
    };
  }

  async getProviderEarnings(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<ProviderEarningsResponse> {
    const [agg, [rows, total]] = await Promise.all([
      this.paymentsRepo
        .createQueryBuilder('p')
        .select(
          `COALESCE(SUM(CASE WHEN p.status IN ('released', 'split_50_50') THEN p.provider_payout_amount ELSE 0 END), 0)`,
          'totalEarned',
        )
        .addSelect(
          `COALESCE(SUM(CASE WHEN p.status = 'held' THEN p.total_amount ELSE 0 END), 0)`,
          'heldPending',
        )
        .where('p.providerId = :providerId', { providerId })
        .getRawOne<{ totalEarned: string; heldPending: string }>(),
      this.paymentsRepo.findAndCount({
        where: { providerId },
        order: { heldAt: 'DESC', id: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      totalEarned: Number(agg?.totalEarned ?? 0),
      heldPending: Number(agg?.heldPending ?? 0),
      payouts: {
        data: rows.map(toPaymentResponse),
        total,
        page,
        limit,
      },
    };
  }

  async settlePayment(jobData: SettlePaymentJob): Promise<Payment> {
    if (!isSettlementAction(jobData.action)) {
      throw new UnrecoverableError(
        `Unsupported settlement action: ${String(jobData.action)}`,
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Payment);
      const payment = await repo.findOne({
        where: { offerId: jobData.offerId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!payment) {
        throw new UnrecoverableError(
          `Payment hold not found for offer ${jobData.offerId}`,
        );
      }

      // Job payloads are not validated; String() keeps a missing postId an
      // unrecoverable mismatch instead of a retried TypeError.
      if (payment.postId !== String(jobData.postId).toLowerCase()) {
        throw new UnrecoverableError(
          `Payment offer ${jobData.offerId} post mismatch: expected ${payment.postId}, got ${jobData.postId}`,
        );
      }

      if (payment.status !== 'held') {
        this.logger.log(
          `Payment ${payment.id} (offer=${payment.offerId}) already settled as ${payment.status}; skipping`,
        );
        return payment;
      }

      const settled = calculateSettlementAmounts(
        payment.totalAmount,
        jobData.action,
        this.paymentsCfg.platformFeePercent,
      );

      payment.status = settled.status;
      payment.providerPayoutAmount = settled.providerPayoutAmount;
      payment.clientRefundAmount = settled.clientRefundAmount;
      payment.platformFeeAmount = settled.platformFeeAmount;
      payment.settledAt = new Date();

      return repo.save(payment);
    });
  }

  private async findAndValidateReplay(
    idempotencyKey: string,
    dto: CreatePaymentHoldDto,
  ): Promise<HoldResult | null> {
    const existing = await this.paymentsRepo.findOneBy({ idempotencyKey });
    if (!existing) {
      return null;
    }

    const existingMinor = Math.round(Number(existing.totalAmount) * 100);
    const incomingMinor = Math.round(dto.totalAmount * 100);
    if (
      existing.offerId !== dto.offerId ||
      existing.postId !== dto.postId ||
      existing.clientId !== dto.clientId ||
      existing.providerId !== dto.providerId ||
      existingMinor !== incomingMinor
    ) {
      throw new ConflictException({
        code: 'CONFLICT',
        message:
          'Idempotency-Key already used with different payment parameters',
      });
    }

    return { payment: existing, created: false };
  }
}
