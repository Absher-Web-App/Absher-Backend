import { UnauthorizedException } from '@nestjs/common';

// Internal signal only: keep the public 401 body identical to other refresh failures.
export class ExpiredRefreshTokenException extends UnauthorizedException {
  constructor() {
    super('Invalid or expired refresh token');
  }
}
