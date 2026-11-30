import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreatePostRequest } from './post-requests.dto.js';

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
