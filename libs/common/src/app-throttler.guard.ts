import {
  type ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ThrottlerException,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import { RateLimitExceededException } from './exceptions/rate-limit-exceeded.exception.js';
import { THROTTLE_FAIL_CLOSED_KEY } from './guards/throttle-fail-closed.decorator.js';

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  private readonly appLogger = new Logger(AppThrottlerGuard.name);

  override canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType?.() === 'ws') {
      return Promise.resolve(true);
    }
    return super.canActivate(context);
  }

  protected override async throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(
        throttlerLimitDetail.timeToBlockExpire ||
          throttlerLimitDetail.timeToExpire ||
          1,
      ),
    );
    const { res } = this.getRequestResponse(context);
    this.setResponseHeader(res, 'Retry-After', String(retryAfterSeconds));
    throw new RateLimitExceededException(retryAfterSeconds);
  }

  protected override async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    try {
      return await super.handleRequest(requestProps);
    } catch (err) {
      if (err instanceof ThrottlerException) {
        throw err;
      }

      const failClosed = this.reflector.getAllAndOverride<boolean>(
        THROTTLE_FAIL_CLOSED_KEY,
        [requestProps.context.getHandler(), requestProps.context.getClass()],
      );

      const message = err instanceof Error ? err.message : String(err);

      if (failClosed) {
        this.appLogger.error(
          `Rate limiter storage unavailable on fail-closed route: ${message}`,
        );
        throw new ServiceUnavailableException({
          code: 'SERVICE_UNAVAILABLE',
          message: 'Rate limiting service temporarily unavailable',
        });
      }

      this.appLogger.warn(
        `Rate limiter storage unavailable, failing open: ${message}`,
      );
      return true;
    }
  }
}
