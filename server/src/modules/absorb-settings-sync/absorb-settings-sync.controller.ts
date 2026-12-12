import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Put } from '@nestjs/common';
import { AuditAction, AuditResource, Permission } from '@bookorbit/types';
import type {
  AbsorbSettingsSyncAdminState,
  AbsorbSettingsSyncDocument,
  AbsorbSettingsSyncPurgeResult,
  AbsorbSettingsSyncVersionList,
} from '@bookorbit/types';

import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { UpsertUserPreferenceDto } from '../user-preferences/dto/upsert-user-preference.dto';
import { AbsorbSettingsSyncService } from './absorb-settings-sync.service';
import { UpdateAbsorbSettingsSyncDto } from './dto/update-absorb-settings-sync.dto';

@Controller('absorb-settings-sync')
export class AbsorbSettingsSyncController {
  constructor(private readonly sync: AbsorbSettingsSyncService) {}

  @Get()
  get(@CurrentUser() user: RequestUser): Promise<AbsorbSettingsSyncDocument> {
    return this.sync.get(user.id);
  }

  @Get('versions')
  listVersions(@CurrentUser() user: RequestUser): Promise<AbsorbSettingsSyncVersionList> {
    return this.sync.listVersions(user.id);
  }

  @Get('versions/:id')
  getVersion(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<AbsorbSettingsSyncDocument> {
    return this.sync.getVersion(user.id, id);
  }

  @Delete('versions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteVersion(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<void> {
    await this.sync.deleteVersion(user.id, id);
  }

  @Put()
  @HttpCode(HttpStatus.NO_CONTENT)
  async put(@Body() dto: UpsertUserPreferenceDto, @CurrentUser() user: RequestUser): Promise<void> {
    await this.sync.put(user.id, dto.settings);
  }
}

@Controller('absorb-settings-sync/admin')
@RequirePermission(Permission.ManageAppSettings)
export class AbsorbSettingsSyncAdminController {
  constructor(private readonly sync: AbsorbSettingsSyncService) {}

  @Get()
  getState(): Promise<AbsorbSettingsSyncAdminState> {
    return this.sync.getAdminState();
  }

  @Patch()
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: 'Turned Lectern settings sync on or off',
  })
  update(@Body() dto: UpdateAbsorbSettingsSyncDto, @CurrentUser() user: RequestUser): Promise<AbsorbSettingsSyncAdminState> {
    return this.sync.setEnabled(user, dto.enabled);
  }

  @Delete('users/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: "Purged one user's stored Lectern settings",
  })
  async purgeUser(@Param('userId', ParseIntPipe) userId: number, @CurrentUser() user: RequestUser): Promise<void> {
    await this.sync.purgeUser(user, userId);
  }

  @Delete('users')
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: "Purged every user's stored Lectern settings",
  })
  purgeAll(@CurrentUser() user: RequestUser): Promise<AbsorbSettingsSyncPurgeResult> {
    return this.sync.purgeAll(user);
  }
}
