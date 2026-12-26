import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

import { AUDIBLE_ASIN_PATTERN } from '../../discover.constants';

export class DiscoverOpinionsQueryDto {
  @IsString()
  @MaxLength(500)
  @Matches(/[\p{L}\p{N}]/u)
  title!: string;

  @IsString()
  @MaxLength(255)
  @Matches(/[\p{L}\p{N}]/u)
  author!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @Matches(AUDIBLE_ASIN_PATTERN)
  audibleId?: string;

  /** "skip" writes no new AI summary: a saved one is returned, else summaryState "deferred". */
  @IsOptional()
  @IsIn(['skip'])
  summary?: 'skip';
}
