import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

import { DiscoverWorkDto } from './create-discover-dismissal.dto';

/** The liked pick as shown. The server keys it from its title and authors, as it does a dismissal. */
export class CreateDiscoverLikeDto extends DiscoverWorkDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{32}$/i)
  workKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  audibleId?: string;
}
