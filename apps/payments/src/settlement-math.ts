import type { PaymentStatus, SettlementAction } from '@absher/contracts';

export interface SettlementAmounts {
  status: Exclude<PaymentStatus, 'held'>;
  providerPayoutAmount: string;
  clientRefundAmount: string;
  platformFeeAmount: string;
}

interface MinorSplit {
  status: Exclude<PaymentStatus, 'held'>;
  providerMinor: number;
  clientMinor: number;
  feeMinor: number;
}

const SETTLEMENT_STRATEGIES: Record<
  SettlementAction,
  (totalMinor: number, platformFeePercent: number) => MinorSplit
> = {
  refund_full: (totalMinor) => ({
    status: 'refunded_full',
    providerMinor: 0,
    clientMinor: totalMinor,
    feeMinor: 0,
  }),
  split_50_50: (totalMinor) => {
    const providerMinor = Math.floor(totalMinor / 2);
    return {
      status: 'split_50_50',
      providerMinor,
      clientMinor: totalMinor - providerMinor,
      feeMinor: 0,
    };
  },
  release: (totalMinor, platformFeePercent) => {
    const feeMinor = Math.round((totalMinor * platformFeePercent) / 100);
    return {
      status: 'released',
      providerMinor: totalMinor - feeMinor,
      clientMinor: 0,
      feeMinor,
    };
  },
};

export function formatMinorUnits(minor: number): string {
  return (minor / 100).toFixed(2);
}

export function isSettlementAction(
  action: unknown,
): action is SettlementAction {
  return (
    typeof action === 'string' && Object.hasOwn(SETTLEMENT_STRATEGIES, action)
  );
}

export function calculateSettlementAmounts(
  totalAmount: string | number,
  action: SettlementAction,
  platformFeePercent: number,
): SettlementAmounts {
  if (!isSettlementAction(action)) {
    throw new Error(`Unknown settlement action: ${String(action)}`);
  }

  const totalMinor = Math.round(Number(totalAmount) * 100);
  if (!Number.isFinite(totalMinor) || totalMinor <= 0) {
    throw new Error(`Invalid payment totalAmount: ${totalAmount}`);
  }

  const strategy = SETTLEMENT_STRATEGIES[action];
  const { status, providerMinor, clientMinor, feeMinor } = strategy(
    totalMinor,
    platformFeePercent,
  );

  return {
    status,
    providerPayoutAmount: formatMinorUnits(providerMinor),
    clientRefundAmount: formatMinorUnits(clientMinor),
    platformFeeAmount: formatMinorUnits(feeMinor),
  };
}
