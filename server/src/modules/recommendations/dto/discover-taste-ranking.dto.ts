import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { MAX_MODEL_CHARACTERS } from '../tastes/taste-settings.service';

const MAX_ID = 2_147_483_647;

/** What is left out keeps its saved value; null clears the connection or the model. */
export class DiscoverTasteRankingDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  connectionId?: number | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(MAX_MODEL_CHARACTERS)
  model?: string | null;
}
