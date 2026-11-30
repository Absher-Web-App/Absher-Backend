import type { PaymentResponse } from '@absher/contracts';
import type { Payment } from '../entities/payment.entity.js';

export interface PaginatedPaymentsResponse {
  data: PaymentResponse[];
  total: number;
  page: number;
  limit: number;
}

export interface ProviderEarningsResponse {
  totalEarned: number;
  heldPending: number;
  payouts: PaginatedPaymentsResponse;
}

export function toPaymentResponse(payment: Payment): PaymentResponse {
  return {
    id: payment.id,
    postId: payment.postId,
    offerId: payment.offerId,
    clientId: payment.clientId,
    providerId: payment.providerId,
    totalAmount: Number(payment.totalAmount),
    providerPayoutAmount: Number(payment.providerPayoutAmount),
    clientRefundAmount: Number(payment.clientRefundAmount),
    platformFeeAmount: Number(payment.platformFeeAmount),
    status: payment.status,
    heldAt: payment.heldAt.toISOString(),
    settledAt: payment.settledAt ? payment.settledAt.toISOString() : null,
  };
}
