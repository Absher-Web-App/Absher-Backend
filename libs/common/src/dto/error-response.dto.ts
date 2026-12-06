import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ErrorDetailDto {
  @ApiProperty({ example: 'offeredPrice' })
  field: string;

  @ApiProperty({ example: 'offeredPrice must not exceed post maxPrice' })
  message: string;
}

export class ErrorBodyDto {
  @ApiProperty({ example: 'VALIDATION_FAILED' })
  code: string;

  @ApiProperty({ example: 'Request payload is invalid' })
  message: string;

  @ApiPropertyOptional({ example: 42 })
  retryAfterSeconds?: number;

  @ApiProperty({ type: [ErrorDetailDto] })
  details: ErrorDetailDto[];
}

export class ErrorResponseDto {
  @ApiProperty({ type: ErrorBodyDto })
  error: ErrorBodyDto;
}
