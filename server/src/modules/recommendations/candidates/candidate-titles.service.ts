import { Injectable } from '@nestjs/common';

import { chunk } from '../../../common/utils/batch.utils';
import { AwardStoreRepository } from '../awards/award-store.repository';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { FeelService } from '../feel/feel.service';
import { ListStoreRepository, type StoredList } from '../lists/list-store.repository';
import type { BookRecord } from '../pipeline/book-record';
import type { FeelProfile } from '../pipeline/feel';
import { primarySeries } from '../pipeline/pick-filter';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { VectorBook } from '../tastes/book-vectors.service';
import { mergeByTitle, orderCandidates, type Candidate } from './candidate-order';

/** Where the titles of award and list books are saved in the feel cache, by the key of the work as its source names it. */
export const CANDIDATE_TITLES = 'candidates';
export const CANDIDATE_PAGE = 200;
const READ_SIZE = 500;
/** The large parts of a title, left out where only its name is needed. */
const HEAVY_PARTS = [
  ['title', 'description'],
  ['title', 'genres'],
  ['title', 'coverUrl'],
];

export interface SavedCandidate {
  /** Null when Audible has no edition to offer. */
  title: DiscoverTitle | null;
  /** The Audible store that was asked. */
  region: string;
  checkedAt: number;
}

export interface TitledCandidate {
  /** As the record and vectors are saved. */
  work: WorkRef;
  title: DiscoverTitle;
  /** As the sources that speak for it name it: by its own title or its series. None when only a later volume is named. */
  named: WorkRef[];
  /** Awards won, awards it was only up for, and list sources that name it. */
  wins: number;
  nominations: number;
  sources: number;
}

export interface CandidateBook extends TitledCandidate {
  seriesName: string | null;
  record: BookRecord;
  profile: FeelProfile | null;
}

/** Award and list books with the store title each was matched to, the same for every reader. */
@Injectable()
export class CandidateTitles {
  constructor(
    private readonly awards: AwardStoreRepository,
    private readonly lists: ListStoreRepository,
    private readonly cache: DiscoverStoreRepository,
    private readonly feel: FeelService,
  ) {}

  /** `known` holds the saved lists when they were read already. */
  async catalog(now: Date, known?: StoredList[]): Promise<Candidate[]> {
    const [latest, history, lists] = await Promise.all([
      this.awards.latestCatalog(),
      this.awards.historyCatalog(undefined, true),
      known ?? this.lists.browse(now),
    ]);
    return orderCandidates([...latest, ...history], lists);
  }

  /** What is saved for these, by candidate key, without descriptions, genres and covers. */
  async saved(candidates: readonly Candidate[]): Promise<Map<string, SavedCandidate>> {
    const found = new Map<string, SavedCandidate>();
    for (const page of chunk(candidates, READ_SIZE)) {
      const keys = page.map(({ key }) => key);
      for (const [key, row] of await this.cache.getManyEmptied<SavedCandidate>('feel', CANDIDATE_TITLES, keys, HEAVY_PARTS)) found.set(key, row);
    }
    return found;
  }

  async save(key: string, row: SavedCandidate): Promise<void> {
    await this.cache.set('feel', CANDIDATE_TITLES, key, row);
  }

  /** Those with a title, best backed first, each book once. */
  async *pages(candidates: readonly Candidate[], saved: ReadonlyMap<string, SavedCandidate>): AsyncGenerator<TitledCandidate[]> {
    const titled = mergeByTitle(candidates, ({ key }) => saved.get(key)?.title ?? null);
    for (const page of chunk(titled, CANDIDATE_PAGE)) {
      const rows = await this.cache.getMany<SavedCandidate>(
        'feel',
        CANDIDATE_TITLES,
        page.map(({ key }) => key),
      );
      yield page.flatMap(({ key, named, wins, nominations, lists }) => {
        const title = rows.get(key)?.title;
        if (!title) return [];
        const work = { title: title.title, authors: title.authors };
        return [{ work, title, named, wins: wins.size, nominations: nominations.size, sources: lists.size }];
      });
    }
  }

  /** Hands over the candidates with a record, best backed first, a page at a time. */
  async scan(visit: (page: CandidateBook[]) => void | Promise<void>, now = new Date(), lists?: StoredList[]): Promise<void> {
    const candidates = await this.catalog(now, lists);
    for await (const page of this.pages(candidates, await this.saved(candidates))) {
      const works = page.map(({ work }) => work);
      const [records, profiles] = await Promise.all([this.feel.recordsStrict(works), this.feel.profilesStrict(works)]);
      const books = page.flatMap((candidate): CandidateBook[] => {
        const key = workKey(candidate.work);
        const record = records.get(key);
        return record ? [{ ...candidate, ...vectorBook(candidate, record), profile: profiles.get(key) ?? null }] : [];
      });
      if (books.length) await visit(books);
    }
  }
}

export function vectorBook({ work, title }: Pick<TitledCandidate, 'work' | 'title'>, record: BookRecord): VectorBook {
  return { work, seriesName: primarySeries(title)?.name ?? null, record };
}
