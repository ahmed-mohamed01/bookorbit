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

  /**
   * "skip" writes no new AI summary: a saved one is returned, else summaryState "deferred". A saved one that has not
   * read a kind of source with text now also comes with "deferred": ask again without "skip" for the new one, and show its text
   * until then. After a failed try, or at a limit, it comes with "ready".
   */
  @IsOptional()
  @IsIn(['skip'])
  summary?: 'skip';

  @IsOptional()
  @IsIn(['critics'])
  recheck?: 'critics';
}
