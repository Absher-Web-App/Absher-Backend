import { registerAs } from '@nestjs/config';

export const uploadConfig = registerAs('upload', () => ({
  verificationDir: process.env.UPLOAD_DIR ?? './uploads/verifications',
  maxFileSizeBytes: 5 * 1024 * 1024,
}));
