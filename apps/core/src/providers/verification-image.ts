import { BadRequestException } from '@nestjs/common';

export interface VerificationImage {
  mimetype: string;
  buffer: Buffer;
}

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');

export function verificationImageExtension(file?: VerificationImage): string {
  const bytes = file?.buffer;
  if (
    bytes &&
    file.mimetype === 'image/jpeg' &&
    bytes.subarray(0, 3).equals(JPEG)
  )
    return 'jpg';
  if (
    bytes &&
    file.mimetype === 'image/png' &&
    bytes.subarray(0, 8).equals(PNG)
  )
    return 'png';
  if (
    bytes &&
    file.mimetype === 'image/webp' &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'webp';
  throw new BadRequestException('Upload a JPEG, PNG, or WebP image');
}
