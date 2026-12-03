import { registerAs } from '@nestjs/config';

export const MAX_VERIFICATION_FILE_BYTES = 5 * 1024 * 1024;

export const uploadConfig = registerAs('upload', () => ({
  verificationDir: process.env.UPLOAD_DIR ?? './uploads/verifications',
  maxFileSizeBytes: MAX_VERIFICATION_FILE_BYTES,
}));
