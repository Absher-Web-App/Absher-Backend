import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { User } from './entities/user.entity.js';
import { UsersService } from './users.service.js';

describe('UsersService suspension', () => {
  const update = vi.fn();
  const findOneBy = vi.fn();
  const service = new UsersService({
    update,
    findOneBy,
  } as unknown as Repository<User>);

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('revokes the refresh token when an account is suspended', async () => {
    const user = { id: 'user-1', isSuspended: true };
    update.mockResolvedValue({ affected: 1 });
    findOneBy.mockResolvedValue(user);

    await expect(service.setSuspension('user-1', true)).resolves.toEqual(user);
    expect(update).toHaveBeenCalledWith(
      { id: 'user-1' },
      {
        isSuspended: true,
        refreshTokenHash: null,
        refreshTokenExpiresAt: null,
      },
    );
  });

  it('unsuspends without changing refresh token fields', async () => {
    const user = { id: 'user-1', isSuspended: false };
    update.mockResolvedValue({ affected: 1 });
    findOneBy.mockResolvedValue(user);

    await expect(service.setSuspension('user-1', false)).resolves.toEqual(user);
    expect(update).toHaveBeenCalledWith(
      { id: 'user-1' },
      { isSuspended: false },
    );
  });

  it('returns not found for an unknown account', async () => {
    update.mockResolvedValue({ affected: 0 });
    await expect(service.setSuspension('missing', true)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(findOneBy).not.toHaveBeenCalled();
  });
});
