import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { NotificationEventType } from '@absher/contracts';

@Entity('notifications')
export class Notification {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'event_id', type: 'text', unique: true }) eventId: string;
  @Column({ name: 'user_id', type: 'uuid' }) userId: string;
  @Column({ type: 'text' }) type: NotificationEventType;
  @Column({ type: 'text' }) title: string;
  @Column({ type: 'text' }) body: string;
  @Column({ name: 'post_id', type: 'uuid', nullable: true }) postId:
    string | null;
  @Column({ name: 'is_read', type: 'boolean', default: false }) isRead: boolean;
  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
