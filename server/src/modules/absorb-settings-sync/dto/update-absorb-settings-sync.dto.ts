import { IsBoolean } from 'class-validator';
import type { UpdateAbsorbSettingsSyncPayload } from '@bookorbit/types';

export class UpdateAbsorbSettingsSyncDto implements UpdateAbsorbSettingsSyncPayload {
  @IsBoolean()
  enabled!: boolean;
}
