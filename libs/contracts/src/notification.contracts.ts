export type NotificationEventType =
  | 'offer.created'
  | 'offer.accepted'
  | 'provider.departed'
  | 'post.cancelled'
  | 'job.completed'
  | 'provider.verification_updated';

export interface NotificationJob {
  eventId: string; // jobId = `notify-${eventId}`
  type: NotificationEventType;
  recipientEmail: string;
  recipientName: string;
  postId?: string;
  categoryName?: string;
  amount?: number;
  verificationStatus?: 'verified' | 'rejected';
  rejectionReason?: string;
}
