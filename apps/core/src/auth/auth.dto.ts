import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  Validate,
  ValidatorConstraint,
} from 'class-validator';
import { NoNulCharacters, type UserRole } from '@absher/common';
import type { User } from '../users/entities/user.entity.js';

const normalizeEmail = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

@ValidatorConstraint({ name: 'bcryptPasswordLength' })
class BcryptPasswordLength {
  validate(value: unknown): boolean {
    return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 72;
  }
}

export class RegisterClientRequest {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @IsString()
  @Length(2, 100)
  @NoNulCharacters()
  fullName: string;

  @ApiProperty({ format: 'email' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;

  @ApiProperty({ minLength: 8, maxLength: 20 })
  @IsString()
  @Length(8, 20)
  @NoNulCharacters()
  phone: string;

  @ApiProperty({ minLength: 2, maxLength: 60 })
  @IsString()
  @Length(2, 60)
  @NoNulCharacters()
  city: string;

  @ApiProperty({
    format: 'password',
    minLength: 8,
    maxLength: 72,
    description: 'At most 72 UTF-8 bytes.',
  })
  @IsString()
  @Length(8, 72)
  @Validate(BcryptPasswordLength, {
    message: 'password must not exceed 72 UTF-8 bytes',
  })
  password: string;
}

export class RegisterProviderRequest extends RegisterClientRequest {
  @ApiProperty({
    type: String,
    required: false,
    nullable: true,
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @NoNulCharacters()
  bio?: string | null;
}

export class RegistrationOtpResponse {
  @ApiProperty({ format: 'email' })
  email: string;

  @ApiProperty({ example: 600 })
  expiresInSeconds: number;

  @ApiProperty({ example: 60 })
  resendCooldownSeconds: number;
}

export class VerifyRegistrationRequest {
  @ApiProperty({ format: 'email' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit number' })
  code: string;
}

export class ResendRegistrationCodeRequest {
  @ApiProperty({ format: 'email' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;
}

export class LoginRequest {
  @ApiProperty({ format: 'email' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;

  @ApiProperty({ format: 'password' })
  @IsString()
  password: string;
}

export class ForgotPasswordRequest {
  @ApiProperty({ format: 'email' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;
}

export class VerifyResetCodeRequest {
  @ApiProperty({ format: 'email' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit number' })
  code: string;
}

export class VerifyResetCodeResponse {
  @ApiProperty()
  resetToken: string;
}

export class ResetPasswordRequest {
  @ApiProperty()
  @IsString()
  @Length(16, 256)
  @NoNulCharacters()
  resetToken: string;

  @ApiProperty({
    format: 'password',
    minLength: 8,
    maxLength: 72,
    description: 'At most 72 UTF-8 bytes.',
  })
  @IsString()
  @Length(8, 72)
  @Validate(BcryptPasswordLength, {
    message: 'password must not exceed 72 UTF-8 bytes',
  })
  password: string;
}

export class AccessTokenResponse {
  @ApiProperty()
  accessToken: string;

  @ApiProperty({ example: 900 })
  expiresIn: number;
}

export class UserResponse {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  fullName: string;

  @ApiProperty({ format: 'email' })
  email: string;

  @ApiProperty()
  phone: string;

  @ApiProperty({ enum: ['client', 'provider', 'admin'] })
  role: UserRole;

  @ApiProperty()
  city: string;

  @ApiProperty({ type: String, format: 'uri', nullable: true, required: false })
  avatarUrl: string | null;

  @ApiProperty()
  isSuspended: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  static from(user: User): UserResponse {
    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      city: user.city,
      avatarUrl: user.avatarUrl ?? null,
      isSuspended: user.isSuspended,
      createdAt: user.createdAt.toISOString(),
    };
  }
}

export class AuthResponse extends AccessTokenResponse {
  @ApiProperty({ type: UserResponse })
  user: UserResponse;
}
