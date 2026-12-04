import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsNumber, IsOptional, IsString, MaxLength, Min, ValidateNested } from 'class-validator';
import type { ForkStoryGuidePeekPlace, ForkStoryGuidePeekRequest } from '@bookorbit/types';

/** A fact info box lists at most a cause, a first mention and a handful of later ones. */
export const MAX_PEEK_PLACES = 12;

export class StoryGuidePeekPlaceDto implements ForkStoryGuidePeekPlace {
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  book?: number;

  @IsInt()
  @Min(0)
  s!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  o?: number;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  q?: string;
}

export class StoryGuidePeekRequestDto implements ForkStoryGuidePeekRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PEEK_PLACES)
  @ValidateNested({ each: true })
  @Type(() => StoryGuidePeekPlaceDto)
  places!: StoryGuidePeekPlaceDto[];
}
