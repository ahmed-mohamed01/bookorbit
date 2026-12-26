import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  Permission,
  type DiscoverAwardsResponse,
  type DiscoverAwardYearsResponse,
  type DiscoverPersonalState,
  type RecommendationsResponse,
  type DiscoverSection,
  type DiscoverSource,
  type DiscoverSectionKind,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { PermissionService } from '../../common/services/permission.service';
import { chunk } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { AwardCatalogService } from './awards/award-catalog.service';
import { AwardMentionsService, type MentionLookup } from './awards/award-mentions.service';
import { AwardStoreRepository } from './awards/award-store.repository';
import { AWARDS, type AwardId } from './awards/award.config';
import type { BrowseHeaderDraft } from './browse/browse-header';
import { DiscoverLearningRepository, type LearnedEvent } from './discover-learning.repository';
import { ListStoreRepository } from './lists/list-store.repository';
import { listDismissed, listRows, listTitle, rawItem } from './lists/list-ranking';
import { dismissalFilter, type DismissedWork } from './pipeline/dismissed-work';
import { likedFilter } from './pipeline/liked-work';
import { isShowable, primarySeries } from './pipeline/pick-filter';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import {
  DISCOVER_LIKE_BUILD_DELAY_MS,
  DISCOVER_MAX_BUILD_AGE_MS,
  FIRST_SERIES_INDEX,
  MAX_PICKS_PER_SECTION,
  MIN_BECAUSE_PICKS,
  MIN_FOR_YOU_PICKS,
  MIN_LANE_PICKS,
  MIN_LIST_PICKS,
} from './discover.constants';
import { normalizeDiscoverAsin } from './providers/audible-similar.client';
import { toBuiltItem, type BuiltItem, type BuiltSection } from './pipeline/pick-scoring';
import { sameWork, workKey } from './pipeline/work-identity';

type DiscoverApiStore = Pick<
  DiscoverStoreRepository,
  'getState' | 'markViewed' | 'markDue' | 'requestBuild' | 'dismissals' | 'addDismissal' | 'removeDismissal' | 'likes' | 'addLike' | 'removeLike'
>;
type AudibleConfigReader = { getConfig(): Promise<{ audible: { enabled: boolean } }> };

/** How long a restricted reader's checked works are reused, so paging and searching do not check every shelf again. */
export const VISIBILITY_TTL_MS = 5 * 60_000;
const VISIBILITY_READERS = 200;

const MIN_ITEMS: Record<DiscoverSectionKind, number> = {
  for_you: MIN_FOR_YOU_PICKS,
  because_you_read: MIN_BECAUSE_PICKS,
  genre: MIN_LANE_PICKS,
  list: MIN_LIST_PICKS,
  award: 1,
};

function annotationKey(item: Pick<BuiltItem, 'workKey' | 'audibleId'>): string {
  return `${item.workKey}:${item.audibleId ?? ''}`;
}

function asBuiltSection({ id, kind, title, subtitle, sourceUrl, items }: BrowseHeaderDraft): BuiltSection {
  return { id, kind: kind === 'highly_recommended' ? 'award' : kind, title, subtitle, sourceUrl, items };
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);
  private readonly visibility = new Map<string, { at: number; checked: Map<string, boolean> }>();

  constructor(
    @Inject(DiscoverStoreRepository) private readonly store: DiscoverApiStore,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
    @Inject(DiscoverOwnershipService) private readonly ownership: Pick<DiscoverOwnershipService, 'annotate' | 'isRestricted' | 'visibleWorks'>,
    @Inject(AwardStoreRepository) private readonly awards: Pick<AwardStoreRepository, 'current'>,
    @Inject(AwardCatalogService) private readonly catalog: Pick<AwardCatalogService, 'list' | 'years'>,
    @Inject(AwardMentionsService) private readonly mentions: Pick<AwardMentionsService, 'lookup'>,
    @Optional()
    @Inject(DiscoverLearningRepository)
    private readonly learning?: Pick<
      DiscoverLearningRepository,
      'exposures' | 'recordServed' | 'rateNext' | 'skipRate' | 'clearExposure' | 'visibleBookIds' | 'knownWorks'
    >,
    @Optional() @Inject(ListStoreRepository) private readonly lists?: Pick<ListStoreRepository, 'current' | 'goodreadsEnabled'>,
    @Optional() private readonly permissions?: PermissionService,
  ) {}

  async get(user: RequestUser): Promise<RecommendationsResponse> {
    const now = new Date();
    const [build, awards, lists] = await Promise.all([this.personalBuild(user, now), this.awardRows(now), this.lists?.current(now, 'page')]);
    const { generatedAt, personal, picks, dismissal, dismissals, hideGoodreads, rateNext, events } = build;
    const curated = listRows(lists ?? [], (list, book, index) => {
      const item = rawItem(list, book, index);
      const title = listTitle(item);
      const series = primarySeries(title);
      if (
        listDismissed(item, dismissal, series?.name) ||
        !isShowable(title, new Set(['en'])) ||
        (title.series.length && series?.index !== FIRST_SERIES_INDEX && !series?.opens)
      )
        return undefined;
      return toBuiltItem(title, item.reason, item);
    });

    const sections = await this.annotated([...picks, ...curated, ...awards.map(({ section }) => section)], user, hideGoodreads);
    const learned = await this.learned(events, user, dismissals);
    await this.recordServed(user, sections, now);
    return {
      generatedAt,
      personal,
      restricted: this.ownership.isRestricted(user),
      sections,
      ...(rateNext ? { rateNext } : {}),
      ...(learned.length ? { learned } : {}),
    };
  }

  async personalBuild(user: RequestUser, now: Date) {
    const [state, { audible }, rateNext] = await Promise.all([
      this.store.getState(user.id),
      this.providerConfig.getConfig(),
      this.learning?.rateNext(user, now),
    ]);
    await this.store.markViewed(user.id, now, audible.enabled);
    const dismissals = this.learning || this.lists || state?.sections?.length ? await this.store.dismissals(user.id) : [];
    const dismissal = dismissalFilter(dismissals);
    const usedGoodreads = state?.sections?.some(({ items }) =>
      items.some(({ goodreads, voteSources }) => goodreads || voteSources?.includes('goodreads')),
    );
    const hideGoodreads = !!(usedGoodreads && this.lists && !(await this.lists.goodreadsEnabled(now)));
    const generatedAt = state?.generatedAt?.toISOString() ?? null;

    let personal: DiscoverPersonalState = 'source_off';
    if (audible.enabled) {
      const expired = !state?.generatedAt || now.getTime() - state.generatedAt.getTime() > DISCOVER_MAX_BUILD_AGE_MS;
      if (expired || state.state === 'source_off' || hideGoodreads) await this.store.requestBuild(user.id, now);
      personal =
        expired || (state.state === 'source_off' && !state.sections?.length) ? 'building' : state.state === 'needs_seeds' ? 'needs_seeds' : 'ready';
    }

    const saved = personal === 'ready' ? (state?.sections ?? []) : [];
    const keys = [...new Set(saved.flatMap(({ items }) => items.map(({ workKey: key }) => key)))];
    const exposure = await this.learning?.exposures(user.id, now, keys);
    const picks = saved.map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          !dismissal(item) &&
          (!hideGoodreads || (!item.goodreads && (item.voteSources?.[0] !== 'goodreads' || item.reason.kind === 'list'))) &&
          (!exposure || exposure(item.workKey) > 0),
      ),
    }));
    return { generatedAt, personal, picks, hideGoodreads, dismissal, dismissals, rateNext, events: state?.summary?.events ?? [] };
  }

  recordServed(user: RequestUser, sections: DiscoverSection[], now: Date) {
    return this.learning?.recordServed(user.id, sections, now);
  }

  isRestricted(user: RequestUser): boolean {
    return this.ownership.isRestricted(user);
  }

  async browseVisible(rows: BrowseHeaderDraft[], user: RequestUser): Promise<BrowseHeaderDraft[]> {
    let visible: Set<string> | undefined;
    if (this.isRestricted(user)) {
      const checked = this.checkedWorks(user);
      const unique = [...new Map(rows.flatMap(({ items }) => items.map((item) => [annotationKey(item), item]))).values()];
      const unchecked = unique.filter((item) => !checked.has(annotationKey(item)));
      visible = new Set(unique.flatMap((item) => (checked.get(annotationKey(item)) ? [annotationKey(item)] : [])));
      if (unchecked.length) {
        const startedAt = Date.now();
        this.logger.debug(`[discover.browse_visibility] [start] userId=${user.id} works=${unchecked.length} - Checking browse visibility`);
        try {
          for (const batch of chunk(unchecked, 500)) {
            const works = new Set((await this.ownership.visibleWorks(batch, user)).map(annotationKey));
            for (const item of batch) checked.set(annotationKey(item), works.has(annotationKey(item)));
            for (const key of works) visible.add(key);
          }
          this.logger.debug(
            `[discover.browse_visibility] [end] userId=${user.id} durationMs=${Date.now() - startedAt} visible=${visible.size} - Checked browse visibility`,
          );
        } catch (error) {
          const errorClass = error instanceof Error ? error.name : 'UnknownError';
          this.logger.warn(
            `[discover.browse_visibility] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not check browse visibility"`,
          );
          throw error;
        }
      }
    }

    const personal = rows.filter(({ source }) => source === 'for_you').map(asBuiltSection);
    const mayNameSeed = personal.length ? await this.seedVisibility(personal, user) : () => true;
    return rows.flatMap((row) => {
      const items = visible ? row.items.filter((item) => visible.has(annotationKey(item))) : row.items;
      if (row.kind === 'because_you_read' && !row.items.every(({ reason, seed }) => reason.kind !== 'seeds' || mayNameSeed(seed))) return [];
      if (row.source === 'for_you' && row.kind !== 'highly_recommended' && items.length < MIN_ITEMS[row.kind]) return [];
      return [{ ...row, items }];
    });
  }

  /** The works already checked for a restricted reader in the last few minutes, keeping a bounded number of readers. */
  private checkedWorks(user: RequestUser): Map<string, boolean> {
    const now = Date.now();
    // Keyed by the filters too, so changing them takes effect at once rather than after the five minutes.
    const key = `${user.id}:${JSON.stringify(user.contentFilters)}`;
    const saved = this.visibility.get(key);
    if (saved && now - saved.at < VISIBILITY_TTL_MS) return saved.checked;
    for (const [id, entry] of this.visibility) if (now - entry.at >= VISIBILITY_TTL_MS) this.visibility.delete(id);
    if (this.visibility.size >= VISIBILITY_READERS) this.visibility.delete(this.visibility.keys().next().value!);
    const fresh = { at: now, checked: new Map<string, boolean>() };
    this.visibility.set(key, fresh);
    return fresh.checked;
  }

  annotateBrowse(
    rows: BrowseHeaderDraft[],
    user: RequestUser,
    hideGoodreads: boolean,
    libraryId: number | null,
    mentions: MentionLookup,
  ): Promise<DiscoverSection[]> {
    return this.annotated(rows.map(asBuiltSection), user, hideGoodreads, { libraryId, mentions });
  }

  async getAwards(user: RequestUser): Promise<DiscoverAwardsResponse> {
    const [awards] = await Promise.all([this.catalog.list(user), this.recordAwardView(user.id)]);
    return awards;
  }

  async getAwardYears(id: AwardId, from: number | undefined, limit: number, user: RequestUser): Promise<DiscoverAwardYearsResponse> {
    const [years] = await Promise.all([this.catalog.years(id, from, limit, user), this.recordAwardView(user.id)]);
    return years;
  }

  async dismiss(user: RequestUser, work: DismissedWork): Promise<{ workKey: string }> {
    const key = workKey(work);
    // A book is liked or turned down, never both.
    await this.store.removeLike(user.id, key);
    await this.store.addDismissal(user.id, { ...work, workKey: key });
    await this.learning?.clearExposure(user.id, key);
    return { workKey: key };
  }

  async like(user: RequestUser, work: DismissedWork & { audibleId?: string | null }): Promise<{ workKey: string }> {
    const key = workKey(work);
    await this.store.removeDismissal(user.id, key);
    await this.store.addLike(user.id, {
      workKey: key,
      title: work.title,
      authors: work.authors,
      seriesName: work.seriesName ?? null,
      audibleId: normalizeDiscoverAsin(work.audibleId ?? null),
    });
    await this.store.requestBuild(user.id, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
    return { workKey: key };
  }

  async undoLike(user: RequestUser, key: string): Promise<void> {
    await this.store.removeLike(user.id, key);
    await this.store.requestBuild(user.id, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
  }

  async skipRate(user: RequestUser, bookId: number): Promise<void> {
    await this.learning?.skipRate(user, bookId);
  }

  async undoDismissal(user: RequestUser, key: string): Promise<void> {
    await this.store.removeDismissal(user.id, key);
    await this.store.requestBuild(user.id, new Date());
  }

  private async recordAwardView(userId: number): Promise<void> {
    const now = new Date();
    try {
      await this.store.markViewed(userId, now, false);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_view] [fail] userId=${userId} durationMs=${Date.now() - now.getTime()} errorClass=${sanitizeLogValue(errorClass)} error="Could not record award catalog view"`,
      );
    }
  }

  async awardRows(now: Date): Promise<{ awardId: AwardId; year: number; section: BuiltSection }[]> {
    const startedAt = Date.now();
    try {
      const rows = new Map((await this.awards.current(new Date(now.getTime() - DISCOVER_MAX_BUILD_AGE_MS))).map((row) => [row.awardId, row]));
      return AWARDS.flatMap((award) => {
        const row = rows.get(award.id);
        return row && !award.ended ? [{ award, row }] : [];
      })
        .sort((a, b) => b.row.year - a.row.year || b.award.month - a.award.month)
        .map(({ award, row }) => ({
          awardId: award.id,
          year: row.year,
          section: {
            id: `award:${award.id}`,
            kind: 'award',
            sources: ['wikipedia'],
            title: `${award.title} ${row.year}`,
            ...(award.category ? { subtitle: award.category } : {}),
            items: row.items.map(({ item }) => item),
          },
        }));
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_rows] [fail] durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not read award rows" - returning personal rows only`,
      );
      return [];
    }
  }

  async learned(events: LearnedEvent[], user: RequestUser, dismissals: DismissedWork[]) {
    if (!events.length || !this.learning) return [];
    const byId = await this.learning.visibleBookIds(
      user,
      events.flatMap(({ bookId }) => bookId ?? []),
    );
    const unlinked = events.filter(({ bookId }) => bookId === undefined);
    // Dismissed and requested picks are not in the library, so only content filters may hide them.
    const other = this.ownership.isRestricted(user) ? await this.ownership.visibleWorks(unlinked, user) : unlinked;
    return events
      .filter(
        (event) =>
          (event.bookId === undefined ? other.includes(event) : byId.has(event.bookId)) &&
          (event.kind !== 'dismissed' || dismissals.some((dismissal) => workKey(dismissal) === workKey(event))),
      )
      .map(({ kind, title, rating }) => ({ kind, title, ...(rating !== undefined ? { rating } : {}) }));
  }

  private async annotated(
    sections: BuiltSection[],
    user: RequestUser,
    hideGoodreads: boolean,
    browse?: { libraryId: number | null; mentions: MentionLookup },
  ): Promise<DiscoverSection[]> {
    const unique = new Map<string, BuiltItem>(sections.flatMap(({ items }) => items.map((item) => [annotationKey(item), item])));
    if (unique.size === 0) return [];

    const lists = sections.filter(({ kind }) => kind === 'list');
    // List and award rows keep a book the reader finished, marked read, so a short list is not lost.
    const curated = sections.filter(({ kind }) => kind === 'list' || kind === 'award');
    const listKeys = new Map<string, Set<string>>();
    const readKeys = new Set<string>();
    const selectLists = curated.length
      ? async (visible: Awaited<ReturnType<DiscoverOwnershipService['annotate']>>) => {
          const byKey = new Map(visible.map((item) => [annotationKey(item), item]));
          const canRequest = this.permissions?.userHas(user, Permission.BookRequestAccess) ?? false;
          const owned = (item: (typeof visible)[number]) =>
            [item.ebook.ownedBookId, item.audiobook.ownedBookId].filter((id): id is number => id !== null);
          const curatedItems = curated.flatMap(({ items }) => items.flatMap((item) => byKey.get(annotationKey(item)) ?? []));
          const known = await this.learning?.knownWorks(
            user.id,
            [...new Set(curatedItems.flatMap(owned))],
            curatedItems.map(({ title }) => title),
          );
          const finished = (item: Pick<BuiltItem, 'title' | 'authors'>, ids: number[]): boolean | undefined => {
            const matches = [
              ...ids.flatMap((id) => known?.ids.get(id) ?? []),
              ...(known?.titles.get(item.title.toLowerCase()) ?? []).filter((work) => sameWork(work, item)).map((work) => work.finished),
            ];
            return matches.length ? matches.some(Boolean) : undefined;
          };
          for (const item of curatedItems) if (finished(item, owned(item))) readKeys.add(annotationKey(item));
          if (browse) return visible;
          const selected = new Set(sections.filter(({ kind }) => kind !== 'list').flatMap(({ items }) => items.map(annotationKey)));

          for (const section of lists) {
            const keys = new Set<string>();
            for (const item of section.items) {
              const key = annotationKey(item);
              const state = byKey.get(key);
              if (!state) continue;
              const ids = owned(state);
              if ((!ids.length && !canRequest) || finished(item, ids) === false) continue;
              keys.add(key);
              selected.add(key);
              if (keys.size >= MAX_PICKS_PER_SECTION) break;
            }
            listKeys.set(section.id, keys);
          }
          return visible.filter((item) => selected.has(annotationKey(item)));
        }
      : undefined;
    const works = [...unique.values()];
    const [items, mayNameSeed, mentions, likes] = await Promise.all([
      browse
        ? this.ownership.annotate(works, user, selectLists, browse.libraryId)
        : selectLists
          ? this.ownership.annotate(works, user, selectLists)
          : this.ownership.annotate(works, user),
      this.seedVisibility(sections, user),
      browse?.mentions ?? this.mentions.lookup(),
      this.store.likes(user.id),
    ]);
    const liked = likedFilter(likes);
    const annotated = new Map(items.map((item) => [annotationKey(item), item]));
    const mayName = ({ reason, seed }: BuiltItem) => reason.kind !== 'seeds' || mayNameSeed(seed);
    return sections.flatMap((section) => {
      const sources = new Set<string>();
      const listSources = new Map<DiscoverSource, number>();
      if (section.kind === 'because_you_read' && !section.items.every(mayName)) return [];
      const items = section.items.flatMap((item) => {
        const state = annotated.get(annotationKey(item));
        if (!state) return [];
        if (!browse && section.kind === 'list' && !listKeys.get(section.id)?.has(annotationKey(item))) return [];
        const named = mayName(item);
        for (const source of item.voteSources ?? (item.reason.kind === 'seeds' ? ['audible'] : [])) sources.add(source);
        for (const source of item.listSources ?? []) listSources.set(source, (listSources.get(source) ?? 0) + 1);
        const shown = {
          ...item,
          reason: named ? item.reason : null,
          ...(item.signals
            ? {
                signals: item.signals.filter((signal) =>
                  'source' in signal && signal.source === 'goodreads'
                    ? !hideGoodreads && mayNameSeed(item.goodreadsSeed)
                    : signal.kind !== 'seeds' || named,
                ),
              }
            : {}),
          ebook: state.ebook,
          audiobook: state.audiobook,
          ...((section.kind === 'list' || section.kind === 'award') && readKeys.has(annotationKey(item)) ? { read: true } : {}),
          ...(liked(item) ? { liked: true } : {}),
        };
        delete shown.seed;
        delete shown.goodreads;
        delete shown.goodreadsSeed;
        delete shown.voteSources;
        delete shown.listSources;
        return [shown];
      });
      if (!browse && items.length < MIN_ITEMS[section.kind]) return [];
      const voteSources = (['audible', 'goodreads'] as const).filter((source) => sources.has(source) && (!hideGoodreads || source !== 'goodreads'));
      // A row no reader votes filled, such as nonfiction from the lists, names its lists instead, most used first.
      const fromLists = [...listSources].sort(([, a], [, b]) => b - a).map(([source]) => source);
      return [
        {
          ...section,
          sources: section.sources ?? (voteSources.length ? voteSources : fromLists),
          items: items.map((item) => ({ ...item, awards: mentions(item) })),
        },
      ];
    });
  }

  /** Content filters can hide a book its reader finished earlier, and then no pick may name it. */
  private async seedVisibility(sections: BuiltSection[], user: RequestUser): Promise<(seed: BuiltItem['seed']) => boolean> {
    if (!this.learning && !this.ownership.isRestricted(user)) return () => true;
    const seeds = new Map(
      sections.flatMap(({ items }) =>
        items.flatMap(({ seed, goodreadsSeed }) => [seed, goodreadsSeed].flatMap((work) => (work ? [[JSON.stringify(work), work] as const] : []))),
      ),
    );
    const visible = new Set((await this.ownership.visibleWorks([...seeds.values()], user)).map((seed) => JSON.stringify(seed)));
    return (seed) => !!seed && visible.has(JSON.stringify(seed));
  }
}
