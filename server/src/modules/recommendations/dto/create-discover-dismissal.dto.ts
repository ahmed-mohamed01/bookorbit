import { ArrayMaxSize, IsArray, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export class CreateDiscoverDismissalDto {
  @IsString()
  @Length(1, 500)
  @Matches(/[\p{L}\p{Nd}]/u, { message: 'title must contain a letter or digit' })
  title!: string;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  authors!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  seriesName?: string;
}
