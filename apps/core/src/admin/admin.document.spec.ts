import { open, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { NotFoundException } from '@nestjs/common';
import { AdminService } from './admin.service.js';

vi.mock('node:fs/promises', () => ({ open: vi.fn(), realpath: vi.fn() }));

describe('Private document descriptor lifecycle (mocked filesystem)', () => {
  const root = resolve('test-verifications');
  const providers = { getVerificationDocumentInfo: vi.fn() };
  let service: AdminService;

  beforeEach(() => {
    vi.resetAllMocks();
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: 'sample.png',
      submissionId: '44444444-4444-4444-8444-444444444401',
    });
    vi.mocked(realpath)
      .mockResolvedValueOnce(root)
      .mockResolvedValueOnce(resolve(root, 'sample.png'));
    // Only the provider lookup and upload config participate in these tests.
    service = new AdminService(
      {} as never,
      {} as never,
      {} as never,
      providers as never,
      {} as never,
      {} as never,
      {} as never,
      { verificationDir: root, maxFileSizeBytes: 5 * 1024 * 1024 },
    );
  });

  it('returns 404 when the file disappears before open', async () => {
    vi.mocked(open).mockRejectedValue(
      Object.assign(new Error('gone'), { code: 'ENOENT' }),
    );
    await expect(service.getVerificationDocument('id')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('closes a descriptor when its stat fails', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    vi.mocked(open).mockResolvedValue({
      stat: vi.fn().mockRejectedValue(new Error('stat failed')),
      close,
    } as never);
    await expect(service.getVerificationDocument('id')).rejects.toThrow(
      'stat failed',
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes a descriptor for a non-regular file', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    vi.mocked(open).mockResolvedValue({
      stat: vi.fn().mockResolvedValue({ isFile: () => false }),
      close,
    } as never);
    await expect(service.getVerificationDocument('id')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('hands descriptor ownership to an auto-closing stream', async () => {
    const stream = Readable.from(['fixture']);
    const close = vi.fn();
    const createReadStream = vi.fn().mockReturnValue(stream);
    vi.mocked(open).mockResolvedValue({
      stat: vi.fn().mockResolvedValue({ isFile: () => true }),
      close,
      createReadStream,
    } as never);
    const result = await service.getVerificationDocument('id');
    expect(createReadStream).toHaveBeenCalledWith({ autoClose: true });
    expect(close).not.toHaveBeenCalled();
    expect(result.file.getStream()).toBe(stream);
    stream.destroy();
  });
});
