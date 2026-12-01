import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ReviewVerificationRequest } from '../admin/review-verification.dto.js';
import { RegisterProviderRequest } from '../auth/auth.dto.js';
import { UpdateProviderRequest } from '../providers/provider-profile.dto.js';
import { UpdateUserRequest } from '../users/update-user.dto.js';
import { CreatePostRequest, FilterPostsQueryDto } from './post-requests.dto.js';

const body = {
  categoryId: '11111111-1111-4111-8111-111111111111',
  description: 'A valid service description',
  city: 'Riyadh',
  area: 'Test Area',
  timingType: 'asap',
  expiresAt: '2099-01-01T12:00:00.000Z',
};

describe('CreatePostRequest price validation', () => {
  const validate = (maxPrice: unknown) =>
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }).transform(
      { ...body, maxPrice },
      { type: 'body', metatype: CreatePostRequest },
    );

  it.each([
    1e-7,
    1.2e-7,
    5e-324,
    0.001,
    12.345,
    0,
    -1,
    '12.50',
    null,
    {},
    NaN,
    Infinity,
    10000000000,
  ])(
    'rejects invalid price %s as 400 without throwing a validator TypeError',
    async (price) => {
      await expect(validate(price)).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it.each([0.01, 0.1, 1, 12.34, 1000, 9999999999.99])(
    'accepts valid price %s',
    async (price) => {
      await expect(validate(price)).resolves.toMatchObject({ maxPrice: price });
    },
  );
});

describe('NUL characters in text', () => {
  const pipe = new ValidationPipe({ transform: true });
  const post = { ...body, maxPrice: 10 };
  const registration = {
    fullName: 'Test Provider',
    email: 'provider@example.test',
    phone: '0500000000',
    city: 'Riyadh',
    password: 'StrongTestPass123!',
  };
  const review = { status: 'rejected', documentVersion: 'a'.repeat(64) };

  it.each([
    [CreatePostRequest, post, 'description'],
    [CreatePostRequest, post, 'city'],
    [CreatePostRequest, post, 'area'],
    [CreatePostRequest, post, 'exactAddress'],
    [RegisterProviderRequest, registration, 'fullName'],
    [RegisterProviderRequest, registration, 'email'],
    [RegisterProviderRequest, registration, 'phone'],
    [RegisterProviderRequest, registration, 'city'],
    [RegisterProviderRequest, registration, 'bio'],
    [UpdateUserRequest, {}, 'fullName'],
    [UpdateUserRequest, {}, 'city'],
    [UpdateUserRequest, {}, 'avatarUrl'],
    [UpdateProviderRequest, {}, 'bio'],
    [ReviewVerificationRequest, review, 'reason'],
    [FilterPostsQueryDto, {}, 'city'],
  ])('%o rejects NUL in text (%o, %s)', async (metatype, valid, field) => {
    const value =
      field === 'email'
        ? 'a\0b@example.test'
        : field === 'avatarUrl'
          ? 'https://example.com/a\0b'
          : 'valid text\0';
    await expect(
      pipe.transform({ ...valid, [field]: value }, { type: 'body', metatype }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        { ...valid, [field]: value.replace('\0', '') },
        { type: 'body', metatype },
      ),
    ).resolves.toBeDefined();
  });

  it('does not restrict password contents', async () => {
    await expect(
      pipe.transform(
        { ...registration, password: 'StrongTest\0Pass' },
        { type: 'body', metatype: RegisterProviderRequest },
      ),
    ).resolves.toBeDefined();
  });
});

describe.each(['minPrice', 'maxPrice'] as const)(
  'FilterPostsQueryDto %s',
  (field) => {
    const parse = (value: unknown): Promise<FilterPostsQueryDto> =>
      new ValidationPipe({ transform: true }).transform(
        { [field]: value },
        { type: 'query', metatype: FilterPostsQueryDto },
      );

    it.each(['', ' ', '\t '])('ignores blank value %j', async (value) => {
      expect((await parse(value))[field]).toBeUndefined();
    });

    it.each([
      ['0', 0],
      ['12.5', 12.5],
    ])('converts %j to a number', async (value, expected) => {
      expect((await parse(value))[field]).toBe(expected);
    });

    it.each(['abc', '-1', 'Infinity', ['1', '2']])(
      'rejects invalid value %j',
      async (value) => {
        await expect(parse(value)).rejects.toBeInstanceOf(BadRequestException);
      },
    );
  },
);
