import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

export class DiscoverLatestCardParamDto {
  @IsString()
  @Matches(/^(list|award|made|web):[a-z0-9:/._-]{1,300}$/i)
  cardId!: string;
}

export class DiscoverLatestPageQueryDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value))
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  page = 1;
}

export class DiscoverLatestQueryDto {
  @IsOptional()
  @IsIn(['0', '1'])
  books?: '0' | '1';
}

export class DiscoverSavedQueryDto extends DiscoverLatestPageQueryDto {
  @IsOptional()
  @IsIn(['0', '1'])
  books?: '0' | '1';
}
