import { IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { DISCOVERY_MUTE_KINDS, type DiscoveryMuteKind } from '@bookorbit/types';

import { CreateDiscoverDismissalDto } from './create-discover-dismissal.dto';

export class SaveDiscoverBookDto extends CreateDiscoverDismissalDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  seriesIndex?: string;
}

export class DiscoverMuteQueryDto {
  @IsIn(DISCOVERY_MUTE_KINDS)
  kind!: DiscoveryMuteKind;

  @IsString()
  @Length(1, 500)
  @Matches(/[\p{L}\p{M}\p{N}]/u)
  name!: string;
}

export class DiscoverBookStateParamDto {
  @IsString()
  @Matches(/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/i)
  workKey!: string;
}
