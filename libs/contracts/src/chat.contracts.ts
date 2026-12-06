export type ConversationStatus = 'active' | 'closed';

export type ConversationClosedReason = 'completed' | 'cancelled';

export interface ChatUnreadCheckJob {
  conversationId: string;
  messageId: string;
  recipientId: string;
}

export const REALTIME_NAMESPACE = '/realtime';

export const REALTIME_EVENTS = {
  CHAT_MESSAGE_NEW: 'chat:message:new',
  CHAT_CONVERSATION_OPENED: 'chat:conversation:opened',
  CHAT_CONVERSATION_CLOSED: 'chat:conversation:closed',
  CHAT_CONVERSATION_READ: 'chat:conversation:read',
  CHAT_TYPING: 'chat:typing',
  NOTIFICATION_NEW: 'notification:new',
} as const;

export function userRoom(userId: string): string {
  return `user-${userId}`;
}
