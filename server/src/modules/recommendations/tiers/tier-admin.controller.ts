import { Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { Permission } from '@bookorbit/types';

import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { MultipartRequest } from '../../../common/types/multipart-request';
import { TierImportService } from './tier-import.service';

@Controller('recommendations/tier-lists')
export class TierAdminController {
  constructor(private readonly tiers: TierImportService) {}

  @Get('status')
  @RequirePermission(Permission.ManageAppSettings)
  status() {
    return this.tiers.status();
  }

  @Post('import')
  @RequirePermission(Permission.ManageAppSettings)
  @HttpCode(HttpStatus.OK)
  import(@Req() request: MultipartRequest) {
    return this.tiers.import(request);
  }
}
