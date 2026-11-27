export type PaymentStatus =
  'held' | 'released' | 'refunded_full' | 'split_50_50';

export type SettlementAction = 'release' | 'refund_full' | 'split_50_50';

export interface CreatePaymentHoldRequest {
  postId: string;
  offerId: string;
  clientId: string;
  providerId: string;
  totalAmount: number;
}

export interface PaymentResponse {
  id: string;
  postId: string;
  offerId: string;
  clientId: string;
  providerId: string;
  totalAmount: number;
  providerPayoutAmount: number;
  clientRefundAmount: number;
  platformFeeAmount: number;
  status: PaymentStatus;
  heldAt: string;
  settledAt: string | null;
}

export interface SettlePaymentJob {
  offerId: string; // jobId = `settle-${offerId}`
  postId: string;
  action: SettlementAction;
}
