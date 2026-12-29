import { vectorBook } from '../modules/recommendations/candidates/candidate-titles.service';
import type { BookRecord } from '../modules/recommendations/pipeline/book-record';
import { workKey } from '../modules/recommendations/pipeline/work-identity';
import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import type { FitBooks } from '../modules/recommendations/tastes/reader-tastes.service';
import { fitTo, passMark, type FitBook } from '../modules/recommendations/tastes/taste-fit';
import type { SavedTaste } from '../modules/recommendations/tastes/taste-identity';
import { shelvesOf } from '../modules/recommendations/tastes/taste-shelves';
import type { ReplayWays } from './replay-ways';

interface JudgedTitle {
  record: BookRecord | null;
  /** Whether it fits a taste. Undefined when it cannot be compared: no record, only a blurb, or no vectors. */
  fits: boolean | undefined;
}

/** Judges any book against one set of tastes, with the fit rule itself rather than what a build made of it. */
export class FitCheck {
  private readonly cores: { core: FitBook[]; mark: number }[];
  private readonly known = new Map<string, JudgedTitle>();

  constructor(
    tastes: readonly SavedTaste[],
    private readonly fit: FitBooks,
    private readonly lookups: Pick<ReturnType<ReplayWays['measures']>, 'feel' | 'vectors' | 'commonness'>,
  ) {
    this.cores = tastes.map((taste) => {
      const core = taste.core.flatMap(({ key }) => fit.books.get(key) ?? []);
      return { core, mark: passMark(core, fit.scale) };
    });
  }

  /** By work key. */
  async judge(titles: readonly DiscoverTitle[]): Promise<ReadonlyMap<string, JudgedTitle>> {
    const unread = new Map(titles.map((title) => [workKey(title), title]));
    for (const key of this.known.keys()) unread.delete(key);
    if (unread.size) await this.read([...unread.values()]);
    return this.known;
  }

  private async read(titles: DiscoverTitle[]): Promise<void> {
    const { feel, vectors, commonness } = this.lookups;
    const [records, profiles] = await Promise.all([feel.records(titles), feel.profiles(titles)]);
    const books = titles.flatMap((title) => {
      const record = records.get(workKey(title));
      return record ? [{ ...vectorBook({ work: title, title }, record), profile: profiles.get(workKey(title)) }] : [];
    });
    const points = (await commonness.forFit(books, (asked) => vectors.load(asked)))?.points;
    const seriesNames = new Map(books.map(({ work, seriesName }) => [workKey(work), seriesName]));
    for (const title of titles) {
      const key = workKey(title);
      const point = points?.get(key);
      const comparable = point && point.known !== 'blurb' && point.readers;
      const book = comparable && {
        key,
        seriesName: seriesNames.get(key) ?? null,
        authors: title.authors,
        point,
        shelves: shelvesOf(records.get(key)!, title.genres.flat()),
      };
      this.known.set(key, { record: records.get(key) ?? null, fits: book ? this.fitsOne(book) : undefined });
    }
  }

  private fitsOne(book: FitBook): boolean {
    return this.cores.some(({ core, mark }) => (fitTo(core, book, this.fit.scale) ?? -Infinity) >= mark);
  }
}
