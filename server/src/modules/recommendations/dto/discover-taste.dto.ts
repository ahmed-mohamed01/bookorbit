import { IsBoolean } from 'class-validator';

export class DiscoverTasteDto {
  @IsBoolean()
  hidden!: boolean;
}
