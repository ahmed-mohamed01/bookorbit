import type { DiscoverBrowseGroup, DiscoverBrowseSort } from '@bookorbit/types';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { AWARDS, type AwardId } from '../awards/award.config';

const sorts = ['newest', 'oldest', 'source'] as const satisfies readonly DiscoverBrowseSort[];
const groups = ['readers', 'critics', 'awards'] as const satisfies readonly DiscoverBrowseGroup[];
const awardIds = AWARDS.map(({ id }) => id);

/** A group or award this server does not know must not cost the client the whole page. */
function knownOrAbsent(known: readonly string[]) {
  return ({ value }: { value: unknown }): unknown => (typeof value === 'string' && known.includes(value) ? value : undefined);
}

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
  @Transform(knownOrAbsent(groups))
  group?: DiscoverBrowseGroup;

  @IsOptional()
  @Transform(knownOrAbsent(awardIds))
  award?: AwardId;

  /** An array written with brackets arrives under its own name, which would otherwise be refused as unknown. */
  @IsOptional()
  @Transform(() => undefined)
  'group[]'?: undefined;

  @IsOptional()
  @Transform(() => undefined)
  'award[]'?: undefined;
}
