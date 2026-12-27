import type { DiscoverAwardsResponse, DiscoverAwardYearsResponse, DiscoverItem } from '@bookorbit/types';
import { Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverLearningRepository } from '../discover-learning.repository';
import { DiscoverOwnershipService } from '../discover-ownership.service';
import { sameWork } from '../pipeline/work-identity';
import { AWARD_ABOUT } from './award-about';
import { AwardMentionsService, sortMentions } from './award-mentions.service';
import { AwardStoreRepository } from './award-store.repository';
import { mergeYear, yearFromLatest, yearItems, type AwardCatalogYear, type AwardYear } from './award-year';
import { AWARDS, type AwardId } from './award.config';

type OwnedItem = Awaited<ReturnType<DiscoverOwnershipService['annotate']>>[number];

@Injectable()
export class AwardCatalogService {
  private readonly logger = new Logger(AwardCatalogService.name);

  constructor(
    private readonly store: AwardStoreRepository,
    private readonly ownership: DiscoverOwnershipService,
    private readonly mentions: AwardMentionsService,
    @Optional() private readonly learning?: DiscoverLearningRepository,
  ) {}

  async list(user: RequestUser): Promise<DiscoverAwardsResponse> {
    const restricted = this.ownership.isRestricted(user);
    const [latest, history] = await this.catalog(user.id, restricted);
    const all = [...history, ...latest];
    const visible = await this.visibleYears(all, user, restricted);
    const awards = AWARDS.flatMap(({ id, title, category, month }) => {
      const years = visible.flatMap(({ awardId, year, books }) => {
        if (awardId !== id) return [];
        const winners = books.filter(({ result }) => result === 'winner').length;
        return [{ year, winners, nominees: books.length - winners }];
      });
      const newest = latest.find(({ awardId }) => awardId === id)?.year ?? years[0]?.year;
      return years.length && newest !== undefined ? [{ award: { id, title, category, about: AWARD_ABOUT[id], years }, newest, month }] : [];
    });
    return { awards: awards.sort((a, b) => b.newest - a.newest || b.month - a.month).map(({ award }) => award) };
  }

  async years(id: AwardId, from: number | undefined, limit: number, user: RequestUser, exact = false): Promise<DiscoverAwardYearsResponse> {
    const restricted = this.ownership.isRestricted(user);
    const [latest, history] = await this.catalog(user.id, restricted, id, from, restricted && !exact ? undefined : limit);
    const candidates = [...history, ...latest].filter(({ year }) => from === undefined || (exact ? year === from : year <= from));
    const page = (await this.visibleYears(candidates, user, restricted)).slice(0, limit);
    if (!page.length) return { years: [] };

    const currentYear = latest[0]?.year;
    const archivedYears = page.flatMap(({ year }) => (year === currentYear ? [] : [year]));
    const [current, archived, lookup] = await Promise.all([
      page.some(({ year }) => year === currentYear) ? this.read('latest_details', user.id, () => this.store.find(id), null) : null,
      archivedYears.length ? this.read('history_details', user.id, () => this.store.history(id, archivedYears), []) : [],
      this.mentions.lookup(),
    ]);
    const details = new Map<number, AwardYear>(archived.map((entry) => [entry.year, entry] as const));
    if (current && current.year === currentYear) details.set(current.year, yearFromLatest(current));

    const itemsByYear = page.map(({ year, books }) =>
      yearItems(mergeYear({ year, books }, details.get(year))).map(({ item }, index) => ({
        ...item,
        audibleId: item.audibleId ?? books[index].audibleId ?? null,
        isbn13: item.isbn13 ?? books[index].isbn13 ?? null,
      })),
    );
    const key = (item: Pick<DiscoverItem, 'workKey' | 'audibleId' | 'isbn13'>) => JSON.stringify([item.workKey, item.audibleId, item.isbn13]);
    const items = new Map(itemsByYear.flat().map((item) => [key(item), item]));
    const owned = await this.read('ownership', user.id, () => this.ownership.annotate([...items.values()], user), null);
    // Without it every book would go out as not owned, offering a request for books the reader has. Clients keep what they show.
    if (!owned) throw new ServiceUnavailableException('Could not read award ownership');
    const byKey = new Map(owned?.map((item) => [key(item), item]));
    const finished = await this.finishedWorks(owned, user.id);
    const award = AWARDS.find(({ id: awardId }) => awardId === id)!;
    const emptyFormat = { ownedBookId: null, requestId: null, requestStatus: null };
    const years = page.flatMap(({ year, books }, index) => {
      const shown = itemsByYear[index].flatMap((item, position): DiscoverItem[] => {
        const state = byKey.get(key(item));
        if (!state && restricted && owned) return [];
        const book = books[position];
        const ownMention = { awardId: id, title: award.title, category: award.category, year, result: book.result };
        return [
          {
            ...item,
            ebook: state?.ebook ?? emptyFormat,
            audiobook: state?.audiobook ?? emptyFormat,
            awards: sortMentions([ownMention, ...lookup(book).filter((mention) => mention.awardId !== id || mention.year !== year)]),
            ...(state && finished(state) ? { read: true } : {}),
          },
        ];
      });
      return shown.length ? [{ year, items: shown }] : [];
    });
    return { years };
  }

  /** Award rows keep a book the reader finished and mark it read, as the Discover page's award rows do. */
  private async finishedWorks(items: OwnedItem[], userId: number): Promise<(item: OwnedItem) => boolean> {
    const ownedIds = (item: OwnedItem) => [item.ebook.ownedBookId, item.audiobook.ownedBookId].filter((id): id is number => id !== null);
    const known = this.learning
      ? await this.read(
          'reading',
          userId,
          () =>
            this.learning!.knownWorks(
              userId,
              [...new Set(items.flatMap(ownedIds))],
              items.map(({ title }) => title),
            ),
          null,
        )
      : null;
    if (!known) return () => false;
    return (item) =>
      ownedIds(item).some((bookId) => known.ids.get(bookId)) ||
      (known.titles.get(item.title.toLowerCase()) ?? []).some((work) => work.finished && sameWork(work, item));
  }

  private catalog(userId: number, restricted: boolean, id?: AwardId, from?: number, limit?: number) {
    return Promise.all([
      this.read('latest', userId, () => this.store.latestCatalog(id), []),
      this.read('history', userId, () => this.store.historyCatalog(id, restricted, from, limit), []),
    ]);
  }

  private async visibleYears(years: AwardCatalogYear[], user: RequestUser, restricted: boolean): Promise<AwardCatalogYear[]> {
    const byYear = new Map(years.map((year) => [`${year.awardId}:${year.year}`, year]));
    const entries = [...byYear.values()].sort((a, b) => b.year - a.year);
    const works = entries.flatMap(({ books }) => books.map((book) => ({ ...book, audibleId: book.audibleId ?? null })));
    const visible = restricted ? new Set(await this.read('visibility', user.id, () => this.ownership.visibleWorks(works, user), [])) : null;
    let offset = 0;
    return entries.flatMap((entry) => {
      const books = entry.books
        .filter(() => {
          const work = works[offset++];
          return !visible || visible.has(work);
        })
        .sort((a, b) => Number(b.result === 'winner') - Number(a.result === 'winner'));
      return books.length ? [{ ...entry, books }] : [];
    });
  }

  private async read<T, F>(source: string, userId: number, load: () => Promise<T>, fallback: F): Promise<T | F> {
    const startedAt = Date.now();
    try {
      return await load();
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_catalog] [fail] userId=${userId} source=${source} durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="Could not read award catalog"`,
      );
      return fallback;
    }
  }
}
