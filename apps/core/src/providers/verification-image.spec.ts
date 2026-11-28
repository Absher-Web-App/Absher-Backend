import {
  verificationImageExtension,
  type VerificationImage,
} from './verification-image.js';

const image = (mimetype: string, buffer: Buffer) =>
  ({ mimetype, buffer }) as VerificationImage;

describe('verificationImageExtension', () => {
  it.each([
    ['image/jpeg', Buffer.from('ffd8ff', 'hex'), 'jpg'],
    ['image/png', Buffer.from('89504e470d0a1a0a', 'hex'), 'png'],
    ['image/webp', Buffer.from('RIFF\0\0\0\0WEBP', 'ascii'), 'webp'],
  ])(
    'recognizes %s only when the signature matches',
    (mime, bytes, extension) => {
      expect(verificationImageExtension(image(mime, bytes))).toBe(extension);
    },
  );

  it('rejects text files disguised as JPEG', () => {
    expect(() =>
      verificationImageExtension(
        image('image/jpeg', Buffer.from('not a JPEG')),
      ),
    ).toThrow('Upload a JPEG, PNG, or WebP image');
  });
});
