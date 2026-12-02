import { ValidateBy } from 'class-validator';

/**
 * PostgreSQL text cannot store U+0000. Use on text sent to the database, but
 * not on passwords: they are hashed, and their contents must not be restricted.
 */
export function NoNulCharacters(): PropertyDecorator {
  return ValidateBy({
    name: 'noNulCharacters',
    validator: {
      validate: (value: unknown) =>
        typeof value !== 'string' || !value.includes('\0'),
      defaultMessage: (args) =>
        `${args?.property ?? 'value'} must not contain NUL characters`,
    },
  });
}
