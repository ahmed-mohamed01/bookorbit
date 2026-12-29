import { CANDIDATE_TITLES, type SavedCandidate } from '../modules/recommendations/candidates/candidate-titles.service';
import { DISCOVER_CACHE_VERSION, FIRST_SERIES_INDEX } from '../modules/recommendations/discover.constants';
import { primarySeries } from '../modules/recommendations/pipeline/pick-filter';
import { authorToken, sameWork, workKey, type WorkRef } from '../modules/recommendations/pipeline/work-identity';
import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import { sameSeries } from '../modules/recommendations/tastes/taste-books';
import { SAVED_THREADS, type ThreadBook } from '../modules/recommendations/threads/thread-books';
import { isHidden, type HiddenSeries, type ReaderPast } from './replay-folds';
import type { SavedData } from './replay-saved';

export const WHY = {
  none: 'no saved source names it',
  notThen: 'named only beside books they did not have then',
  notLookedUp: 'named by an award, list or thread, but its title is not looked up',
  unsavedPage: 'only a later volume is named, and the page of its series is not saved',
  noRecord: 'looked up, but it has no record yet',
  leftOut: 'named on a saved list of a book they had, but that list is not the one kept for the book, or a rule left it out',
  noTaste: 'known, but a rule left it out or it suits no taste',
} as const;
export type Why = keyof typeof WHY;

/** How many saved places name a hidden series, without the lists of its own books. */
export interface Named {
  awards: number;
  lists: number;
  /** In discussion threads about books the reader had then, and about others. */
  threads: number;
  otherThreads: number;
  /** On the "readers also bought" lists of books the reader had then, and of others. */
  similar: number;
  otherSimilar: number;
}

type NamedWork = WorkRef & { seriesName?: string | null };

interface Mention {
  work: NamedWork;
  source: 'awards' | 'lists' | 'threads' | 'similar';
  /** The key of the book whose threads they are, or the store ID of the book whose list it is. */
  beside?: string;
  title?: DiscoverTitle;
}

/** Every saved award, list, thread and "also bought" list, by the authors it names. */
export class SavedSources {
  private readonly byAuthor = new Map<string, Mention[]>();
  private readonly titled = new Map<string, DiscoverTitle[]>();
  private readonly owners = new Map<string, DiscoverTitle>();

  constructor(
    private readonly saved: SavedData,
    private readonly region: string,
  ) {
    const { answers, awards, lists } = saved;
    for (const { books } of [...awards.latest, ...awards.identified]) for (const work of books) this.add({ work, source: 'awards' });
    const stored = new Map([...lists.browse, ...lists.current, ...lists.web, ...lists.clubs].map((list) => [list.listId, list]));
    for (const { books } of stored.values()) for (const work of books) this.add({ work, source: 'lists' });
    for (const [beside, { books }] of answers.entriesOf<{ books: ThreadBook[] }>('feel', SAVED_THREADS)) {
      for (const { title, author } of books) this.add({ work: { title, authors: [author] }, source: 'threads', beside });
    }
    for (const [, title] of answers.entriesOf<DiscoverTitle | null>('match', region)) if (title) this.owners.set(title.asin, title);
    for (const [, titles] of answers.entriesOf<DiscoverTitle[]>('series', region)) for (const title of titles) this.owners.set(title.asin, title);
    for (const [key, titles] of answers.entriesOf<DiscoverTitle[]>('similar', region)) {
      for (const title of titles) this.add({ work: workOf(title), source: 'similar', beside: key.split('@')[0], title });
    }
    for (const [, { title }] of answers.entriesOf<SavedCandidate>('feel', CANDIDATE_TITLES)) {
      if (title) for (const author of tokensOf(title)) push(this.titled, author, title);
    }
  }

  /** Why a hidden series was not a candidate, as far as what is saved can say. */
  async why(hidden: HiddenSeries, before: ReaderPast, hasRecord: (title: DiscoverTitle) => Promise<boolean>): Promise<{ named: Named; why: Why }> {
    const { named, mentions } = this.named(hidden, before);
    if (!mentions.length) return { named, why: named.otherThreads || named.otherSimilar ? 'notThen' : 'none' };
    const similar = mentions.flatMap(({ title }) => title ?? []);
    if (similar.length) {
      if (similar.some(isFirst)) return { named, why: 'leftOut' };
      for (const title of similar) {
        const asin = primarySeries(title)?.asin;
        if (asin && (await this.saved.answers.get('series', this.region, `${asin}@${DISCOVER_CACHE_VERSION}`))) return { named, why: 'leftOut' };
      }
      if (similar.length === mentions.length) return { named, why: 'unsavedPage' };
    }
    const authors = hidden.works.flatMap(tokensOf);
    const titles = new Set(authors.flatMap((author) => (this.titled.get(author) ?? []).filter((title) => isHidden(hidden, workOf(title)))));
    if (!titles.size) return { named, why: 'notLookedUp' };
    for (const title of titles) if (await hasRecord(title)) return { named, why: 'noTaste' };
    return { named, why: 'noRecord' };
  }

  /** `mentions` are those that could have made it a candidate then. */
  private named(hidden: HiddenSeries, { rows, liked }: ReaderPast): { named: Named; mentions: Mention[] } {
    const named: Named = { awards: 0, lists: 0, threads: 0, otherThreads: 0, similar: 0, otherSimilar: 0 };
    const own = [...rows, ...liked];
    const keys = new Set(own.map(workKey));
    const had = (work: NamedWork) => own.some((one) => sameWork(one, work) || sameSeries(one, { ...work, seriesName: work.seriesName ?? null }));
    const hiddenKeys = new Set(hidden.works.map(workKey));
    const found = new Set(hidden.works.flatMap(tokensOf).flatMap((author) => this.byAuthor.get(author) ?? []));
    const mentions = [...found].filter(({ work, source, beside = '' }) => {
      if (!isHidden(hidden, work)) return false;
      if (source === 'awards' || source === 'lists') {
        named[source]++;
        return true;
      }
      const owner = this.owners.get(beside);
      if (source === 'threads' ? hiddenKeys.has(beside) : owner && isHidden(hidden, workOf(owner))) return false;
      const then = source === 'threads' ? keys.has(beside) : !!owner && had(workOf(owner));
      if (then) named[source]++;
      else named[source === 'threads' ? 'otherThreads' : 'otherSimilar']++;
      return then;
    });
    return { named, mentions };
  }

  private add(mention: Mention): void {
    for (const author of tokensOf(mention.work)) push(this.byAuthor, author, mention);
  }
}

function isFirst(title: DiscoverTitle): boolean {
  const series = primarySeries(title);
  return !series || series.index === FIRST_SERIES_INDEX || !!series.opens;
}

function workOf(title: DiscoverTitle) {
  return { title: title.title, authors: title.authors, seriesName: primarySeries(title)?.name ?? null };
}

function tokensOf({ authors }: { authors: string[] }): string[] {
  return [...new Set(authors.map(authorToken).filter(Boolean))];
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const known = map.get(key);
  if (known) known.push(value);
  else map.set(key, [value]);
}
