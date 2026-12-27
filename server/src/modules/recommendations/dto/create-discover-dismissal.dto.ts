import { ArrayMaxSize, IsArray, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

import { AUDIBLE_ID } from '../reader-state/reader-work';

export class DiscoverWorkDto {
  @IsString()
  @Length(1, 500)
  @Matches(/[\p{L}\p{Nd}]/u, { message: 'title must contain a letter or digit' })
  title!: string;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  authors!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  seriesName?: string;
}

export class CreateDiscoverDismissalDto extends DiscoverWorkDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Matches(/^(?:https?:\/\/|\/api\/v1\/)/i)
  coverUrl?: string;

  @IsOptional()
  @Matches(AUDIBLE_ID)
  audibleId?: string;
}
