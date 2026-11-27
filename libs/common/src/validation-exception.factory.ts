import { BadRequestException, type ValidationError } from '@nestjs/common';

const toFieldErrors = (
  errors: ValidationError[],
  parent = '',
): { field: string; message: string }[] =>
  errors.flatMap((e) => {
    const field = parent ? `${parent}.${e.property}` : e.property;
    const own = e.constraints
      ? [{ field, message: Object.values(e.constraints).join(', ') }]
      : [];
    return [...own, ...toFieldErrors(e.children ?? [], field)];
  });

export const validationExceptionFactory = (
  errors: ValidationError[],
): BadRequestException =>
  new BadRequestException({
    code: 'VALIDATION_FAILED',
    message: 'Request payload is invalid',
    details: toFieldErrors(errors),
  });
