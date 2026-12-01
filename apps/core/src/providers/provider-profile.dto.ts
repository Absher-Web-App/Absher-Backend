import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { NoNulCharacters } from '@absher/common';
import type { VerificationStatus } from '@absher/contracts';
import type { ProviderProfile } from './entities/provider-profile.entity.js';

export class UpdateProviderRequest {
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

export class ProviderPublicProfileResponse {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty() fullName: string;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, format: 'uri', nullable: true, required: false })
  avatarUrl: string | null;
  @ApiProperty({ type: String, nullable: true, required: false }) bio:
    string | null;
  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verificationStatus: VerificationStatus;
  @ApiProperty() avgRating: number;
  @ApiProperty() completedJobsCount: number;

  static from(profile: ProviderProfile): ProviderPublicProfileResponse {
    return {
      userId: profile.userId,
      fullName: profile.user.fullName,
      city: profile.user.city,
      avatarUrl: profile.user.avatarUrl,
      bio: profile.bio,
      verificationStatus: profile.verificationStatus,
      avgRating: Number(profile.avgRating),
      completedJobsCount: profile.completedJobsCount,
    };
  }
}

export class MyProviderProfileResponse extends ProviderPublicProfileResponse {
  @ApiProperty() hasIdDocument: boolean;
  @ApiProperty({ type: String, nullable: true, required: false })
  verificationRejectionReason: string | null;

  static from(profile: ProviderProfile): MyProviderProfileResponse {
    return {
      ...ProviderPublicProfileResponse.from(profile),
      hasIdDocument: Boolean(profile.idDocumentUrl),
      verificationRejectionReason: profile.verificationRejectionReason,
    };
  }
}
