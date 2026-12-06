import { NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import { User } from './entities/user.entity.js';
import { UsersService } from './users.service.js';

function mocks() {
  const query = {
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue({ affected: 1 }),
  };
  return {
    query,
    update: vi.fn().mockResolvedValue({ affected: 1 }),
    findOne: vi.fn(),
    findOneBy: vi.fn(),
    createQueryBuilder: vi.fn(() => query),
  };
}

describe('UsersService', () => {
  let moduleRef: TestingModule;
  let repo: ReturnType<typeof mocks>;
  let service: UsersService;

  beforeEach(async () => {
    vi.clearAllMocks();
    repo = mocks();
    moduleRef = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: repo },
      ],
    }).compile();
    service = moduleRef.get(UsersService);
  });

  afterEach(async () => moduleRef.close());

  it('revokes the refresh token when an account is suspended', async () => {
    const user = { id: 'user-1', isSuspended: true };
    repo.findOneBy.mockResolvedValue(user);
    await expect(service.setSuspension('user-1', true)).resolves.toEqual(user);
    expect(repo.update).toHaveBeenCalledWith(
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
    repo.findOneBy.mockResolvedValue(user);
    await expect(service.setSuspension('user-1', false)).resolves.toEqual(user);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'user-1' },
      { isSuspended: false },
    );
  });

  it('returns not found for an unknown account', async () => {
    repo.update.mockResolvedValue({ affected: 0 });
    await expect(service.setSuspension('missing', true)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repo.findOneBy).not.toHaveBeenCalled();
  });

  it('rotates only the matching old hash while it is unexpired according to the DB', async () => {
    const session = {
      refreshTokenHash: 'new-hash',
      refreshTokenExpiresAt: new Date(),
    };
    await expect(
      service.rotateRefreshSession('user-1', 'old-hash', session),
    ).resolves.toBe(true);
    expect(repo.query.set).toHaveBeenCalledWith(session);
    expect(repo.query.where).toHaveBeenCalledWith({
      id: 'user-1',
      refreshTokenHash: 'old-hash',
    });
    expect(repo.query.andWhere).toHaveBeenCalledWith(
      'refresh_token_expires_at > NOW()',
    );
  });

  it('reports a lost rotation without an unconditional session update', async () => {
    repo.query.execute.mockResolvedValue({ affected: 0 });
    await expect(
      service.rotateRefreshSession('user-1', 'old-hash', {
        refreshTokenHash: 'loser-hash',
        refreshTokenExpiresAt: new Date(),
      }),
    ).resolves.toBe(false);
    expect(repo.query.where).toHaveBeenCalledWith({
      id: 'user-1',
      refreshTokenHash: 'old-hash',
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('cleans up only the matching expired hash, never a replacement session', async () => {
    await service.clearExpiredRefreshSession('user-1', 'old-hash');
    expect(repo.query.set).toHaveBeenCalledWith({
      refreshTokenHash: null,
      refreshTokenExpiresAt: null,
    });
    expect(repo.query.where).toHaveBeenCalledWith({
      id: 'user-1',
      refreshTokenHash: 'old-hash',
    });
    expect(repo.query.andWhere).toHaveBeenCalledWith(
      '(refresh_token_expires_at IS NULL OR refresh_token_expires_at <= NOW())',
    );
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('creates accounts through the supplied transaction manager', async () => {
    const input = {
      fullName: 'Test Client',
      email: 'client@example.test',
      phone: '+963900000001',
      city: 'Damascus',
      role: 'client' as const,
      passwordHash: 'hash',
      refreshTokenHash: 'session',
      refreshTokenExpiresAt: new Date(),
    };
    const transactionalRepo = {
      create: vi.fn((value) => value),
      save: vi.fn().mockResolvedValue({ ...input, id: 'created' }),
    };
    const manager = { getRepository: vi.fn(() => transactionalRepo) };
    await expect(
      service.createAccount(input, manager as unknown as EntityManager),
    ).resolves.toMatchObject({ id: 'created' });
    expect(manager.getRepository).toHaveBeenCalledWith(User);
    expect(transactionalRepo.save).toHaveBeenCalledWith(input);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('looks up existing accounts by email or phone', async () => {
    const existing = { id: 'user-1', email: 'a@test.com' };
    repo.findOne.mockResolvedValue(existing);
    await expect(
      service.findByEmailOrPhone('a@test.com', '+963900000001'),
    ).resolves.toEqual(existing);
    expect(repo.findOne).toHaveBeenCalledWith({
      where: [{ email: 'a@test.com' }, { phone: '+963900000001' }],
    });
  });
});
