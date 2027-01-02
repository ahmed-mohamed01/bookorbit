import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  Permission,
  type DiscoverAwardsResponse,
  type DiscoverAwardYearsResponse,
  type DiscoverPersonalState,
  type DiscoverItem,
  type DiscoverTodaysPick,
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
import { yearItems } from './awards/award-year';
import { AWARDS, type AwardId } from './awards/award.config';
import type { BrowseHeaderDraft } from './browse/browse-header';
import type { ItemWithSignalSeeds } from './discover-builder.service';
import type { LatelyItem } from './picking/lately';
import { LATELY_ROW_ID, leastItems } from './picking/taste-row-ids';
import { TodaysPickService, isPersonal, requiresGoodreads } from './todays-pick';
import { withoutSeriesPicks } from './pipeline/series-picks';
import { moodsOf } from './pipeline/moods';
import { FeelService } from './feel/feel.service';
import { DiscoverLearningRepository, type LearnedEvent } from './discover-learning.repository';
import { withoutLegacyListLink } from './lists/list-link';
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
  EXPOSURE_ROTATION_HEAD,
  EXPOSURE_ROTATION_WINDOW,
  FIRST_SERIES_INDEX,
  MAX_PICKS_PER_SECTION,
  MIN_BECAUSE_PICKS,
  MIN_LIGHTER_PICKS,
  MIN_FOR_YOU_PICKS,
  MIN_LANE_PICKS,
  MIN_LIST_PICKS,
} from './discover.constants';
import { normalizeDiscoverAsin } from './providers/audible-similar.client';
import { FOR_YOU_TITLE, toBuiltItem, type BuiltItem, type BuiltSection } from './pipeline/pick-scoring';
import { ReaderStateRepository } from './reader-state/reader-state.repository';
import { ComingSoonService } from './releases/coming-soon.service';
import type { ReaderWork } from './reader-state/reader-work';
import { sameWork, workKey } from './pipeline/work-identity';
import { isTasteRow } from './picking/taste-row-ids';
import { TasteSettingsService } from './tastes/taste-settings.service';

type DiscoverApiStore = Pick<
  DiscoverStoreRepository,
  'getState' | 'markViewed' | 'markAllDue' | 'markDue' | 'requestBuild' | 'dismissals' | 'likes' | 'addLike' | 'removeLike'
>;
type FeedBuild = Pick<Awaited<ReturnType<RecommendationsService['personalBuild']>>, 'dismissal' | 'picks' | 'hideGoodreads' | 'saved'>;
type BrowseAnnotation = { libraryId: number | null; mentions: MentionLookup };
type AudibleConfigReader = { getConfig(): Promise<{ audible: { enabled: boolean } }> };

/** How long a restricted reader's checked works are reused, so paging and searching do not check every shelf again. */
export const VISIBILITY_TTL_MS = 5 * 60_000;
const VISIBILITY_READERS = 200;

const MIN_ITEMS: Record<DiscoverSectionKind, number> = {
  for_you: MIN_FOR_YOU_PICKS,
  because_you_read: MIN_BECAUSE_PICKS,
  more_like: MIN_BECAUSE_PICKS,
  lighter: MIN_LIGHTER_PICKS,
  series: 1,
  coming_soon: 1,
  genre: MIN_LANE_PICKS,
  list: MIN_LIST_PICKS,
  award: 1,
};

function annotationKey(item: Pick<BuiltItem, 'workKey' | 'audibleId'>): string {
  return `${item.workKey}:${item.audibleId ?? ''}`;
}

function asBuiltSection({ id, kind, title, subtitle, seed, sourceUrl, items, names }: BrowseHeaderDraft): BuiltSection {
  return { id, kind: kind === 'highly_recommended' ? 'award' : kind, title, subtitle, seed, sourceUrl, items, ...(names ? { names } : {}) };
}

function hasNamedSeed({ kind }: BuiltSection): boolean {
  return kind === 'because_you_read' || kind === 'more_like';
}

/** A build that came back empty keeps the last good build's time, so changes are read from the later attempt. */
function latest(generatedAt: Date, attemptedAt: Date | null): Date {
  return attemptedAt && attemptedAt > generatedAt ? attemptedAt : generatedAt;
}

function rotateHead(items: BuiltItem[], exposure: (key: string, strength: number) => number, lately = false): BuiltItem[] {
  if (!lately && items.length <= EXPOSURE_ROTATION_HEAD) return items;
  const window = items.slice(0, EXPOSURE_ROTATION_WINDOW).map((item, index) => {
    const strength = item.score
      ? Math.max(0.01, Math.min(1, Object.values(item.score).reduce((total, { points }) => total + points, 0) / 100))
      : 1 - index / (2 * EXPOSURE_ROTATION_WINDOW);
    const factor = exposure(item.workKey, strength);
    return { item, index, factor, rank: strength * factor };
  });
  if (window.every(({ factor }) => factor === 1)) return items;
  if (lately && items.length <= EXPOSURE_ROTATION_HEAD) {
    return window.sort((a, b) => b.factor - a.factor || a.index - b.index).map(({ item }) => item);
  }
  const head = window
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .slice(0, EXPOSURE_ROTATION_HEAD)
    .sort((a, b) => a.index - b.index);
  const selected = new Set(head.map(({ index }) => index));
  return [...head.map(({ item }) => item), ...items.filter((_, index) => !selected.has(index))];
}

function awardSection(id: string, { title, category }: (typeof AWARDS)[number], year: number, items: BuiltItem[]): BuiltSection {
  return { id, kind: 'award', sources: ['wikipedia'], title: `${title} ${year}`, ...(category ? { subtitle: category } : {}), items };
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);
  private readonly visibility = new Map<string, { at: number; checked: Map<string, boolean> }>();
  /** Readers already put first since the engine was last seen on. */
  private readonly putFirst = new Set<number>();

  constructor(
    @Inject(DiscoverStoreRepository) private readonly store: DiscoverApiStore,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
    @Inject(DiscoverOwnershipService)
    private readonly ownership: Pick<DiscoverOwnershipService, 'annotate' | 'hiddenWorks' | 'isRestricted' | 'visibleWorks'>,
    @Inject(AwardStoreRepository) private readonly awards: Pick<AwardStoreRepository, 'current' | 'history'>,
    @Inject(AwardCatalogService) private readonly catalog: Pick<AwardCatalogService, 'list' | 'years'>,
    @Inject(AwardMentionsService) private readonly mentions: Pick<AwardMentionsService, 'lookup'>,
    @Inject(FeelService) private readonly feel: Pick<FeelService, 'rankingEnabled' | 'setRankingEnabled' | 'profiles'>,
    @Inject(ReaderStateRepository)
    private readonly readerState: Pick<ReaderStateRepository, 'upstreamFilters' | 'savedBooks' | 'hideBook' | 'removeBook'>,
    @Optional()
    @Inject(DiscoverLearningRepository)
    private readonly learning?: Pick<
      DiscoverLearningRepository,
      'exposures' | 'recordServed' | 'rateNext' | 'skipRate' | 'clearExposure' | 'visibleBookIds' | 'knownWorks' | 'opinionsChangedSince'
    >,
    @Optional() @Inject(ListStoreRepository) private readonly lists?: Pick<ListStoreRepository, 'current' | 'goodreadsEnabled'>,
    @Optional() private readonly permissions?: PermissionService,
    @Optional() private readonly todaysPick?: TodaysPickService,
    @Optional() @Inject(ComingSoonService) private readonly comingSoon?: Pick<ComingSoonService, 'section'>,
    @Optional() @Inject(TasteSettingsService) private readonly tastes?: Pick<TasteSettingsService, 'get' | 'read'>,
  ) {}

  async get(user: RequestUser): Promise<RecommendationsResponse> {
    const now = new Date();
    const [build, awards, lists] = await Promise.all([this.personalBuild(user, now), this.awardRows(now), this.lists?.current(now, 'page')]);
    const { generatedAt, personal, picks, dismissal, dismissals, hideGoodreads, rateNext, events } = build;
    const series = picks.filter(({ kind }) => kind === 'series');
    const servedSeries = series.length ? await this.annotated(series, user, hideGoodreads) : [];
    const seriesKeys = new Set(servedSeries.flatMap(({ items }) => items.map(({ workKey }) => workKey)));
    const continuationKeys = new Set(series.flatMap(({ items }) => items.map(({ workKey }) => workKey)));
    const curated = listRows(lists ?? [], (list, book, index) => {
      const item = rawItem(list, book, index);
      const title = listTitle(item);
      const series = primarySeries(title);
      if (
        seriesKeys.has(item.workKey) ||
        listDismissed(item, dismissal, series?.name) ||
        !isShowable(title, new Set(['en'])) ||
        (title.series.length && series?.index !== FIRST_SERIES_INDEX && !series?.opens && !continuationKeys.has(item.workKey))
      )
        return undefined;
      const built = { ...toBuiltItem(title, item.reason, item), ...(item.signals ? { signals: item.signals } : {}) };
      // The catalogue can name other authors than the list, and clients match a dismissal against the book as served.
      return listDismissed(built, dismissal, series?.name) ? undefined : built;
    });

    const annotated = await this.annotated(
      [
        ...picks.filter(({ kind }) => kind !== 'series').map((section) => withoutSeriesPicks(section, seriesKeys)),
        ...curated,
        ...awards.map(({ section }) => ({ ...section, items: section.items.filter((item) => !dismissal(item) && !seriesKeys.has(item.workKey)) })),
      ],
      user,
      hideGoodreads,
    );
    const byId = new Map([...annotated, ...servedSeries].map((section) => [section.id, section]));
    const ordered = [...new Set([...picks, ...annotated].map(({ id }) => id))].flatMap((id) => byId.get(id) ?? []);
    const { sections, today } = await this.feedItems(ordered, user, now, build);
    const learned = await this.learned(events, user, dismissals);
    await this.recordServed(user, sections, now, true, today);
    return {
      generatedAt,
      personal,
      restricted: this.ownership.isRestricted(user),
      sections,
      ...(today ? { today } : {}),
      ...(rateNext ? { rateNext } : {}),
      ...(learned.length ? { learned } : {}),
    };
  }

  async personalBuild(user: RequestUser, now: Date, serving = true) {
    const [state, { audible }, rateNext] = await Promise.all([
      this.store.getState(user.id),
      this.providerConfig.getConfig(),
      serving ? this.learning?.rateNext(user, now) : undefined,
    ]);
    if (serving) await this.store.markViewed(user.id, now, audible.enabled);
    const { dismissals, dismissal } = await this.readerDismissals(user.id);
    const usedGoodreads = state?.sections?.some(({ items }) =>
      items.some(({ goodreads, voteSources }) => goodreads || voteSources?.includes('goodreads')),
    );
    const hideGoodreads = !!((usedGoodreads || (serving && this.todaysPick)) && this.lists && !(await this.lists.goodreadsEnabled(now)));
    const generatedAt = state?.generatedAt?.toISOString() ?? null;

    let personal: DiscoverPersonalState = 'source_off';
    if (audible.enabled) {
      const expired = !state?.generatedAt || now.getTime() - state.generatedAt.getTime() > DISCOVER_MAX_BUILD_AGE_MS;
      if (serving) {
        if (expired || state.state === 'source_off' || (usedGoodreads && hideGoodreads)) await this.store.requestBuild(user.id, now);
        // Dated at the start of time, so that a reader who is here goes ahead of those the switch marked.
        else if (await this.leftOverFromTastes(user.id, state.sections)) {
          if (await this.store.requestBuild(user.id, new Date(0))) this.putFirst.add(user.id);
        } else if (state.generatedAt && (await this.learning?.opinionsChangedSince(user.id, latest(state.generatedAt, state.attemptedAt)))) {
          await this.store.requestBuild(user.id, new Date(now.getTime() + DISCOVER_LIKE_BUILD_DELAY_MS));
        }
      }
      personal =
        expired || (state.state === 'source_off' && !state.sections?.length) ? 'building' : state.state === 'needs_seeds' ? 'needs_seeds' : 'ready';
    }

    const saved = personal === 'ready' ? (state?.sections ?? []) : [];
    const picks = saved.map((section) => ({
      ...section,
      ...(section.kind === 'for_you' ? { title: FOR_YOU_TITLE } : {}),
      items: section.items.filter((item) => !dismissal(item) && (!hideGoodreads || !requiresGoodreads(item))),
    }));
    if (serving && this.learning) {
      const rotating = picks.filter(
        (section) =>
          isPersonal(section) && section.kind !== 'series' && (section.items.length > EXPOSURE_ROTATION_HEAD || section.id === LATELY_ROW_ID),
      );
      const keys = [...new Set(rotating.flatMap(({ items }) => items.slice(0, EXPOSURE_ROTATION_WINDOW).map(({ workKey }) => workKey)))];
      if (keys.length) {
        const exposure = await this.learning.exposures(user.id, now, keys);
        for (const section of rotating) section.items = rotateHead(section.items, exposure, section.id === LATELY_ROW_ID);
      }
    }
    const releases = serving ? await this.comingSoon?.section(user, now, dismissal) : undefined;
    if (releases) picks.push(releases);
    return {
      generatedAt,
      personal,
      saved,
      picks,
      hideGoodreads,
      dismissal,
      dismissals,
      rateNext,
      events: state?.summary?.events ?? [],
      laneWeights: state?.summary?.weights,
      fit: personal === 'ready' ? state?.summary?.fit : undefined,
    };
  }

  /** A saved page made by taste, now that the engine is off, for a reader not yet put first. A failed read keeps the page. */
  private async leftOverFromTastes(userId: number, sections: BuiltSection[] | null | undefined): Promise<boolean> {
    const byTaste = sections?.some(({ id, items }) => isTasteRow(id) || items.some((item) => 'latelyTaste' in item));
    if (!byTaste || !this.tastes) return false;
    const enabled = (await this.tastes.read().catch(() => null))?.enabled;
    if (enabled) this.putFirst.delete(userId);
    return enabled === false && !this.putFirst.has(userId);
  }

  async readerDismissals(userId: number) {
    const [dismissals, upstream] = await Promise.all([this.store.dismissals(userId), this.readerState.upstreamFilters(userId)]);
    const fork = dismissalFilter(dismissals);
    return { dismissals, dismissal: (work: DismissedWork) => fork(work) || upstream(work) };
  }

  async dailyPick(
    annotated: DiscoverSection[],
    user: RequestUser,
    now: Date,
    build: FeedBuild,
    browse?: BrowseAnnotation,
  ): Promise<DiscoverTodaysPick | undefined> {
    return this.todaysPick?.pick(
      user,
      annotated,
      now,
      build.dismissal,
      async (saved) => {
        const section = build.picks.find(({ items }) => items.some(({ workKey }) => workKey === saved.workKey));
        const current = section?.items.find(({ workKey }) => workKey === saved.workKey);
        if (section && current) {
          const [refreshed] = await this.annotated([{ ...section, items: [current] }], user, build.hideGoodreads, browse, false);
          if (refreshed?.items[0]) return refreshed.items[0];
        }
        const neutral = { kind: 'list' as const, listTitle: '', otherListCount: 0 };
        const snapshot = { ...saved };
        delete snapshot.liked;
        // Both can name a book this reader may no longer open.
        delete snapshot.tierReason;
        delete snapshot.matchSeed;
        delete snapshot.moods;
        const [visible] = await this.ownership.annotate(
          [
            {
              ...snapshot,
              reason: neutral,
              signals: saved.signals?.filter(({ kind }) => kind === 'rating' || kind === 'genre' || kind === 'list').map(withoutLegacyListLink),
            },
          ],
          user,
          undefined,
          browse?.libraryId,
        );
        if (!visible) return undefined;
        const liked = likedFilter(await this.store.likes(user.id));
        return {
          ...visible,
          ...(liked(visible) ? { liked: true } : {}),
          reason: saved.reason?.kind === 'seeds' ? null : saved.reason,
          awards: (browse?.mentions ?? (await this.mentions.lookup()))(visible),
        };
      },
      { hidden: build.hideGoodreads, sections: build.saved },
    );
  }

  async feedItems(
    annotated: DiscoverSection[],
    user: RequestUser,
    now: Date,
    build?: FeedBuild,
    browse?: BrowseAnnotation,
  ): Promise<{ sections: DiscoverSection[]; today?: DiscoverTodaysPick }> {
    const today = build && (await this.dailyPick(annotated, user, now, build, browse));
    // Today's pick stays in its row: clients that show it as a header leave it out there, and older ones still see it.
    const sections = annotated.filter(({ items }) => items.length > 0);
    const items = [...sections.flatMap(({ items }) => items), ...(today ? [today.item] : [])];
    const unique = [...new Map(items.map((item) => [workKey(item), item])).values()];
    const [profiles, saved] = await Promise.all([
      unique.length ? this.feel.profiles(unique) : undefined,
      this.readerState.savedBooks(user.id, items),
    ]);
    const withMoods = (item: DiscoverItem) => {
      const profile = profiles?.get(workKey(item));
      const current = { ...item, ...(profile ? { moods: moodsOf(profile) } : {}) };
      if (saved(item)) current.saved = true;
      else delete current.saved;
      return current;
    };
    const withMoodSections = sections.map((section) => {
      const items = section.items.map(withMoods);
      return { ...section, items: section.kind === 'lighter' ? items.filter(({ moods }) => !moods?.includes('dark')) : items };
    });
    return {
      sections: withMoodSections.filter(({ items }) => items.length > 0),
      ...(today ? { today: { ...today, item: withMoods(today.item) } } : {}),
    };
  }

  recordServed(user: RequestUser, sections: DiscoverSection[], now: Date, showHead = true, today?: DiscoverTodaysPick) {
    const shown = today ? [{ id: today.sectionId, kind: 'for_you' as const, title: '', items: [today.item] }, ...sections] : sections;
    return this.learning?.recordServed(user.id, shown, now, showHead);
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
    return rows.flatMap(({ names, ...row }) => {
      if (names && !names.every(mayNameSeed)) return [];
      const items = visible ? row.items.filter((item) => visible.has(annotationKey(item))) : row.items;
      if (hasNamedSeed(asBuiltSection(row)) && !row.items.every(({ reason, seed }) => reason.kind !== 'seeds' || mayNameSeed(seed))) return [];
      if (row.source === 'for_you' && row.kind !== 'highly_recommended' && items.length < leastItems(row.id, MIN_ITEMS[row.kind])) return [];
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
    requests = true,
  ): Promise<DiscoverSection[]> {
    return this.annotated(rows.map(asBuiltSection), user, hideGoodreads, { libraryId, mentions, requests });
  }

  async annotateSaved<T extends DiscoverItem>(items: T[], user: RequestUser, libraryId?: number | null): Promise<T[]> {
    const states = await this.ownership.annotate(
      items.map((item) => ({ ...item, reason: item.reason ?? { kind: 'list', listTitle: '', otherListCount: 0 } })),
      user,
      undefined,
      libraryId,
    );
    const byKey = new Map(states.map((item) => [annotationKey(item), item]));
    return items.flatMap((item) => {
      const state = byKey.get(annotationKey(item));
      return state ? [{ ...item, ebook: state.ebook, audiobook: state.audiobook }] : [];
    });
  }

  async visibleArticleWorks<T extends DismissedWork & { audibleId: null }>(works: T[], user: RequestUser): Promise<T[]> {
    return this.isRestricted(user) ? this.ownership.visibleWorks(works, user) : works;
  }

  async visibleSaved<T extends DiscoverItem>(items: T[], user: RequestUser): Promise<T[]> {
    if (!this.isRestricted(user)) return items;
    const visible: T[] = [];
    for (const batch of chunk(items, 500)) visible.push(...(await this.ownership.visibleWorks(batch, user)));
    return visible;
  }

  async feelRanking(): Promise<{ enabled: boolean }> {
    return { enabled: await this.feel.rankingEnabled() };
  }

  async setFeelRanking(enabled: boolean): Promise<{ enabled: boolean }> {
    await this.feel.setRankingEnabled(enabled);
    await this.store.markAllDue(new Date());
    return { enabled };
  }

  async getAwards(user: RequestUser): Promise<DiscoverAwardsResponse> {
    const [awards] = await Promise.all([this.catalog.list(user), this.recordAwardView(user.id)]);
    return awards;
  }

  async getAwardYears(id: AwardId, from: number | undefined, limit: number, user: RequestUser): Promise<DiscoverAwardYearsResponse> {
    const [years] = await Promise.all([this.catalog.years(id, from, limit, user), this.recordAwardView(user.id)]);
    return years;
  }

  async catalogueAwardYear(id: AwardId, year: number, user: RequestUser) {
    return (await this.catalog.years(id, year, 1, user, true)).years[0];
  }

  async dismiss(user: RequestUser, work: ReaderWork): Promise<{ workKey: string }> {
    const key = workKey(work);
    await this.readerState.hideBook(user.id, { ...work, workKey: key });
    await this.learning?.clearExposure(user.id, key);
    await this.store.markDue(user.id, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
    return { workKey: key };
  }

  async like(user: RequestUser, work: DismissedWork & { audibleId?: string | null }): Promise<{ workKey: string }> {
    const key = workKey(work);
    await this.readerState.removeBook(user.id, key, 'hidden');
    await this.store.addLike(user.id, {
      workKey: key,
      title: work.title,
      authors: work.authors,
      seriesName: work.seriesName ?? null,
      audibleId: normalizeDiscoverAsin(work.audibleId ?? null),
    });
    await this.store.markDue(user.id, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
    return { workKey: key };
  }

  async undoLike(user: RequestUser, key: string): Promise<void> {
    await this.store.removeLike(user.id, key);
    await this.store.markDue(user.id, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
  }

  async skipRate(user: RequestUser, bookId: number): Promise<void> {
    await this.learning?.skipRate(user, bookId);
  }

  async undoDismissal(user: RequestUser, key: string): Promise<void> {
    await this.readerState.removeBook(user.id, key, 'hidden');
    await this.store.markDue(user.id, new Date());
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
          section: awardSection(
            `award:${award.id}`,
            award,
            row.year,
            row.items.map(({ item }) => item),
          ),
        }));
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_rows] [fail] durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not read award rows" - returning personal rows only`,
      );
      return [];
    }
  }

  /** Every stored year of every award, winners first. The newest year may be among them; `awardRows` serves that one. */
  async awardYears(): Promise<{ awardId: AwardId; year: number; section: BuiltSection }[]> {
    const startedAt = Date.now();
    try {
      const years = await this.awards.history();
      return years.map((entry) => {
        const award = AWARDS.find(({ id }) => id === entry.awardId)!;
        const items = yearItems(entry).map(({ item }) => item);
        const won = (item: BuiltItem) => Number(item.reason.kind === 'award' && item.reason.result === 'winner');
        return {
          awardId: award.id,
          year: entry.year,
          section: awardSection(
            `award:${award.id}:${entry.year}`,
            award,
            entry.year,
            items.sort((a, b) => won(b) - won(a)),
          ),
        };
      });
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_years] [fail] durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not read earlier award years" - returning no earlier years`,
      );
      throw error;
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
    browse?: { libraryId: number | null; mentions: MentionLookup; requests?: boolean },
    enforceMinimum = true,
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
            [...new Set(curatedItems.flatMap((item) => [...owned(item), ...(item.seriesBookIds ?? [])]))],
            curatedItems.map(({ title }) => title),
          );
          const finished = (item: Pick<BuiltItem, 'title' | 'authors'>, ids: number[]): boolean | undefined => {
            const matches = [
              ...ids.flatMap((id) => known?.ids.get(id) ?? []),
              ...(known?.titles.get(item.title.toLowerCase()) ?? []).filter((work) => sameWork(work, item)).map((work) => work.finished),
            ];
            return matches.length ? matches.some(Boolean) : undefined;
          };
          // A series the reader has read counts as read, its untouched first book included.
          for (const item of curatedItems) if (finished(item, [...owned(item), ...(item.seriesBookIds ?? [])])) readKeys.add(annotationKey(item));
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
        ? this.ownership.annotate(works, user, selectLists, browse.libraryId, browse.requests)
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
    return sections.flatMap(({ names, ...section }) => {
      if (names && !names.every(mayNameSeed)) return [];
      const sources = new Set<string>();
      const listSources = new Map<DiscoverSource, number>();
      if (hasNamedSeed(section) && !section.items.every(mayName)) return [];
      const items = (section.items as (ItemWithSignalSeeds & LatelyItem)[]).flatMap(({ signalSeeds, tierReasonSeeds, tierReason, ...item }) => {
        const state = annotated.get(annotationKey(item));
        if (!state) return [];
        if (
          (section.kind === 'series' || section.kind === 'coming_soon') &&
          (state.ebook.ownedBookId !== null || state.audiobook.ownedBookId !== null)
        )
          return [];
        if (!browse && section.kind === 'list' && !listKeys.get(section.id)?.has(annotationKey(item))) return [];
        const named = mayName(item);
        for (const source of item.voteSources ?? (item.reason.kind === 'seeds' ? ['audible'] : [])) sources.add(source);
        for (const source of item.listSources ?? []) listSources.set(source, (listSources.get(source) ?? 0) + 1);
        const shown = {
          ...item,
          reason: named ? item.reason : null,
          ...(tierReason && tierReasonSeeds?.length && tierReasonSeeds.every(mayNameSeed) ? { tierReason } : {}),
          ...(item.signals
            ? {
                signals: item.signals.map(withoutLegacyListLink).filter((signal) => {
                  if ('source' in signal && signal.source === 'goodreads') return !hideGoodreads && mayNameSeed(item.goodreadsSeed);
                  if (signal.kind === 'seeds') return named;
                  if (signal.kind === 'comparison' || signal.kind === 'shared_lists' || signal.kind === 'feel') {
                    return !!signalSeeds?.length && signalSeeds.every(mayNameSeed);
                  }
                  return true;
                }),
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
        delete shown.latelyScore;
        delete shown.latelyTaste;
        return [shown];
      });
      if (!browse && enforceMinimum && items.length < leastItems(section.id, MIN_ITEMS[section.kind])) return [];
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

  /** Content filters or library access can hide a book its reader finished earlier, and then no pick may name it. */
  private async seedVisibility(sections: BuiltSection[], user: RequestUser): Promise<(seed: BuiltItem['seed']) => boolean> {
    if (!this.learning && !this.ownership.isRestricted(user)) return () => true;
    const seeds = new Map(
      sections.flatMap(({ items, names = [] }) =>
        [
          ...names,
          ...(items as ItemWithSignalSeeds[]).flatMap(({ seed, goodreadsSeed, signalSeeds, tierReasonSeeds }) => [
            seed,
            goodreadsSeed,
            ...(signalSeeds ?? []),
            ...(tierReasonSeeds ?? []),
          ]),
        ].flatMap((work) => (work ? [[JSON.stringify(work), work] as const] : [])),
      ),
    );
    const keys = async (works: Promise<unknown[]>) => new Set((await works).map((work) => JSON.stringify(work)));
    if (!(await this.tastes?.get())?.enabled) {
      const visible = await keys(this.ownership.visibleWorks([...seeds.values()], user));
      return (seed) => !!seed && visible.has(JSON.stringify(seed));
    }
    // A row made by taste may name a liked book that is in no library.
    const hidden = await keys(this.ownership.hiddenWorks([...seeds.values()], user));
    return (seed) => !!seed && !hidden.has(JSON.stringify(seed));
  }
}
