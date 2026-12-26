import type {
  DiscoverBrowseHeader,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverBrowseSort,
  DiscoverBrowseSource,
  DiscoverHeaderPage,
  DiscoverSection,
} from '@bookorbit/types';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import { LibraryService } from '../../library/library.service';
import { AWARD_ABOUT } from '../awards/award-about';
import { AwardMentionsService } from '../awards/award-mentions.service';
import { BROWSE_HEADER_CAP, BROWSE_SHOW_ALL_PAGE_SIZE } from '../discover.constants';
import { RecommendationsService } from '../discover.service';
import { GuardianClient } from '../lists/guardian.client';
import { listDismissed, rawItem } from '../lists/list-ranking';
import { ListStoreRepository, type ListDetail, type StoredList } from '../lists/list-store.repository';
import { DiscoverOpinionsService } from '../opinions/discover-opinions.service';
import { primarySeries } from '../pipeline/pick-filter';
import type { BrowseHeaderDraft } from './browse-header';
import { allowsHeader, browsePage, searchItems } from './browse-page';
import { BrowseSettingsRepository } from './browse-settings.repository';
import { guardianHeaders } from './guardian-years';
import { detailedHighlyRecommended } from './highly-recommended';

interface HeaderQuery {
  page: number;
  q?: string;
}

interface BrowseQuery extends HeaderQuery {
  sort: DiscoverBrowseSort;
  library?: number;
}

/** How long the saved lists and Highly recommended are reused between browse requests. Lists change daily at most. */
export const SHARED_ROWS_TTL_MS = 5 * 60_000;

interface SharedRows {
  lists: StoredList[];
  highly: BrowseHeaderDraft;
}

function isPinned({ source }: BrowseHeaderDraft): boolean {
  return source === 'for_you' || source === 'top_picks';
}

@Injectable()
export class DiscoverBrowseService {
  private shared?: { at: number; guardian: boolean; rows: Promise<SharedRows> };

  constructor(
    private readonly discover: RecommendationsService,
    @Inject(BrowseSettingsRepository) private readonly settings: Pick<BrowseSettingsRepository, 'get' | 'save'>,
    @Inject(ListStoreRepository) private readonly lists: Pick<ListStoreRepository, 'browse'>,
    @Inject(AwardMentionsService) private readonly awards: Pick<AwardMentionsService, 'lookup' | 'details'>,
    @Inject(GuardianClient) private readonly guardian: Pick<GuardianClient, 'enabled'>,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
    @Inject(DiscoverOpinionsService) private readonly opinions: Pick<DiscoverOpinionsService, 'forItems'>,
  ) {}

  /** The reader's saved tabs, award switches, page size and library. */
  getSettings(userId: number): Promise<DiscoverBrowseSettings> {
    return this.settings.get(userId);
  }

  saveSettings(userId: number, raw: Parameters<BrowseSettingsRepository['save']>[1]): Promise<DiscoverBrowseSettings> {
    return this.settings.save(userId, raw);
  }

  async browse(user: RequestUser, { page, sort, q = '', library }: BrowseQuery): Promise<DiscoverBrowseResponse> {
    const now = new Date();
    const isSearch = !!q.trim();
    const [rows, { settings, libraryId }] = await Promise.all([this.rows(user, now), this.librarySettings(user, library)]);
    const candidates = [...rows.pinned, ...rows.headers]
      .filter((row) => allowsHeader(row, settings))
      .map((row) => (row.source === 'for_you' ? row : { ...row, items: searchItems(row.items, q) }));
    const visible = await this.discover.browseVisible(candidates, user);
    const result = browsePage({
      pinned: visible.filter(isPinned),
      headers: visible.filter((row) => !isPinned(row)),
      settings,
      page,
      sort,
      q,
    });
    const [sections, learned] = await Promise.all([
      this.discover.annotateBrowse(
        [...result.pinned, ...result.headers].map((row) => ({ ...row, items: row.items.slice(0, BROWSE_HEADER_CAP) })),
        user,
        rows.build.hideGoodreads,
        libraryId,
        rows.mentions,
      ),
      result.page === 1 ? this.discover.learned(rows.build.events, user, rows.build.dismissals) : [],
    ]);
    const annotated = new Map(sections.map((section) => [section.id, section]));
    const sentiment = await this.opinions.forItems(sections.flatMap(({ items }) => items));
    if (!isSearch) await this.discover.recordServed(user, sections, now);

    const sources: DiscoverBrowseSource[] = ['for_you', 'top_picks', 'npr', 'goodreads'];
    if (this.guardian.enabled) sources.push('guardian');
    if (rows.hardcover) sources.push('hardcover');
    if (rows.awardIds.length) sources.push('awards');
    const rateNext = rows.build.rateNext;
    const anySourceOn = sources.some(
      (source) => !settings.sourcesOff.includes(source) && (source !== 'awards' || rows.awardIds.some((id) => !settings.awardsOff.includes(id))),
    );
    return {
      generatedAt: rows.build.generatedAt,
      personal: rows.build.personal,
      restricted: this.discover.isRestricted(user),
      page: result.page,
      pageCount: result.pageCount,
      headerCount: result.headerCount,
      pinned: result.pinned.map((row) => this.headerResponse(row, annotated.get(row.id), sentiment)),
      ...(result.page === 1 && !isSearch && rateNext?.length && anySourceOn ? { rateNext } : {}),
      ...(learned.length ? { learned } : {}),
      headers: result.headers.map((row) => this.headerResponse(row, annotated.get(row.id), sentiment)),
      settings,
      offered: { sources, awards: rows.awardIds },
    };
  }

  async header(user: RequestUser, id: string, { page, q = '' }: HeaderQuery): Promise<DiscoverHeaderPage> {
    const now = new Date();
    const [rows, { libraryId }] = await Promise.all([this.rows(user, now, id), this.librarySettings(user)]);
    const draft = [...rows.pinned, ...rows.headers].find((row) => row.id === id);
    if (!draft) throw new NotFoundException('Unknown Discover header');
    const searched = draft.source === 'for_you' ? draft : { ...draft, items: searchItems(draft.items, q) };
    const [visible] = await this.discover.browseVisible([searched], user);
    if (!visible) throw new NotFoundException('Unknown Discover header');

    const matches = visible.source === 'for_you' ? searchItems(visible.items, q) : visible.items;
    const pageCount = Math.ceil(matches.length / BROWSE_SHOW_ALL_PAGE_SIZE);
    const current = Math.max(1, Math.min(page, pageCount));
    const items = matches.slice((current - 1) * BROWSE_SHOW_ALL_PAGE_SIZE, current * BROWSE_SHOW_ALL_PAGE_SIZE);
    const sections = await this.discover.annotateBrowse([{ ...visible, items }], user, rows.build.hideGoodreads, libraryId, rows.mentions);
    const sentiment = await this.opinions.forItems(sections[0]?.items ?? []);
    if (!q.trim()) await this.discover.recordServed(user, sections, now);
    return { header: this.headerResponse({ ...visible, items: matches }, sections[0], sentiment), page: current, pageCount };
  }

  private headerResponse(
    { items, ...metadata }: BrowseHeaderDraft,
    annotated: DiscoverSection | undefined,
    sentiment: Awaited<ReturnType<DiscoverOpinionsService['forItems']>>,
  ): DiscoverBrowseHeader {
    const sources = metadata.source === 'for_you' ? annotated?.sources : undefined;
    return {
      ...metadata,
      ...(sources?.length ? { sources } : {}),
      total: items.length,
      items: (annotated?.items ?? []).map((item) => {
        const preview = sentiment.get(item.workKey);
        return preview ? { ...item, sentiment: preview } : item;
      }),
    };
  }

  private async librarySettings(user: RequestUser, requested?: number): Promise<{ settings: DiscoverBrowseSettings; libraryId: number | null }> {
    const saved = await this.settings.get(user.id);
    if (saved.libraryId === null && requested === undefined) return { settings: saved, libraryId: null };
    const ids = await this.libraries.findAccessibleLibraryIds(user);
    const settings = { ...saved, libraryId: saved.libraryId !== null && ids.includes(saved.libraryId) ? saved.libraryId : null };
    return { settings, libraryId: requested === undefined ? settings.libraryId : ids.includes(requested) ? requested : null };
  }

  /** Every reader's browse starts from the same saved lists, so they are read and ranked once for a few minutes. */
  private sharedRows(now: Date): Promise<SharedRows> {
    const guardian = this.guardian.enabled;
    const cached = this.shared;
    if (cached && cached.guardian === guardian && now.getTime() - cached.at < SHARED_ROWS_TTL_MS) return cached.rows;
    const rows = (async () => {
      const stored = await this.lists.browse(now);
      const lists = guardian ? stored : stored.filter(({ source }) => source !== 'guardian');
      return { lists, highly: await detailedHighlyRecommended(lists, this.awards) };
    })();
    const entry = { at: now.getTime(), guardian, rows };
    this.shared = entry;
    rows.catch(() => {
      if (this.shared === entry) this.shared = undefined;
    });
    return rows;
  }

  private async rows(user: RequestUser, now: Date, headerId?: string) {
    const [build, awardRows, { lists, highly }, mentions] = await Promise.all([
      this.discover.personalBuild(user, now),
      this.discover.awardRows(now),
      this.sharedRows(now),
      this.awards.lookup(),
    ]);
    const curated = (row: BrowseHeaderDraft): BrowseHeaderDraft => ({
      ...row,
      items: row.items.flatMap(({ catalog, ...item }: ListDetail) =>
        listDismissed(item, build.dismissal, catalog ? primarySeries(catalog)?.name : (item.seriesName ?? undefined)) ? [] : [item],
      ),
    });
    const listHeaders = lists.flatMap((list): BrowseHeaderDraft[] => {
      if (list.source !== 'npr' && list.source !== 'goodreads_choice' && list.source !== 'hardcover') return [];
      return [
        {
          id: list.listId,
          source: list.source === 'goodreads_choice' ? 'goodreads' : list.source,
          kind: 'list',
          title: list.title,
          year: list.year,
          sourceUrl: list.url,
          items: list.books.map((book, index) => rawItem(list, book, index)),
        },
      ];
    });
    // Award rows always list every winner and nominee, as the legacy route does; a dismissal trims list rows only.
    const headers: BrowseHeaderDraft[] = [
      ...[...listHeaders, ...guardianHeaders(lists, now)].map(curated),
      ...awardRows.map(({ section: { id, kind, title, subtitle, items }, awardId, year }): BrowseHeaderDraft => ({
        id,
        kind,
        title,
        ...(subtitle ? { subtitle } : {}),
        items,
        awardId,
        about: AWARD_ABOUT[awardId].summary,
        year,
        source: 'awards',
      })),
    ];

    const pinned: BrowseHeaderDraft[] = [
      ...(!headerId || headerId === 'highly_recommended' ? [curated(highly)] : []),
      ...build.picks.map(({ id, kind, title, subtitle, lane, items }): BrowseHeaderDraft => ({
        id,
        kind,
        title,
        ...(subtitle ? { subtitle } : {}),
        ...(lane ? { lane } : {}),
        items,
        year: null,
        source: 'for_you',
      })),
    ];
    return {
      build,
      pinned,
      headers,
      mentions,
      awardIds: awardRows.map(({ awardId }) => awardId),
      hardcover: lists.some(({ source }) => source === 'hardcover'),
    };
  }
}
