import type { ScoreParts } from '../pipeline/score';
import type { Pick, SeedList, Vote } from '../pipeline/pick-scoring';
import type { Seed } from '../pipeline/seed-selection';
import { workKey } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { storeTitle } from '../candidates/testing';
import type { BookPoint, LikenessScale } from '../tastes/book-match';
import type { FitBook } from '../tastes/taste-fit';
import type { NearWork, SavedTaste } from '../tastes/taste-identity';
import { unit } from '../tastes/vector-math';

/** With no feel or about, a likeness is twice the cosine between two books. */
export const SCALE: LikenessScale = { readers: { mean: 0, deviation: 0.5 }, feel: { mean: 0, deviation: 1 }, about: { mean: 0, deviation: 1 } };

/** Where a book lies on a circle. A taste of 0, 40 and -40 takes what is near 0. */
export function pointAt(degrees: number, change: Partial<BookPoint> = {}): BookPoint {
  const angle = (degrees * Math.PI) / 180;
  return { readers: unit(Float32Array.from([Math.cos(angle), Math.sin(angle)])), about: null, axes: {}, themes: [], known: 'well', ...change };
}

export function ownWork(title: string, change: Partial<NearWork> = {}): NearWork {
  const authors = [`Author of ${title}`];
  return { key: workKey({ title, authors }), title, authors, seriesName: null, audibleId: null, nearness: 1, ...change };
}

export function savedTaste(id: string, core: string[], change: Partial<SavedTaste> = {}): SavedTaste {
  const works = core.map((title) => ownWork(title));
  return { id, name: `kind ${id}`, shares: '', hidden: false, strength: 1, core: works, also: [], namedFor: works.map(({ key }) => key), ...change };
}

export function fitBook(title: string, degrees: number, change: Partial<FitBook> = {}): FitBook {
  const { key, authors, seriesName } = ownWork(title);
  return { key, authors, seriesName, point: pointAt(degrees), shelves: null, ...change };
}

let nextAsin = 0;
export function offered(title: string, change: Partial<DiscoverTitle> = {}): DiscoverTitle {
  return storeTitle(title, { asin: `B1${String(++nextAsin).padStart(8, '0')}`, authors: [`Author of ${title}`], ratingCount: 2000, ...change });
}

export function seedOf(title: string, rank: number, change: Partial<Seed> = {}): Seed {
  const { authors } = ownWork(title);
  return { title, authors, seriesName: null, audibleId: null, rank, unit: rank, weight: 1, lukewarm: false, ...change };
}

export function seedList(seed: Seed, similar: DiscoverTitle[] = []): SeedList {
  return { seed, match: offered(seed.title), similar };
}

export function vote(seed: Seed, change: Partial<Vote> = {}): Vote {
  return { seed, position: 0, source: 'audible', ...change };
}

export function scoredPick(title: string, change: Partial<Omit<Pick, 'parts'>> & { parts?: Partial<ScoreParts> } = {}): Pick {
  const { parts, ...rest } = change;
  return {
    title: offered(title),
    votes: [],
    against: [],
    score: 50,
    lane: null,
    awards: [],
    ...rest,
    parts: { similar: 0, genre: 0.5, rating: 0.5, curated: 0, critics: 0.5, feel: 0.5, ...parts },
  };
}
