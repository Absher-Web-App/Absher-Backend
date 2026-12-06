import { registerAs } from '@nestjs/config';

export const DEFAULT_CHAT_UNREAD_NOTIFY_DELAY_MS = 5_000;
export const CHAT_NOTIFY_COOLDOWN_SECONDS = 300;

export const chatConfig = registerAs('chat', () => {
  const raw = process.env.CHAT_UNREAD_NOTIFY_DELAY_MS;
  const parsed = raw !== undefined && raw !== '' ? Number(raw) : NaN;
  return {
    unreadNotifyDelayMs: Number.isFinite(parsed)
      ? parsed
      : DEFAULT_CHAT_UNREAD_NOTIFY_DELAY_MS,
    cooldownSeconds: CHAT_NOTIFY_COOLDOWN_SECONDS,
  };
});
