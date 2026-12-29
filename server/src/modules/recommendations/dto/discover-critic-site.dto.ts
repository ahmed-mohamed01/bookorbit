import { IsBoolean, IsIn } from 'class-validator';

import { CRITIC_SITE_NAMES, type CriticSite } from '../critics/critic-site';

export class DiscoverCriticSiteDto {
  @IsIn(CRITIC_SITE_NAMES)
  site!: CriticSite;

  @IsBoolean()
  enabled!: boolean;
}
