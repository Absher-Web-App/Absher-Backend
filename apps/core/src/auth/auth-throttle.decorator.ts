import { SetMetadata } from '@nestjs/common';

export type AuthThrottleBucket =
  | 'refresh'
  | 'login'
  | 'register'
  | 'registerVerify'
  | 'registerResend'
  | 'passwordForgot'
  | 'passwordVerify'
  | 'passwordReset';

export const AUTH_THROTTLE_BUCKET_KEY = 'authThrottleBucket';

export const AuthThrottle = (bucket: AuthThrottleBucket) =>
  SetMetadata(AUTH_THROTTLE_BUCKET_KEY, bucket);
