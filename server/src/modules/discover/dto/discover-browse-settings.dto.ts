import { IsArray, IsInt, IsString, Max, Min, ValidateIf } from 'class-validator';

export class DiscoverBrowseSettingsDto {
  @IsArray()
  @IsString({ each: true })
  sourcesOff!: string[];

  @IsArray()
  @IsString({ each: true })
  awardsOff!: string[];

  @IsInt()
  pageSize!: number;

  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  libraryId!: number | null;
}
