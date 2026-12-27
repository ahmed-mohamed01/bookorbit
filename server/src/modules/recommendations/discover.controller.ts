import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import type {
  DiscoverAwardsResponse,
  DiscoverDismissalsResponse,
  DiscoverSavedResponse,
  DiscoveryMute,
  DiscoverAwardYearsResponse,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverHeaderPage,
  DiscoverLatestCardPage,
  DiscoverLatestResponse,
  DiscoverLibraryAwardsResponse,
  DiscoverListsResponse,
  DiscoverOpinionsResponse,
  RecommendationsResponse,
} from '@bookorbit/types';
import { Permission } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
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
import { DiscoverFeelRankingDto } from './dto/discover-feel-ranking.dto';
import { DiscoverLatestCardParamDto, DiscoverLatestPageQueryDto, DiscoverLatestQueryDto, DiscoverSavedQueryDto } from './dto/discover-latest.dto';
import { DiscoverBookStateParamDto, DiscoverMuteQueryDto, SaveDiscoverBookDto } from './dto/discover-reader-state.dto';
import { ReaderStateService } from './reader-state/reader-state.service';
import { DiscoverWebListsSettingsDto } from './dto/discover-web-lists.dto';
import { LatestFeedService } from './latest/latest-feed.service';
import { DiscoverOpinionsQueryDto } from './opinions/dto/discover-opinions-query.dto';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';
import type { WebListsSettings } from './web/web-lists.settings';
import { WebListsService, type WebListsStatus } from './web/web-lists.service';

@Controller('recommendations')
export class RecommendationsController {
  constructor(
    private readonly discover: RecommendationsService,
    private readonly opinionsService: DiscoverOpinionsService,
    private readonly discoverBrowse: DiscoverBrowseService,
    private readonly libraryAwards: LibraryAwardsService,
    private readonly latestFeed: LatestFeedService,
    private readonly webLists: WebListsService,
    private readonly readerState: ReaderStateService,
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

  @Get('feel-ranking')
  @RequirePermission(Permission.ManageAppSettings)
  async feelRanking(): Promise<{ enabled: boolean }> {
    return this.discover.feelRanking();
  }

  /** Ranks picks by how books feel and adds review comparisons, reader lists and Reddit threads; builds after this use it. */
  @Put('feel-ranking')
  @RequirePermission(Permission.ManageAppSettings)
  async setFeelRanking(@Body() { enabled }: DiscoverFeelRankingDto): Promise<{ enabled: boolean }> {
    return this.discover.setFeelRanking(enabled);
  }

  @Get('web-lists/settings')
  @RequirePermission(Permission.ManageAppSettings)
  webListsSettings(): Promise<WebListsSettings> {
    return this.webLists.settings();
  }

  /** Off until an admin turns it on with a SearXNG server and a model, Ollama's or the Fast one in AI settings: queries and page reads then leave the network. */
  @Put('web-lists/settings')
  @RequirePermission(Permission.ManageAppSettings)
  saveWebListsSettings(@Body() dto: DiscoverWebListsSettingsDto): Promise<WebListsSettings> {
    return this.webLists.saveSettings(dto);
  }

  @Get('web-lists/status')
  @RequirePermission(Permission.ManageAppSettings)
  webListsStatus(): Promise<WebListsStatus> {
    return this.webLists.status();
  }

  @Post('web-lists/run')
  @RequirePermission(Permission.ManageAppSettings)
  @HttpCode(HttpStatus.ACCEPTED)
  runWebLists(): Promise<{ started: boolean }> {
    return this.webLists.start();
  }

  @Get('awards')
  awards(@CurrentUser() user: RequestUser): Promise<DiscoverAwardsResponse> {
    return this.discover.getAwards(user);
  }

  @Get('lists')
  lists(@CurrentUser() user: RequestUser): Promise<DiscoverListsResponse> {
    return this.discoverBrowse.listCatalog(user);
  }

  @Get('latest')
  latest(@CurrentUser() user: RequestUser, @Query() query?: DiscoverLatestQueryDto): Promise<DiscoverLatestResponse> {
    return query?.books === '1' ? this.latestFeed.latest(user, undefined, true) : this.latestFeed.latest(user);
  }

  @Get('latest/cards/:cardId')
  latestCard(
    @Param() { cardId }: DiscoverLatestCardParamDto,
    @Query() { page }: DiscoverLatestPageQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<DiscoverLatestCardPage> {
    return this.latestFeed.card(user, cardId, page);
  }

  @Post('latest/cards/:cardId/opened')
  @HttpCode(HttpStatus.NO_CONTENT)
  latestOpened(@Param() { cardId }: DiscoverLatestCardParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.latestFeed.markOpened(user, cardId);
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

  @Get('saved')
  saved(@CurrentUser() user: RequestUser, @Query() { page, books }: DiscoverSavedQueryDto): Promise<DiscoverSavedResponse> {
    return books === '1' ? this.readerState.saved(user, page, true) : this.readerState.saved(user, page);
  }

  @Put('saved/books')
  saveBook(@Body() dto: SaveDiscoverBookDto, @CurrentUser() user: RequestUser): Promise<{ workKey: string }> {
    return this.readerState.saveBook(user, dto);
  }

  @Delete('saved/books/:workKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsaveBook(@Param() { workKey }: DiscoverBookStateParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.readerState.removeBook(user, workKey.toLowerCase());
  }

  @Put('saved/lists/:cardId')
  @HttpCode(HttpStatus.NO_CONTENT)
  saveList(@Param() { cardId }: DiscoverLatestCardParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.readerState.saveList(user, cardId);
  }

  @Delete('saved/lists/:cardId')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsaveList(@Param() { cardId }: DiscoverLatestCardParamDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.readerState.removeList(user, cardId);
  }

  @Get('dismissals')
  hidden(@CurrentUser() user: RequestUser, @Query() { page }: DiscoverLatestPageQueryDto): Promise<DiscoverDismissalsResponse> {
    return this.readerState.hidden(user, page);
  }

  @Get('mutes')
  mutes(@CurrentUser() user: RequestUser): Promise<DiscoveryMute[]> {
    return this.readerState.mutes(user);
  }

  @Delete('mutes')
  @HttpCode(HttpStatus.NO_CONTENT)
  unmute(@Query() { kind, name }: DiscoverMuteQueryDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.readerState.unmute(user, kind, name);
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
  undoDismissal(@Param() params: DiscoverBookStateParamDto, @CurrentUser() user: RequestUser): Promise<void> {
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
