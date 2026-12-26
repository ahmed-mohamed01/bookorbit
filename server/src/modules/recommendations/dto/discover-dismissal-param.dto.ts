import { IsString, Matches } from 'class-validator';

export class DiscoverDismissalParamDto {
  @IsString()
  @Matches(/^[a-f0-9]{32}$/i)
  workKey!: string;
}
