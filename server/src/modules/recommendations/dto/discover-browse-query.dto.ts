import type { DiscoverBrowseGroup, DiscoverBrowseSort } from '@bookorbit/types';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { AWARDS, type AwardId } from '../awards/award.config';

const sorts = ['newest', 'oldest', 'source'] as const satisfies readonly DiscoverBrowseSort[];
const groups = ['readers', 'critics', 'awards'] as const satisfies readonly DiscoverBrowseGroup[];
const awardIds = AWARDS.map(({ id }) => id);

function integerQuery({ value }: { value: unknown }): unknown {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}

export class DiscoverHeaderQueryDto {
  @Transform(integerQuery)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  page = 1;

  @IsString()
  @MaxLength(300)
  q = '';
}

export class DiscoverBrowseQueryDto extends DiscoverHeaderQueryDto {
  @IsIn(sorts)
  sort: DiscoverBrowseSort = 'newest';

  @IsOptional()
  @Transform(integerQuery)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  library?: number;

  @IsOptional()
  @IsIn(['1'])
  fullPersonal?: '1';

  /** Every award year has its own header, and the lists and awards of one year come together. */
  @IsOptional()
  @IsIn(['1'])
  byYear?: '1';

  /** Sent by clients that know the source. Older apps drop its rows, which would leave them empty pages. */
  @IsOptional()
  @IsIn(['1'])
  collider?: '1';

  @IsOptional()
  @IsIn(groups)
  group?: DiscoverBrowseGroup;

  @IsOptional()
  @IsIn(awardIds)
  award?: AwardId;
}
