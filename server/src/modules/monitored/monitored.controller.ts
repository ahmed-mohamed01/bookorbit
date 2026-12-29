import { PortraitReadQueryDto } from '../../common/dto/portrait-read-query.dto';
import { sendImageConditional } from '../../common/utils/image-conditional.utils';
import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Res, UseFilters } from '@nestjs/common';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import type { FastifyReply } from 'fastify';
import { AuditAction, AuditResource, Permission } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { streamReleaseSearch } from '../../common/utils/sse-stream.utils';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { imageContentTypeFromPath } from '../../common/image-content-type';
import type { RequestUser } from '../../common/types/request-user';
import {
  BulkRequestWorksDto,
  BulkUpdateWorksDto,
  CreateMonitoredBookDto,
  ListMonitoredAuthorsDto,
  ListMonitoredBooksDto,
  ListMonitoredReleasesDto,
  ListOwnedMonitoredAuthorIdsDto,
  LookupMonitoredLocalAuthorsDto,
  MonitorAuthorDto,
  MonitoredAuthorDetailQueryDto,
  MonitoredCoverQueryDto,
  GrabWorkReleaseDto,
  MonitoredSearchQueryDto,
  RequestFromWorkDto,
  SearchWorkReleasesDto,
  UpdateMonitoredWorkDto,
  UpdateMonitoredAuthorDto,
  UpdateMonitoredBookDto,
  MonitoredCatalogSearchQueryDto,
  SearchMonitoredWorksDto,
  HardcoverSearchQueryDto,
  PreviewAuthorQueryDto,
  MonitoredMatchHoldersQueryDto,
} from './dto/monitored.dto';
import { MonitoredWorkFormatParamsDto, MonitoredWorkParamsDto, SetMonitoredReleaseDateDto } from './dto/monitored-release-date.dto';
import { SetMonitoredWorkMatchDto } from './dto/monitored-work-match.dto';
import { MonitoredCoverService } from './monitored-cover.service';
import { MonitoredExceptionFilter } from './monitored-exception.filter';
import { MonitoredService } from './monitored.service';
import { MonitoredAuthorPreviewService } from './monitored-author-preview.service';
import { MonitoredSettingsService } from './monitored-settings.service';
import { MonitoredUniversalSearchService } from './monitored-universal-search.service';
import { UpdateMonitoredSettingsDto } from './dto/update-monitored-settings.dto';

@Controller('monitored')
@UseFilters(MonitoredExceptionFilter)
export class MonitoredController {
  constructor(
    private readonly service: MonitoredService,
    private readonly monitoredCoverService: MonitoredCoverService,
    private readonly monitoredSettings: MonitoredSettingsService,
    private readonly universalSearch: MonitoredUniversalSearchService,
    private readonly authorPreview: MonitoredAuthorPreviewService,
  ) {}

  @Get('settings')
  @RequirePermission(Permission.ManageAppSettings)
  getSettings() {
    return this.monitoredSettings.getMonitoredSettings();
  }

  @Put('settings')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.ManageAppSettings)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: 'Updated monitored author settings',
  })
  setSettings(@Body() dto: UpdateMonitoredSettingsDto) {
    return this.monitoredSettings.setMonitoredSettings(dto);
  }

  @Get()
  getSummary(@CurrentUser() user: RequestUser) {
    return this.service.getSummary(user);
  }

  @Get('cover')
  async getCover(@Query() query: MonitoredCoverQueryDto, @CurrentUser() user: RequestUser, @Res() res: FastifyReply) {
    const { buffer, contentType } = await this.monitoredCoverService.getCover(query.url, user.id);
    // Provider cover URLs are content-addressed, so the response is immutable.
    res.header('Cache-Control', 'public, max-age=31536000, immutable');
    res.type(contentType).send(buffer);
  }

  @Get('authors')
  listAuthors(@CurrentUser() user: RequestUser, @Query() query: ListMonitoredAuthorsDto) {
    return this.service.listAuthors(user, query);
  }

  @Post('authors')
  @RequirePermission(Permission.BookRequestAccess)
  createAuthor(@Body() dto: MonitorAuthorDto, @CurrentUser() user: RequestUser) {
    return this.service.createAuthor(dto, user);
  }

  @Get('authors/ids')
  listOwnedAuthorIds(@CurrentUser() user: RequestUser, @Query() query: ListOwnedMonitoredAuthorIdsDto) {
    return this.service.listOwnedAuthorIds(user, query);
  }

  @Get('authors/by-local')
  lookupLocalAuthors(@CurrentUser() user: RequestUser, @Query() query: LookupMonitoredLocalAuthorsDto) {
    return this.service.findMonitoredIdsForLocalAuthors(user, query);
  }

  @Get('authors/:id/portrait')
  async getAuthorPortrait(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
    @Query() query: PortraitReadQueryDto = {},
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const portraitPath = await this.service.getAuthorPortraitPath(id, user);
    if (!portraitPath) {
      reply.status(404).send({ message: `No portrait for monitored author ${id}` });
      return;
    }

    let mtimeMs: number;
    try {
      ({ mtimeMs } = await stat(portraitPath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reply.status(404).send({ message: `No portrait for monitored author ${id}` });
        return;
      }
      throw error;
    }
    if (sendImageConditional(reply, { mtimeMs, versioned: query.t !== undefined, ifNoneMatch })) return;
    reply.type(imageContentTypeFromPath(portraitPath));
    reply.send(createReadStream(portraitPath));
  }

  @Get('authors/:id')
  getAuthor(@Param('id') id: string, @Query() query: MonitoredAuthorDetailQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.getAuthor(id, user, query);
  }

  @Patch('authors/:id')
  @RequirePermission(Permission.BookRequestAccess)
  updateAuthor(@Param('id') id: string, @Body() dto: UpdateMonitoredAuthorDto, @CurrentUser() user: RequestUser) {
    return this.service.updateAuthor(id, dto, user);
  }

  @Delete('authors/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.BookRequestAccess)
  deleteAuthor(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.deleteAuthor(id, user);
  }

  @Post('authors/:id/refresh')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission(Permission.BookRequestAccess)
  refreshAuthor(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.refreshAuthor(id, user);
  }

  @Get('books')
  listBooks(@CurrentUser() user: RequestUser, @Query() query: ListMonitoredBooksDto) {
    return this.service.listBooks(user, query);
  }

  @Post('books')
  @RequirePermission(Permission.BookRequestAccess)
  createBook(@Body() dto: CreateMonitoredBookDto, @CurrentUser() user: RequestUser) {
    return this.service.createBook(dto, user);
  }

  @Patch('books/:id')
  @RequirePermission(Permission.BookRequestAccess)
  updateBook(@Param('id') id: string, @Body() dto: UpdateMonitoredBookDto, @CurrentUser() user: RequestUser) {
    return this.service.updateBook(id, dto, user);
  }

  @Delete('books/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.BookRequestAccess)
  deleteBook(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.deleteBook(id, user);
  }

  @Get('releases')
  listReleases(@CurrentUser() user: RequestUser, @Query() query: ListMonitoredReleasesDto) {
    return this.service.listReleases(user, query);
  }

  @Get('search')
  searchAuthors(@Query() query: MonitoredSearchQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.searchAuthors(query.q, user);
  }

  @Get('catalog/search')
  @RequirePermission(Permission.BookRequestAccess)
  searchCatalogWorks(@Query() query: MonitoredCatalogSearchQueryDto, @CurrentUser() user: RequestUser) {
    return this.universalSearch.searchCatalogWorks(user, query.q, query.limit);
  }

  @Get('hardcover/search')
  @RequirePermission(Permission.BookRequestAccess)
  searchHardcover(@Query() query: HardcoverSearchQueryDto, @CurrentUser() user: RequestUser) {
    return this.universalSearch.searchHardcover(user, query.q);
  }

  @Get('author-preview')
  @RequirePermission(Permission.BookRequestAccess)
  previewAuthor(@Query() query: PreviewAuthorQueryDto, @CurrentUser() user: RequestUser) {
    return this.authorPreview.preview(user, query.authorName, query.localAuthorId);
  }

  @Get('works')
  searchWorks(@CurrentUser() user: RequestUser, @Query() query: SearchMonitoredWorksDto) {
    return this.service.searchWorks(user, query);
  }

  @Get('works/class-counts')
  getClassCounts(@CurrentUser() user: RequestUser) {
    return this.service.countWorkClasses(user);
  }

  @Post('works/bulk-request')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  bulkRequestWorks(@CurrentUser() user: RequestUser, @Body() dto: BulkRequestWorksDto) {
    return this.service.bulkRequestWorks(user, dto);
  }

  @Patch('works/bulk')
  @RequirePermission(Permission.BookRequestAccess)
  bulkUpdateWorks(@CurrentUser() user: RequestUser, @Body() dto: BulkUpdateWorksDto) {
    return this.service.bulkUpdateWorks(user, dto);
  }

  @Post('works/:workId/request')
  @RequirePermission(Permission.BookRequestAccess)
  requestFromWork(@Param('workId') workId: string, @Body() dto: RequestFromWorkDto, @CurrentUser() user: RequestUser) {
    return this.service.requestFromWork(user, workId, dto);
  }

  @Patch('works/:workId')
  @RequirePermission(Permission.BookRequestAccess)
  updateWork(@Param('workId') workId: string, @Body() dto: UpdateMonitoredWorkDto, @CurrentUser() user: RequestUser) {
    return this.service.updateWork(user, workId, dto);
  }

  @Post('works/:workId/releases/stream')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  async streamWorkReleases(
    @Param('workId') workId: string,
    @Body() dto: SearchWorkReleasesDto,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
  ) {
    const search = await this.service.prepareWorkReleaseSearch(user, workId, dto.format);
    await streamReleaseSearch(reply, search, `workId="${sanitizeLogValue(workId)}" userId=${user.id}`);
  }

  @Post('works/:workId/releases/search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  searchWorkReleases(@Param('workId') workId: string, @Body() dto: SearchWorkReleasesDto, @CurrentUser() user: RequestUser) {
    return this.service.searchWorkReleases(user, workId, dto.format);
  }

  @Post('works/:workId/releases/grab')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  grabWorkRelease(@Param('workId') workId: string, @Body() dto: GrabWorkReleaseDto, @CurrentUser() user: RequestUser) {
    return this.service.grabWorkRelease(user, workId, dto);
  }

  @Get('works/:workId/release-dates/:format/candidates')
  @RequirePermission(Permission.BookRequestAccess)
  listReleaseDateCandidates(@Param() params: MonitoredWorkFormatParamsDto, @CurrentUser() user: RequestUser) {
    return this.service.listReleaseDateCandidates(user, params.workId, params.format);
  }

  @Put('works/:workId/release-dates/:format')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  setReleaseDate(@Param() params: MonitoredWorkFormatParamsDto, @Body() dto: SetMonitoredReleaseDateDto, @CurrentUser() user: RequestUser) {
    return this.service.setWorkReleaseDate(user, params.workId, params.format, dto.releaseDate);
  }

  @Put('works/:workId/match/:format')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  setWorkMatch(@Param() params: MonitoredWorkFormatParamsDto, @Body() dto: SetMonitoredWorkMatchDto, @CurrentUser() user: RequestUser) {
    return this.service.setWorkMatch(user, params.workId, params.format, dto);
  }

  @Get('works/:workId/match/:format/holders')
  @RequirePermission(Permission.BookRequestAccess)
  findMatchHolders(@Param() params: MonitoredWorkFormatParamsDto, @Query() query: MonitoredMatchHoldersQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.findMatchHolders(user, params.workId, params.format, query.bookId);
  }

  @Post('works/:workId/release-dates/refresh')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.BookRequestAccess)
  refreshReleaseDates(@Param() params: MonitoredWorkParamsDto, @CurrentUser() user: RequestUser) {
    return this.service.refreshWorkReleaseDates(user, params.workId);
  }
}
