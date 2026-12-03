import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import type {
  ConversationClosedReason,
  ConversationStatus,
} from '@absher/contracts';
import { Offer } from '../../offers/entities/offer.entity.js';
import { JobPost } from '../../posts/entities/job-post.entity.js';
import { User } from '../../users/entities/user.entity.js';

@Entity('conversations')
export class Conversation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'offer_id', type: 'uuid', unique: true })
  offerId: string;

  @ManyToOne(() => Offer, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'offer_id' })
  offer: Relation<Offer>;

  @Column({ name: 'post_id', type: 'uuid' })
  postId: string;

  @ManyToOne(() => JobPost, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'post_id' })
  post: Relation<JobPost>;

  @Column({ name: 'client_id', type: 'uuid' })
  clientId: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'client_id' })
  client: Relation<User>;

  @Column({ name: 'provider_id', type: 'uuid' })
  providerId: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'provider_id' })
  provider: Relation<User>;

  @Column({ type: 'text', default: 'active' })
  status: ConversationStatus;

  @Column({ name: 'closed_reason', type: 'text', nullable: true })
  closedReason: ConversationClosedReason | null;

  @Column({
    name: 'last_activity_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  lastActivityAt: Date;

  @Column({ name: 'last_message_preview', type: 'text', nullable: true })
  lastMessagePreview: string | null;

  @Column({
    name: 'client_last_read_at',
    type: 'timestamptz',
    nullable: true,
  })
  clientLastReadAt: Date | null;

  @Column({
    name: 'provider_last_read_at',
    type: 'timestamptz',
    nullable: true,
  })
  providerLastReadAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;
}
