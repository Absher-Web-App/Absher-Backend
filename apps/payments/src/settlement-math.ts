import type { PaymentStatus, SettlementAction } from '@absher/contracts';

export interface SettlementAmounts {
  status: Exclude<PaymentStatus, 'held'>;
  providerPayoutAmount: string;
  clientRefundAmount: string;
  platformFeeAmount: string;
}

export function calculateSettlementAmounts(
  totalAmount: string | number,
  action: SettlementAction,
  platformFeePercent: number,
): SettlementAmounts {
  const totalMinor = Math.round(Number(totalAmount) * 100);
  if (!Number.isFinite(totalMinor) || totalMinor <= 0) {
    throw new Error(`Invalid payment totalAmount: ${totalAmount}`);
  }

  let providerMinor: number;
  let clientMinor: number;
  let feeMinor: number;
  let status: Exclude<PaymentStatus, 'held'>;

  switch (action) {
    case 'refund_full':
      providerMinor = 0;
      clientMinor = totalMinor;
      feeMinor = 0;
      status = 'refunded_full';
      break;
    case 'split_50_50':
      providerMinor = Math.floor(totalMinor / 2);
      clientMinor = totalMinor - providerMinor;
      feeMinor = 0;
      status = 'split_50_50';
      break;
    case 'release':
      feeMinor = Math.round((totalMinor * platformFeePercent) / 100);
      providerMinor = totalMinor - feeMinor;
      clientMinor = 0;
      status = 'released';
      break;
    default: {
      const exhaustive: never = action;
      throw new Error(`Unknown settlement action: ${String(exhaustive)}`);
    }
  }

  return {
    status,
    providerPayoutAmount: (providerMinor / 100).toFixed(2),
    clientRefundAmount: (clientMinor / 100).toFixed(2),
    platformFeeAmount: (feeMinor / 100).toFixed(2),
  };
}
