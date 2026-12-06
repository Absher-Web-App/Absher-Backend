import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm';
import type { VerificationStatus } from '@absher/contracts';
import { User } from '../../users/entities/user.entity.js';

@Entity('provider_profiles')
export class ProviderProfile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid', unique: true })
  userId: string;

  @OneToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user: Relation<User>;

  @Column({ type: 'text', nullable: true })
  bio: string | null;

  @Column({
    name: 'verification_status',
    type: 'text',
    default: 'unverified',
  })
  verificationStatus: VerificationStatus;

  @Column({ name: 'id_document_url', type: 'text', nullable: true })
  idDocumentUrl: string | null;

  @Column({ name: 'submission_id', type: 'uuid', nullable: true })
  submissionId: string | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({
    name: 'verification_rejection_reason',
    type: 'text',
    nullable: true,
  })
  verificationRejectionReason: string | null;

  @Column({
    name: 'avg_rating',
    type: 'numeric',
    precision: 3,
    scale: 2,
    default: '0.00',
  })
  avgRating: string;

  @Column({ name: 'completed_jobs_count', type: 'int', default: 0 })
  completedJobsCount: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
