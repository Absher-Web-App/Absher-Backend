import { registerAs } from '@nestjs/config';
import { parseRedisUrl } from '@absher/common';

export const redisConfig = registerAs('redis', () => parseRedisUrl());
