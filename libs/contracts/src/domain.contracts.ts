export type VerificationStatus =
  'unverified' | 'pending' | 'verified' | 'rejected';

export type TimingType = 'asap' | 'scheduled';

export type PostStatus =
  | 'open'
  | 'assigned'
  | 'on_the_way'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

export type OfferStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled';

export type AdminStatus = 'unread' | 'reviewed' | 'action_taken';

export type ModerationItemType = 'admin_note' | 'cancellation';

export type PostStatusAtCancel = 'assigned' | 'on_the_way';

export interface ModerationItemResponse {
  id: string;
  type: ModerationItemType;
  postId: string;
  clientId: string;
  clientName: string;
  providerId: string;
  providerName: string;
  providerSuspended: boolean;
  postStatusAtCancel: PostStatusAtCancel | null;
  rating: number | null;
  text: string;
  adminStatus: AdminStatus;
  adminActionLog: string | null;
  createdAt: string;
}
