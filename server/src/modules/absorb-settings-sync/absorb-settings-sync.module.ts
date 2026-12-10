import { Module } from '@nestjs/common';

import { DbModule } from '../../db/db.module';
import { AppSettingsModule } from '../app-settings/app-settings.module';
import { UserPreferencesRepository } from '../user-preferences/user-preferences.repository';
import { AbsorbSettingsSyncSchemaBootstrapService } from './absorb-settings-sync-schema-bootstrap.service';
import { AbsorbSettingsSyncAdminController, AbsorbSettingsSyncController } from './absorb-settings-sync.controller';
import { AbsorbSettingsSyncRepository } from './absorb-settings-sync.repository';
import { AbsorbSettingsSyncService } from './absorb-settings-sync.service';

/** Fork: one Absorb app settings blob per user. See FORK_MAINTENANCE.md. */
@Module({
  imports: [AppSettingsModule, DbModule],
  controllers: [AbsorbSettingsSyncController, AbsorbSettingsSyncAdminController],
  providers: [UserPreferencesRepository, AbsorbSettingsSyncRepository, AbsorbSettingsSyncService, AbsorbSettingsSyncSchemaBootstrapService],
})
export class AbsorbSettingsSyncModule {}
