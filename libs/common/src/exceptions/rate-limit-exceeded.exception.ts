import { ThrottlerException } from '@nestjs/throttler';

export class RateLimitExceededException extends ThrottlerException {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message?: string) {
    const normalizedSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
    const resolvedMessage =
      message ??
      `Too many requests. Please try again in ${normalizedSeconds} ${normalizedSeconds === 1 ? 'second' : 'seconds'}.`;
    super(resolvedMessage);
    this.retryAfterSeconds = normalizedSeconds;
  }

  override getResponse(): Record<string, unknown> {
    return {
      code: 'TOO_MANY_REQUESTS',
      message: this.message,
      retryAfterSeconds: this.retryAfterSeconds,
      details: [],
    };
  }
}
