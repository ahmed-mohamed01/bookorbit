import { IsBoolean } from 'class-validator';

export class DiscoverFeelRankingDto {
  @IsBoolean()
  enabled!: boolean;
}
