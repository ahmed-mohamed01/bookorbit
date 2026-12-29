import { IsUUID } from 'class-validator';

export class DiscoverTasteParamDto {
  @IsUUID()
  id!: string;
}
