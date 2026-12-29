import { MAX_LIBRARY_BOOKS, placeShare, type ReaderList } from '../candidates/library-lists.service';
import type { Candidate, SeedList, Vote } from '../pipeline/pick-scoring';
import { unitKey } from '../pipeline/anchors';
import { seedVoices } from '../pipeline/seed-voices';
import type { DiscoverTitle } from '../providers/audible-similar.client';

/**
 * The lists of the books the reader liked, as starting books after those the build has. Each counts as much as its verdict,
 * so a book barely begun says less than a loved one, and a liking does not fade with time. One the build has too keeps its
 * unit, so the two speak with one voice.
 */
export function likedSeedLists(lists: readonly ReaderList[], after: readonly SeedList[]): { list: ReaderList; seedList: SeedList }[] {
  const liked = lists.filter(({ unit }) => unit.verdict !== null && unit.verdict > 0);
  const ranksFrom = Math.max(-1, ...after.map(({ seed }) => seed.rank)) + 1;
  const unitsFrom = Math.max(-1, ...after.map(({ seed }) => seed.unit)) + 1;
  const units = new Map(after.map(({ seed }) => [unitKey(seed), seed.unit]));
  return liked.map((list, index) => {
    const { title, authors, seriesName, audibleId } = list.unit.volumes[0];
    const seed = {
      title,
      authors,
      seriesName,
      audibleId,
      rank: ranksFrom + index,
      unit: units.get(list.unit.key) ?? unitsFrom + index,
      weight: list.unit.verdict!,
      lukewarm: !list.unit.read,
    };
    return { list, seedList: { seed, match: list.from, similar: [] } };
  });
}

/** What the lists say of each book: a vote from every liked one. The best linked books come first, as many as one build takes. */
export function listedBooks(
  lists: readonly ReaderList[],
  liked: readonly { list: ReaderList; seedList: SeedList }[],
  after: readonly SeedList[],
): { key: string; votes: Vote[] }[] {
  const seeds = new Map(liked.map(({ list, seedList: { seed } }) => [list, seed]));
  const voices = seedVoices([...after, ...liked.map(({ seedList }) => seedList)]);
  const found = new Map<string, { votes: Vote[]; liked: number; lists: number }>();
  for (const list of lists) {
    const seed = seeds.get(list);
    const voice = seed && voices.get(seed.rank);
    for (const { key, place } of list.books) {
      const book = found.get(key) ?? { votes: [], liked: 0, lists: 0 };
      found.set(key, book);
      book.lists++;
      if (!seed) continue;
      book.liked += seed.weight * placeShare(place);
      book.votes.push({ seed, position: place, ...(voice && voice !== seed ? { voice } : {}) });
    }
  }
  return [...found]
    .sort(([a, x], [b, y]) => y.liked - x.liked || y.lists - x.lists || (a < b ? -1 : 1))
    .slice(0, MAX_LIBRARY_BOOKS)
    .map(([key, { votes }]) => ({ key, votes }));
}

/** Adds the votes to a candidate already there, or makes one of a title that may be offered. */
export function takeListed(
  { votes }: { votes: Vote[] },
  title: DiscoverTitle,
  existing: Candidate | undefined,
  offerable: (title: DiscoverTitle) => boolean,
): Candidate | null {
  if (existing) existing.votes.push(...votes);
  return existing || !offerable(title) ? null : { title, votes: [...votes], against: [] };
}
