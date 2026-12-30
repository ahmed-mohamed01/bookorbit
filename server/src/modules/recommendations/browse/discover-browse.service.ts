import type {
  DiscoverBrowseGroup,
  DiscoverBrowseHeader,
  DiscoverBrowseResponse,
  DiscoverBrowseSettings,
  DiscoverBrowseSort,
  DiscoverBrowseSource,
  DiscoverHeaderPage,
  DiscoverListsResponse,
  DiscoverSection,
} from '@bookorbit/types';
import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { LibraryService } from '../../library/library.service';
import { AWARDS, type AwardId } from '../awards/award.config';
import { AWARD_ABOUT } from '../awards/award-about';
import { AwardMentionsService } from '../awards/award-mentions.service';
import { BROWSE_HEADER_CAP, BROWSE_SHOW_ALL_PAGE_SIZE, HIGHLY_RECOMMENDED_FULL_CAP } from '../discover.constants';
import { RecommendationsService } from '../discover.service';
import { logDiscoverRead } from '../latest/discover-read-log';
import { clubCards } from '../lists/book-clubs';
import { GuardianClient } from '../lists/guardian.client';
import { listIdentity, listYear } from '../lists/list-link';
import type { DismissedWork } from '../pipeline/dismissed-work';
import { listDismissed, rawItem } from '../lists/list-ranking';
import { otherListCounter, withOtherLists } from '../lists/other-lists';
import { ListStoreRepository, type ListDetail, type StoredList } from '../lists/list-store.repository';
import { DiscoverOpinionsService } from '../opinions/discover-opinions.service';
import { isTasteRow, TASTE_ROW_PREFIX } from '../picking/taste-row-ids';
import { withoutSeriesPicks } from '../pipeline/series-picks';
import { mergeRedditLike } from '../threads/reddit-rows-merge';
import { RedditRowsService } from '../threads/reddit-rows.service';
import { TasteStoreRepository } from '../tastes/taste-store.repository';
import { WebListsService } from '../web/web-lists.service';
import { primarySeries } from '../pipeline/pick-filter';
import { isColliderUrl } from '../web/collider';
import type { BrowseHeaderDraft } from './browse-header';
import { allowsHeader, browsePage, inGroup, searchHeader, searchItems } from './browse-page';
import { BrowseSettingsRepository } from './browse-settings.repository';
import { guardianHeaders } from './guardian-years';
import { detailedHighlyRecommended } from './highly-recommended';

interface HeaderQuery {
  page: number;
  q?: string;
}

interface BrowseQuery extends HeaderQuery {
  fullPersonal?: '1';
  byYear?: '1';
  collider?: '1';
  group?: DiscoverBrowseGroup;
  award?: AwardId;
  sort: DiscoverBrowseSort;
  library?: number;
}

/** How long the saved lists and Highly recommended are reused between browse requests. Lists change daily at most. */
export const SHARED_ROWS_TTL_MS = 5 * 60_000;

interface SharedRows {
  at: number;
  guardian: boolean;
  lists: Promise<StoredList[]>;
  highly?: Promise<BrowseHeaderDraft>;
  awardYears?: { newest: string; years: ReturnType<RecommendationsService['awardYears']> };
}

const AWARD_YEAR_ID = /^award:[a-z_]+:\d{4}$/;

const LISTS = {
  npr: { title: 'NPR Books We Love', about: 'Annual book selections from NPR staff and contributors.' },
  guardian: { title: 'Guardian SFF', about: 'The Guardian’s round-ups of recent science fiction and fantasy.' },
  goodreads_choice: { title: 'Goodreads Choice', about: 'Books shortlisted for the annual Goodreads reader vote.' },
  hardcover: { title: 'Hardcover lists', about: 'Books trending among Hardcover readers.' },
};

function isPinned({ source }: BrowseHeaderDraft): boolean {
  return source === 'for_you' || source === 'top_picks';
}

@Injectable()
export class DiscoverBrowseService {
  private readonly logger = new Logger(DiscoverBrowseService.name);
  private shared?: SharedRows;

  constructor(
    private readonly discover: RecommendationsService,
    @Inject(BrowseSettingsRepository) private readonly settings: Pick<BrowseSettingsRepository, 'get' | 'save'>,
    @Inject(ListStoreRepository) private readonly lists: Pick<ListStoreRepository, 'browse' | 'bookClubLists'>,
    @Inject(AwardMentionsService) private readonly awards: Pick<AwardMentionsService, 'lookup' | 'details'>,
    @Inject(GuardianClient) private readonly guardian: Pick<GuardianClient, 'enabled'>,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
    @Inject(DiscoverOpinionsService) private readonly opinions: Pick<DiscoverOpinionsService, 'forItems'>,
    @Optional() @Inject(WebListsService) private readonly web?: Pick<WebListsService, 'shownLists'> & Partial<Pick<WebListsService, 'colliderLists'>>,
    @Optional() @Inject(RedditRowsService) private readonly reddit?: Pick<RedditRowsService, 'listsFor'>,
    @Optional() @Inject(TasteStoreRepository) private readonly tastes?: Pick<TasteStoreRepository, 'find'>,
  ) {}

  /** The reader's saved tabs, award switches, page size and library. */
  getSettings(userId: number): Promise<DiscoverBrowseSettings> {
    return this.settings.get(userId);
  }

  saveSettings(userId: number, raw: Parameters<BrowseSettingsRepository['save']>[1]): Promise<DiscoverBrowseSettings> {
    return this.settings.save(userId, raw);
  }

  async browse(
    user: RequestUser,
    { page, sort, q = '', library, fullPersonal, byYear, collider, group, award }: BrowseQuery,
  ): Promise<DiscoverBrowseResponse> {
    const now = new Date();
    const isSearch = !!q.trim();
    const [rows, { settings, libraryId }] = await Promise.all([
      this.rows(user, now, undefined, byYear === '1', collider === '1'),
      this.librarySettings(user, library),
    ]);
    const series = await this.servedSeries(rows.pinned, rows.build.hideGoodreads, user, settings, libraryId, rows.mentions);
    const candidates = [...rows.pinned, ...rows.headers.filter((row) => inGroup(row, group, award))]
      .map((row) => this.withServedSeries(row, series))
      .filter((row) => allowsHeader(row, settings))
      .map((row) => (row.source === 'for_you' ? row : { ...row, items: searchHeader(row, q) }));
    const visible = await this.discover.browseVisible(candidates, user);
    const everyone = rows.build.saved.some(({ id }) => isTasteRow(id)) ? visible.find(({ id }) => id === 'highly_recommended') : undefined;
    const result = browsePage({
      pinned: visible.filter((row) => isPinned(row) && row !== everyone),
      everyone,
      headers: visible.filter((row) => !isPinned(row)),
      settings,
      page,
      sort,
      q,
      byYear: byYear === '1',
    });
    const [preview, learned] = await Promise.all([
      this.discover.annotateBrowse(
        [...(result.everyone ? [result.everyone] : []), ...result.pinned, ...result.headers].map((row) => ({
          ...row,
          items: row.items.slice(0, previewCap(row, fullPersonal === '1')),
        })),
        user,
        rows.build.hideGoodreads,
        libraryId,
        rows.mentions,
      ),
      result.page === 1 ? this.discover.learned(rows.build.events, user, rows.build.dismissals) : [],
    ]);
    const { sections, today } = await this.discover.feedItems(
      preview,
      user,
      now,
      result.page === 1 && !isSearch && !settings.sourcesOff.includes('for_you') ? rows.build : undefined,
      { libraryId, mentions: rows.mentions },
    );
    const annotated = new Map(sections.map((section) => [section.id, section]));
    const sentiment = await this.opinions.forItems([...sections.flatMap(({ items }) => items), ...(today ? [today.item] : [])]);
    if (!isSearch) await this.discover.recordServed(user, sections, now, true, today);
    const dailySentiment = today && sentiment.get(today.item.workKey);

    const sources: DiscoverBrowseSource[] = ['for_you', 'top_picks', 'npr', 'goodreads'];
    if (this.guardian.enabled) sources.push('guardian');
    if (rows.collider) sources.push('collider');
    if (rows.hardcover) sources.push('hardcover');
    sources.push('book_clubs');
    if (rows.awardIds.length) sources.push('awards');
    const rateNext = rows.build.rateNext;
    const anySourceOn = sources.some(
      (source) =>
        source !== 'book_clubs' &&
        !settings.sourcesOff.includes(source) &&
        (source !== 'awards' || rows.awardIds.some((id) => !settings.awardsOff.includes(id))),
    );
    return {
      generatedAt: rows.build.generatedAt,
      personal: rows.build.personal,
      restricted: this.discover.isRestricted(user),
      page: result.page,
      pageCount: result.pageCount,
      headerCount: result.headerCount,
      pinned: result.pinned.filter((row) => annotated.has(row.id)).map((row) => this.headerResponse(row, annotated.get(row.id), sentiment)),
      ...(result.everyone && annotated.has(result.everyone.id)
        ? { everyone: this.headerResponse(result.everyone, annotated.get(result.everyone.id), sentiment) }
        : {}),
      ...(result.page === 1 && !isSearch && rateNext?.length && anySourceOn ? { rateNext } : {}),
      ...(today ? { today: dailySentiment ? { ...today, item: { ...today.item, sentiment: dailySentiment } } : today } : {}),
      ...(learned.length ? { learned } : {}),
      headers: result.headers.filter((row) => annotated.has(row.id)).map((row) => this.headerResponse(row, annotated.get(row.id), sentiment)),
      settings,
      offered: { sources, awards: rows.awardIds },
    };
  }

  async header(user: RequestUser, id: string, { page, q = '' }: HeaderQuery): Promise<DiscoverHeaderPage> {
    const now = new Date();
    const [rows, { settings, libraryId }] = await Promise.all([this.rows(user, now, id), this.librarySettings(user)]);
    const series = await this.servedSeries(rows.pinned, rows.build.hideGoodreads, user, settings, libraryId, rows.mentions);
    // The newest year is served as `award:<id>`, and a link that names its year opens it too.
    const draft =
      [...rows.pinned, ...rows.headers].find((row) => row.id === id) ??
      rows.headers.find(({ awardId, year }) => awardId && `award:${awardId}:${year}` === id);
    if (!draft) throw new NotFoundException('Unknown Discover header');
    const filtered = this.withServedSeries(draft, series);
    const searched = filtered.source === 'for_you' ? filtered : { ...filtered, items: searchItems(filtered.items, q) };
    const [visible] = await this.discover.browseVisible([filtered.kind === 'series' ? draft : searched], user);
    if (!visible) throw new NotFoundException('Unknown Discover header');

    const visibleItems = filtered.kind === 'series' ? filtered.items : visible.items;
    const matches = filtered.source === 'for_you' ? searchItems(visibleItems, q) : visibleItems;
    const personal = visible.source === 'for_you';
    const totalPages = Math.ceil(matches.length / BROWSE_SHOW_ALL_PAGE_SIZE);
    const current = Math.max(1, Math.min(page, totalPages));
    const items = matches.slice((current - 1) * BROWSE_SHOW_ALL_PAGE_SIZE, current * BROWSE_SHOW_ALL_PAGE_SIZE);
    const pageItems = await this.discover.annotateBrowse([{ ...visible, items }], user, rows.build.hideGoodreads, libraryId, rows.mentions);
    const { sections } = await this.discover.feedItems(pageItems, user, now);
    const served = sections[0]?.items ?? [];
    const sentiment = await this.opinions.forItems(served);
    if (!q.trim()) await this.discover.recordServed(user, sections, now, current === 1);
    const header = this.headerResponse({ ...visible, items: matches }, sections[0], sentiment);
    // Personal rows fit on one page, so their total can use the fully annotated items.
    if (personal) header.total = served.length;
    return { header, page: current, pageCount: personal ? Number(served.length > 0) : totalPages };
  }

  private headerResponse(
    { items, ...metadata }: BrowseHeaderDraft,
    annotated: DiscoverSection | undefined,
    sentiment: Awaited<ReturnType<DiscoverOpinionsService['forItems']>>,
  ): DiscoverBrowseHeader {
    const { source } = metadata;
    delete metadata.publishedAt;
    delete metadata.stored;
    // Web lists are only ever Latest rows, which never become a browse header.
    if (source === 'web') throw new NotFoundException('Unknown Discover header');
    const sources = source === 'for_you' ? annotated?.sources : undefined;
    return {
      ...metadata,
      source,
      ...(sources?.length ? { sources } : {}),
      total: items.length,
      items: (annotated?.items ?? []).map((item) => {
        const preview = sentiment.get(item.workKey);
        return preview ? { ...item, sentiment: preview } : item;
      }),
    };
  }

  async librarySettings(user: RequestUser, requested?: number): Promise<{ settings: DiscoverBrowseSettings; libraryId: number | null }> {
    const saved = await this.settings.get(user.id);
    if (saved.libraryId === null && requested === undefined) return { settings: saved, libraryId: null };
    const ids = await this.libraries.findAccessibleLibraryIds(user);
    const settings = { ...saved, libraryId: saved.libraryId !== null && ids.includes(saved.libraryId) ? saved.libraryId : null };
    return { settings, libraryId: requested === undefined ? settings.libraryId : ids.includes(requested) ? requested : null };
  }

  async listCatalog(user: RequestUser): Promise<DiscoverListsResponse> {
    const now = new Date();
    const [lists, { settings, libraryId }, build] = await Promise.all([
      this.sharedRows(now).lists,
      this.librarySettings(user),
      this.discover.personalBuild(user, now, false),
    ]);
    const series = await this.servedSeries(this.personalHeaders(build), build.hideGoodreads, user, settings, libraryId);
    const headers = this.listHeaders(lists, now, build.dismissal)
      .filter((row) => row.id !== 'guardian:latest' && allowsHeader(row, settings))
      .map((row) => this.withServedSeries(row, series));
    const visible = await this.discover.browseVisible(headers, user);
    const entries = new Map<string, DiscoverListsResponse['lists'][number]>();

    for (const row of visible) {
      const identity = listIdentity(row.id);
      if (!identity) continue;
      const { id, key, category } = identity;
      const { title, about } = LISTS[id];
      const entry = entries.get(key) ?? {
        id,
        key,
        title: category ? `${title}: ${category}` : id === 'hardcover' ? row.title : title,
        about,
        years: [],
      };
      if (!entry.years.some(({ year }) => year === row.year)) {
        entry.years.push({ year: row.year, headerId: row.id, total: row.items.length });
      }
      entries.set(key, entry);
    }
    return {
      lists: [...entries.values()]
        .sort((a, b) => Object.keys(LISTS).indexOf(a.id) - Object.keys(LISTS).indexOf(b.id) || a.title.localeCompare(b.title))
        .map((entry) => ({
          ...entry,
          years: entry.years.sort((a, b) => (b.year ?? 0) - (a.year ?? 0)),
        })),
    };
  }

  /**
   * What the Latest feed is built from, for one reader: one draft per stored list (each Guardian round-up on its own),
   * the current year of each award and the reader's own rows, already filtered by their settings and content limits.
   * `entries` holds every list's and award's work keys before the reader's turned-down books are taken out.
   */
  async latestRows(user: RequestUser, now: Date) {
    const [shared, web, reddit, { settings, libraryId }, build, awardRows, mentions] = await Promise.all([
      this.sharedRows(now).lists,
      this.web?.shownLists(now).catch(() => []) ?? [],
      this.reddit?.listsFor(user.id, now).catch(() => []) ?? [],
      this.librarySettings(user),
      this.discover.personalBuild(user, now, false),
      this.discover.awardRows(now),
      this.awards.lookup(),
    ]);
    // Web lists are counted apart: a book on one should not read as on "other lists" elsewhere.
    const otherLists = otherListCounter(shared);
    const clubs = settings.sourcesOff.includes('book_clubs') ? [] : clubCards(await this.lists.bookClubLists(now), now);
    const lists = [...shared, ...web, ...reddit];
    const entries = new Map<string, string[]>();
    const listDrafts = lists.flatMap((list): BrowseHeaderDraft[] => {
      if (list.source === 'goodreads_shelf' || list.source === 'goodreads_similar' || list.source === 'book_clubs') return [];
      const items = list.books.map((book, index) => rawItem(list, book, index));
      entries.set(
        list.listId,
        items.map(({ workKey }) => workKey),
      );
      const draft: BrowseHeaderDraft = {
        id: list.listId,
        source: isColliderUrl(list.url) ? 'collider' : list.source === 'goodreads_choice' ? 'goodreads' : list.source,
        kind: 'list',
        title: list.title,
        year: listYear(list),
        sourceUrl: list.url,
        items: withOtherLists(items, new Set([list.listId]), otherLists),
      };
      return [this.curated(draft, build.dismissal)];
    });
    const awardDrafts = awardRows.map(({ section: { id, kind, title, subtitle, items }, awardId, year }): BrowseHeaderDraft => {
      entries.set(
        id,
        items.map(({ workKey }) => workKey),
      );
      return {
        id,
        kind,
        title,
        ...(subtitle ? { subtitle } : {}),
        items: items.filter((item) => !build.dismissal(item)),
        awardId,
        year,
        source: 'awards',
      };
    });
    const series = await this.servedSeries(this.personalHeaders(build), build.hideGoodreads, user, settings, libraryId, mentions);
    const clubDrafts = clubs.map(({ id, title, items, publishedAt }): BrowseHeaderDraft => {
      entries.set(
        id,
        items.map(({ workKey }) => workKey),
      );
      return this.curated({ id, title, items, source: 'book_clubs', kind: 'list', year: null, publishedAt }, build.dismissal);
    });
    const { lists: shownLists, personal } = mergeRedditLike(listDrafts, this.personalHeaders(build));
    const rows = [...shownLists, ...awardDrafts, ...clubDrafts, ...personal]
      .filter((row) => allowsHeader(row, settings))
      .map((row) => this.withServedSeries(row, series));
    const visible = await this.discover.browseVisible(rows, user);
    return { build, settings, libraryId, mentions, lists, entries, rows: visible };
  }

  async catalogueRow(
    user: RequestUser,
    cardId: string,
    now: Date,
    { build, settings }: Awaited<ReturnType<DiscoverBrowseService['latestRows']>>,
  ): Promise<BrowseHeaderDraft | undefined> {
    return logDiscoverRead(
      this.logger,
      'discover.catalogue_row',
      user.id,
      () => this.findCatalogueRow(user, cardId, now, build, settings),
      (row) => `found=${!!row} books=${row?.items.length ?? 0}`,
    );
  }

  private async findCatalogueRow(
    user: RequestUser,
    cardId: string,
    now: Date,
    build: Awaited<ReturnType<RecommendationsService['personalBuild']>>,
    settings: DiscoverBrowseSettings,
  ): Promise<BrowseHeaderDraft | undefined> {
    const awardKey = /^award:([a-z_]+):(\d{4})$/.exec(cardId);
    if (awardKey) {
      const award = AWARDS.find(({ id }) => id === awardKey[1]);
      if (!award || !allowsHeader({ source: 'awards', awardId: award.id }, settings)) return undefined;
      const year = Number(awardKey[2]);
      const entry = await this.discover.catalogueAwardYear(award.id, year, user);
      if (!entry) return undefined;
      const items = entry.items.flatMap((item) => {
        if (!item.reason || build.dismissal(item)) return [];
        return [
          {
            workKey: item.workKey,
            title: item.title,
            subtitle: item.subtitle,
            authors: item.authors,
            seriesName: item.seriesName,
            seriesIndex: item.seriesIndex,
            coverUrl: item.coverUrl,
            year: item.year,
            description: item.description,
            audibleId: item.audibleId,
            isbn13: item.isbn13,
            language: item.language,
            reason: item.reason,
          },
        ];
      });
      return { id: cardId, items, kind: 'award', source: 'awards', title: `${award.title} ${year}`, awardId: award.id, year };
    }
    const id = cardId.startsWith('list:') ? cardId.slice(5) : '';
    const collider = id.startsWith('web:') ? (await this.colliderLists(now)).filter(({ listId }) => listId === id) : undefined;
    if (!collider?.length && (!listIdentity(id) || id === 'guardian:latest')) return undefined;
    const lists = await this.sharedRows(now).lists;
    const [row] = collider?.length ? this.colliderHeaders(collider, lists, build.dismissal) : this.listHeaders(lists, now, build.dismissal, id);
    if (!row || !allowsHeader(row, settings)) return undefined;
    return (await this.discover.browseVisible([row], user))[0];
  }

  /** Asked each time, so the admin's switch counts at once. A failed read leaves only Collider out. */
  private async colliderLists(now: Date): Promise<StoredList[]> {
    return (await this.web?.colliderLists?.(now).catch(() => [])) ?? [];
  }

  private colliderHeaders(lists: StoredList[], shared: StoredList[], dismissal: (work: DismissedWork) => boolean): BrowseHeaderDraft[] {
    const otherLists = otherListCounter(shared);
    return lists.map((list) => {
      const publishedAt = new Date(list.publishedAt ?? list.refreshedAt);
      const items = list.books.map((book, index) => rawItem(list, book, index));
      return this.curated(
        {
          id: list.listId,
          source: 'collider',
          kind: 'list',
          title: list.title,
          year: publishedAt.getUTCFullYear(),
          publishedAt,
          sourceUrl: list.url,
          stored: list,
          items: withOtherLists(items, new Set([list.listId]), otherLists),
        },
        dismissal,
      );
    });
  }

  private sharedRows(now: Date): SharedRows {
    const guardian = this.guardian.enabled;
    const cached = this.shared;
    if (cached && cached.guardian === guardian && now.getTime() - cached.at < SHARED_ROWS_TTL_MS) return cached;
    const lists = this.lists.browse(now).then((stored) => (guardian ? stored : stored.filter(({ source }) => source !== 'guardian')));
    const entry: SharedRows = { at: now.getTime(), guardian, lists };
    this.shared = entry;
    lists.catch(() => {
      if (this.shared === entry) this.shared = undefined;
    });
    return entry;
  }

  private curated(row: BrowseHeaderDraft, dismissal: (work: DismissedWork) => boolean): BrowseHeaderDraft {
    return {
      ...row,
      items: row.items.flatMap(({ catalog, ...item }: ListDetail) =>
        listDismissed(item, dismissal, catalog ? primarySeries(catalog)?.name : (item.seriesName ?? undefined)) ? [] : [item],
      ),
    };
  }

  /** `only` builds one list's header; "other lists" counts still come from every list. */
  private listHeaders(lists: StoredList[], now: Date, dismissal: (work: DismissedWork) => boolean, only?: string): BrowseHeaderDraft[] {
    const otherLists = otherListCounter(lists);
    const headers = lists.flatMap((list): BrowseHeaderDraft[] => {
      if (only !== undefined && list.listId !== only) return [];
      if (list.source !== 'npr' && list.source !== 'goodreads_choice' && list.source !== 'hardcover') return [];
      return [
        {
          id: list.listId,
          source: list.source === 'goodreads_choice' ? 'goodreads' : list.source,
          kind: 'list',
          title: list.title,
          year: list.year,
          sourceUrl: list.url,
          items: withOtherLists(
            list.books.map((book, index) => rawItem(list, book, index)),
            new Set([list.listId]),
            otherLists,
          ),
        },
      ];
    });
    const guardian = only === undefined || only.startsWith('guardian') ? guardianHeaders(lists, now, otherLists) : [];
    return [...headers, ...guardian].filter((row) => only === undefined || row.id === only).map((row) => this.curated(row, dismissal));
  }

  private async rows(
    user: RequestUser,
    now: Date,
    headerId?: string,
    byYear = headerId !== undefined && AWARD_YEAR_ID.test(headerId),
    withCollider = headerId !== undefined,
  ) {
    const shared = this.sharedRows(now);
    const wantsHighly = !headerId || headerId === 'highly_recommended';
    if (wantsHighly && !shared.highly) {
      shared.highly = shared.lists.then((lists) => detailedHighlyRecommended(lists, this.awards));
      shared.highly.catch(() => {
        shared.highly = undefined;
      });
    }
    const currentAwards = this.discover.awardRows(now);
    const [build, awardRows, lists, collider, highly, mentions, awardYears] = await Promise.all([
      this.discover.personalBuild(user, now),
      currentAwards,
      shared.lists,
      withCollider ? this.colliderLists(now) : [],
      wantsHighly ? shared.highly : undefined,
      this.awards.lookup(),
      byYear ? currentAwards.then((current) => this.sharedAwardYears(shared, current)).catch(() => []) : [],
    ]);
    const newest = new Map(awardRows.map(({ awardId, year }) => [awardId, year]));
    const earlier = awardYears.filter(({ awardId, year }) => newest.get(awardId) !== year);
    const headers: BrowseHeaderDraft[] = [
      // The year view already has the newest round-up inside its Guardian year.
      ...this.listHeaders(lists, now, build.dismissal).filter(({ id }) => !byYear || id !== 'guardian:latest'),
      ...this.colliderHeaders(collider, lists, build.dismissal),
      ...[...awardRows, ...earlier].map(({ section: { id, kind, title, subtitle, items }, awardId, year }): BrowseHeaderDraft => ({
        id,
        kind,
        title,
        ...(subtitle ? { subtitle } : {}),
        items: items.filter((item) => !build.dismissal(item)),
        awardId,
        about: AWARD_ABOUT[awardId].summary,
        year,
        source: 'awards',
      })),
    ];

    const personal = await this.withoutHiddenTastes(user.id, this.personalHeaders(build));
    const pinned = [...(highly ? [this.curated(highly, build.dismissal)] : []), ...personal];
    return {
      build,
      pinned,
      headers,
      mentions,
      awardIds: [...new Set([...awardRows, ...earlier].map(({ awardId }) => awardId))],
      collider: collider.length > 0,
      hardcover: lists.some(({ source }) => source === 'hardcover'),
    };
  }
  /** A taste hidden since the page was built keeps its row there until the next build, so it is read now. */
  private async withoutHiddenTastes(userId: number, rows: BrowseHeaderDraft[]): Promise<BrowseHeaderDraft[]> {
    if (!rows.some(({ id }) => id.startsWith(TASTE_ROW_PREFIX))) return rows;
    const saved = await this.tastes?.find(userId).catch((error: unknown) => {
      const errorClass = error instanceof Error ? error.constructor.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(`[discover.hidden_tastes] [fail] userId=${userId} errorClass=${errorClass} error="${message}" - hidden tastes not read`);
      return null;
    });
    const hidden = new Set(saved?.tastes.flatMap(({ id, hidden }) => (hidden ? [`${TASTE_ROW_PREFIX}${id}`] : [])));
    return rows.filter(({ id }) => !hidden.has(id));
  }

  /** Read again as soon as an award has a newer year, so the year it replaces is not missing until the shared rows expire. */
  private sharedAwardYears(shared: SharedRows, current: Awaited<ReturnType<RecommendationsService['awardRows']>>) {
    const newest = current.map(({ section, year }) => `${section.id}:${year}`).join();
    if (shared.awardYears?.newest !== newest) {
      const entry = { newest, years: this.discover.awardYears() };
      shared.awardYears = entry;
      entry.years.catch(() => {
        if (shared.awardYears === entry) shared.awardYears = undefined;
      });
    }
    return shared.awardYears!.years;
  }

  private personalHeaders(build: Awaited<ReturnType<RecommendationsService['personalBuild']>>): BrowseHeaderDraft[] {
    return build.picks.map(({ id, kind, title, subtitle, seed, lane, items, names }) => ({
      id,
      kind,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(seed ? { seed } : {}),
      ...(lane ? { lane } : {}),
      ...(names ? { names } : {}),
      items,
      year: null,
      source: 'for_you',
    }));
  }

  private async servedSeries(
    personal: BrowseHeaderDraft[],
    hideGoodreads: boolean,
    user: RequestUser,
    settings: DiscoverBrowseSettings,
    libraryId: number | null,
    mentions?: Awaited<ReturnType<AwardMentionsService['lookup']>>,
  ): Promise<ReadonlySet<string>> {
    const series = personal.filter((row) => row.kind === 'series' && row.items.length && allowsHeader(row, settings));
    if (!series.length) return new Set();
    const annotated = await this.discover.annotateBrowse(series, user, hideGoodreads, libraryId, mentions ?? (await this.awards.lookup()), false);
    return new Set(annotated.flatMap(({ items }) => items.map(({ workKey }) => workKey)));
  }

  private withServedSeries(row: BrowseHeaderDraft, series: ReadonlySet<string>): BrowseHeaderDraft {
    return row.kind === 'series' ? { ...row, items: row.items.filter(({ workKey }) => series.has(workKey)) } : withoutSeriesPicks(row, series);
  }
}

function previewCap(row: { id: string; source: string; items: unknown[] }, fullPersonal: boolean): number {
  if (!fullPersonal) return BROWSE_HEADER_CAP;
  if (row.source === 'for_you') return row.items.length;
  return row.id === 'highly_recommended' ? HIGHLY_RECOMMENDED_FULL_CAP : BROWSE_HEADER_CAP;
}
