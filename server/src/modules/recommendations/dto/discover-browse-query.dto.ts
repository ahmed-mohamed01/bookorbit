import type { DiscoverBrowseSort } from '@bookorbit/types';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

const sorts = ['newest', 'oldest', 'source'] as const satisfies readonly DiscoverBrowseSort[];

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
}
