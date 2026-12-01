import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { JwtPayload } from '@absher/common';
import type { PostStatus } from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { UsersService } from '../users/users.service.js';
import { JobPost } from './entities/job-post.entity.js';
import { PostsService } from './posts.service.js';

const owner: JwtPayload = {
  sub: 'owner',
  email: 'owner@example.com',
  role: 'client',
};
const assigned: JwtPayload = {
  sub: 'assigned',
  email: 'assigned@example.com',
  role: 'provider',
};
const stranger: JwtPayload = {
  sub: 'stranger',
  email: 'stranger@example.com',
  role: 'provider',
};
const statuses: PostStatus[] = [
  'open',
  'assigned',
  'on_the_way',
  'in_progress',
  'completed',
  'cancelled',
];

describe('Post response privacy', () => {
  let service: PostsService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PostsService,
        { provide: getRepositoryToken(JobPost), useValue: {} },
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: {} },
      ],
    }).compile();
    service = module.get(PostsService);
  });

  it.each(statuses)(
    'masks fields for the correct viewers while %s',
    (status) => {
      const post = Object.assign(new JobPost(), {
        status,
        clientId: owner.sub,
        assignedProviderId: assigned.sub,
        client: { phone: 'client phone' },
        assignedProvider: { phone: 'provider phone' },
        category: { id: 'category' },
        createdAt: new Date(0),
        maxPrice: '10.00',
        timingType: 'scheduled',
        exactAddress: 'Private address',
        latitude: '24.7',
        longitude: '46.7',
      });
      const disclosed = ['assigned', 'on_the_way', 'in_progress'].includes(
        status,
      );
      const hidden = {
        counterpartyPhone: null,
        exactAddress: null,
        latitude: null,
        longitude: null,
      };
      expect(service.toPostResponseDto(post, stranger, 2)).toMatchObject(
        hidden,
      );
      expect(service.toPostResponseDto(post, owner, 2)).toMatchObject({
        counterpartyPhone: disclosed ? 'provider phone' : null,
        exactAddress: 'Private address',
        latitude: 24.7,
        longitude: 46.7,
      });
      expect(
        service.toPostResponseDto(post, { ...stranger, role: 'admin' }, 2),
      ).toMatchObject(hidden);
      expect(service.toPostResponseDto(post, assigned, 2)).toMatchObject(
        disclosed
          ? {
              counterpartyPhone: 'client phone',
              exactAddress: 'Private address',
              latitude: 24.7,
              longitude: 46.7,
            }
          : hidden,
      );
    },
  );
});
