import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { PaymentStatus } from '@absher/contracts';

@Entity('payments')
export class Payment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'post_id', type: 'uuid' })
  postId: string;

  @Column({ name: 'offer_id', type: 'uuid', unique: true })
  offerId: string;

  @Column({ name: 'client_id', type: 'uuid' })
  clientId: string;

  @Column({ name: 'provider_id', type: 'uuid' })
  providerId: string;

  @Column({ name: 'idempotency_key', type: 'text', unique: true })
  idempotencyKey: string;

  @Column({ name: 'total_amount', type: 'numeric', precision: 12, scale: 2 })
  totalAmount: string;

  @Column({
    name: 'provider_payout_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: '0.00',
  })
  providerPayoutAmount: string;

  @Column({
    name: 'client_refund_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: '0.00',
  })
  clientRefundAmount: string;

  @Column({
    name: 'platform_fee_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: '0.00',
  })
  platformFeeAmount: string;

  @Column({ type: 'text', default: 'held' })
  status: PaymentStatus;

  @CreateDateColumn({ name: 'held_at', type: 'timestamptz' })
  heldAt: Date;

  @Column({ name: 'settled_at', type: 'timestamptz', nullable: true })
  settledAt: Date | null;
}
