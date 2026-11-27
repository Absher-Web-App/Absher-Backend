import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import type { AdminStatus, PostStatusAtCancel } from '@absher/contracts';
import { JobPost } from '../../posts/entities/job-post.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Offer } from './offer.entity.js';

@Entity('post_cancellations')
export class PostCancellation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'post_id', type: 'uuid' })
  postId: string;

  @ManyToOne(() => JobPost, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'post_id' })
  post: Relation<JobPost>;

  @Column({ name: 'offer_id', type: 'uuid', unique: true })
  offerId: string;

  @OneToOne(() => Offer, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'offer_id' })
  offer: Relation<Offer>;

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

  @Column({ name: 'post_status_at_cancel', type: 'text' })
  postStatusAtCancel: PostStatusAtCancel;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'admin_status', type: 'text', default: 'unread' })
  adminStatus: AdminStatus;

  @Column({ name: 'admin_action_log', type: 'text', nullable: true })
  adminActionLog: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
