export type NotificationEventType =
  | 'offer.created'
  | 'offer.accepted'
  | 'provider.departed'
  | 'post.cancelled'
  | 'job.completed'
  | 'provider.verification_updated'
  | 'chat.message_received'
  | 'auth.password_reset'
  | 'auth.email_verification';

export interface NotificationJob {
  eventId: string; // jobId = `notify-${eventId}` and UNIQUE(event_id) in notifications_db
  type: NotificationEventType;
  recipientUserId?: string;
  recipientEmail: string;
  recipientName: string;
  postId?: string;
  conversationId?: string;
  senderName?: string;
  categoryName?: string;
  amount?: number;
  verificationStatus?: 'verified' | 'rejected';
  rejectionReason?: string;
  resetCode?: string;
  verificationCode?: string;
  expiresInMinutes?: number;
}
