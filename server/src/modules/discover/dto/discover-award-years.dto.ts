import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import { AWARDS, type AwardId } from '../awards/award.config';

const awardIds = AWARDS.map(({ id }) => id);

function integerQuery({ value }: { value: unknown }): unknown {
  return typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
}

export class DiscoverAwardParamDto {
  @IsIn(awardIds)
  awardId!: AwardId;
}

export class DiscoverAwardYearsQueryDto {
  @IsOptional()
  @Transform(integerQuery)
  @IsInt()
  @Min(Number.MIN_SAFE_INTEGER)
  @Max(Number.MAX_SAFE_INTEGER)
  from?: number;

  @IsOptional()
  @Transform(integerQuery)
  @IsInt()
  @Min(1)
  @Max(8)
  limit?: number;
}
