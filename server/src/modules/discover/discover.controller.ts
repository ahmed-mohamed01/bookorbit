import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import type { DiscoverResponse } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { DiscoverService } from './discover.service';
import { CreateDiscoverDismissalDto } from './dto/create-discover-dismissal.dto';
import { DiscoverDismissalParamDto } from './dto/discover-dismissal-param.dto';

@Controller('discover')
export class DiscoverController {
  constructor(private readonly discover: DiscoverService) {}

  @Get()
  get(@CurrentUser() user: RequestUser): Promise<DiscoverResponse> {
    return this.discover.get(user);
  }

  @Post('dismissals')
  dismiss(@Body() dto: CreateDiscoverDismissalDto, @CurrentUser() user: RequestUser): Promise<{ workKey: string }> {
    return this.discover.dismiss(user, dto);
  }

  @Delete('dismissals/:workKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  undoDismissal(@Param() params: DiscoverDismissalParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.discover.undoDismissal(user, params.workKey.toLowerCase());
  }
}
