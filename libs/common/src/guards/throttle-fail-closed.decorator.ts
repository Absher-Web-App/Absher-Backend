import { SetMetadata } from '@nestjs/common';

export const THROTTLE_FAIL_CLOSED_KEY = 'throttleFailClosed';

/**
 * Marks a controller or route handler as fail-closed when the Redis throttler
 * backend is unavailable (e.g., login, password reset, payments).
 * All other routes fail open on Redis outages to preserve read availability.
 */
export const ThrottleFailClosed = (failClosed = true) =>
  SetMetadata(THROTTLE_FAIL_CLOSED_KEY, failClosed);
