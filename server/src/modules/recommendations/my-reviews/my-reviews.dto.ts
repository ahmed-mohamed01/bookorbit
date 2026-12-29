import { IsBoolean } from 'class-validator';
import type { DiscoverMyReviewsSettings } from '@bookorbit/types';

export class MyReviewsSettingsDto implements Pick<DiscoverMyReviewsSettings, 'enabled'> {
  @IsBoolean()
  enabled!: boolean;
}
