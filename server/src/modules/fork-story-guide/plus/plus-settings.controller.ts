import { Body, Controller, Get, Put } from '@nestjs/common';
import { AuditAction, AuditResource, Permission, type ForkStoryGuideSettings } from '@bookorbit/types';
import { IsBoolean, IsIn } from 'class-validator';
import { InteractiveOnly } from '../../../common/decorators/api-key-policy.decorator';
import { Auditable } from '../../../common/decorators/auditable.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { STORY_GUIDE_MODES, StoryGuidePlusSettingsService } from './plus-settings.service';

export class UpdateStoryGuidePlusSettingsDto implements ForkStoryGuideSettings {
  @IsIn(STORY_GUIDE_MODES)
  pipeline!: ForkStoryGuideSettings['pipeline'];

  @IsBoolean()
  cards!: boolean;
}

@Controller('app-settings/story-guide')
@RequirePermission(Permission.ManageAppSettings)
@InteractiveOnly()
export class StoryGuidePlusSettingsController {
  constructor(private readonly settings: StoryGuidePlusSettingsService) {}

  @Get()
  get() {
    return this.settings.get();
  }

  @Put()
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Updated story guide settings' })
  update(@Body() settings: UpdateStoryGuidePlusSettingsDto) {
    return this.settings.update(settings);
  }
}
