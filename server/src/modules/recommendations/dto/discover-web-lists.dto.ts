import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';

import {
  WEB_MAX_INTERVAL_HOURS,
  WEB_MAX_LOCAL_TIMEOUT_SECONDS,
  WEB_MAX_QUERIES,
  WEB_MIN_INTERVAL_HOURS,
  WEB_MIN_LOCAL_TIMEOUT_SECONDS,
} from '../web/web-lists.config';
import { DISCOVER_AI_JOBS, type DiscoverAiJob } from '../web/web-lists.settings';

/** Every field is optional: what is left out keeps its saved value. A URL set to null turns that server off. */
export class DiscoverWebListsSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  searchUrl?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  modelUrl?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^[\w.:/-]{1,100}$/)
  model?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DISCOVER_AI_JOBS.length)
  @IsIn(DISCOVER_AI_JOBS, { each: true })
  localJobs?: DiscoverAiJob[];

  @IsOptional()
  @IsInt()
  @Min(WEB_MIN_LOCAL_TIMEOUT_SECONDS)
  @Max(WEB_MAX_LOCAL_TIMEOUT_SECONDS)
  localTimeoutSeconds?: number;

  @IsOptional()
  @IsInt()
  @Min(WEB_MIN_INTERVAL_HOURS)
  @Max(WEB_MAX_INTERVAL_HOURS)
  intervalHours?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(WEB_MAX_QUERIES)
  queriesPerRun?: number;

  @IsOptional()
  @IsBoolean()
  collider?: boolean;
}
