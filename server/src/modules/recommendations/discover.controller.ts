import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import type {
  DiscoverAwardsResponse,
  DiscoverAwardYearsResponse,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverHeaderPage,
  DiscoverLibraryAwardsResponse,
  DiscoverOpinionsResponse,
  RecommendationsResponse,
} from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { LibraryAwardsService } from './awards/library-awards.service';
import { DiscoverBrowseService } from './browse/discover-browse.service';
import { RecommendationsService } from './discover.service';
import { CreateDiscoverDismissalDto } from './dto/create-discover-dismissal.dto';
import { CreateDiscoverLikeDto } from './dto/create-discover-like.dto';
import { CreateDiscoverRateSkipDto } from './dto/create-discover-rate-skip.dto';
import { DiscoverAwardParamDto, DiscoverAwardYearsQueryDto } from './dto/discover-award-years.dto';
import { DiscoverBrowseQueryDto, DiscoverHeaderQueryDto } from './dto/discover-browse-query.dto';
import { DiscoverBrowseSettingsDto } from './dto/discover-browse-settings.dto';
import { DiscoverDismissalParamDto } from './dto/discover-dismissal-param.dto';
import { DiscoverOpinionsQueryDto } from './opinions/dto/discover-opinions-query.dto';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';

@Controller('recommendations')
export class RecommendationsController {
  constructor(
    private readonly discover: RecommendationsService,
    private readonly opinionsService: DiscoverOpinionsService,
    private readonly discoverBrowse: DiscoverBrowseService,
    private readonly libraryAwards: LibraryAwardsService,
  ) {}

  @Get('opinions')
  opinions(@Query() { summary, ...book }: DiscoverOpinionsQueryDto, @CurrentUser() user: RequestUser): Promise<DiscoverOpinionsResponse> {
    return this.opinionsService.get(book, user.id, summary === 'skip');
  }

  @Get()
  get(@CurrentUser() user: RequestUser): Promise<RecommendationsResponse> {
    return this.discover.get(user);
  }

  @Get('browse')
  browse(@CurrentUser() user: RequestUser, @Query() query: DiscoverBrowseQueryDto): Promise<DiscoverBrowseResponse> {
    return this.discoverBrowse.browse(user, query);
  }

  @Get('browse/headers/:id')
  browseHeader(@CurrentUser() user: RequestUser, @Param('id') id: string, @Query() query: DiscoverHeaderQueryDto): Promise<DiscoverHeaderPage> {
    return this.discoverBrowse.header(user, id, query);
  }

  @Get('settings')
  getSettings(@CurrentUser() user: RequestUser): Promise<DiscoverBrowseSettings> {
    return this.discoverBrowse.getSettings(user.id);
  }

  @Put('settings')
  saveSettings(@Body() dto: DiscoverBrowseSettingsDto, @CurrentUser() user: RequestUser): Promise<DiscoverBrowseSettings> {
    return this.discoverBrowse.saveSettings(user.id, dto);
  }

  @Get('awards')
  awards(@CurrentUser() user: RequestUser): Promise<DiscoverAwardsResponse> {
    return this.discover.getAwards(user);
  }

  @Get('library-awards')
  libraryAwardsForReader(@CurrentUser() user: RequestUser): Promise<DiscoverLibraryAwardsResponse> {
    return this.libraryAwards.get(user);
  }

  @Get('awards/:awardId/years')
  awardYears(
    @Param() { awardId }: DiscoverAwardParamDto,
    @Query() { from, limit = 4 }: DiscoverAwardYearsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<DiscoverAwardYearsResponse> {
    return this.discover.getAwardYears(awardId, from, limit, user);
  }

  @Post('dismissals')
  dismiss(@Body() dto: CreateDiscoverDismissalDto, @CurrentUser() user: RequestUser): Promise<{ workKey: string }> {
    return this.discover.dismiss(user, dto);
  }

  @Post('rate-skips')
  @HttpCode(HttpStatus.NO_CONTENT)
  skipRate(@Body() { bookId }: CreateDiscoverRateSkipDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.discover.skipRate(user, bookId);
  }

  @Delete('dismissals/:workKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  undoDismissal(@Param() params: DiscoverDismissalParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.discover.undoDismissal(user, params.workKey.toLowerCase());
  }

  @Post('likes')
  like(@Body() { title, authors, seriesName, audibleId }: CreateDiscoverLikeDto, @CurrentUser() user: RequestUser): Promise<{ workKey: string }> {
    return this.discover.like(user, { title, authors, seriesName, audibleId });
  }

  @Delete('likes/:workKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  undoLike(@Param() params: DiscoverDismissalParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.discover.undoLike(user, params.workKey.toLowerCase());
  }
}
