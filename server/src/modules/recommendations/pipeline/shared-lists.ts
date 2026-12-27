import type { ListBook } from '../lists/list-book';
import type { SeedList } from './pick-scoring';
import type { RelatedBook } from './related-votes';
import { authorToken, sameWork, workKey, type WorkRef } from './work-identity';

/** A list vote against an Audible vote at the top of its list: real lists, but far fewer readers behind each. */
export const LIST_VOTE_WEIGHT = 0.6;
export const THREAD_VOTE_WEIGHT = 0.6;
const LIST_SATURATION = 1.5;
const MAX_FIT = 3;
const DISLIKED_FIT = 0.5;
/** A book on more than this share of every fetched list is famous, not a taste match. */
const POPULAR_SHARE = 0.4;
const MIN_LISTS_FOR_POPULAR = 5;

export interface SharedList {
  id: string;
  /** Books on the whole list, for its specificity; the page read holds at most the first hundred. */
  size: number;
  books: ListBook[];
}

export function specificity(size: number): number {
  return 1 / Math.log2(2 + Math.max(0, size));
}

export function indexWorksByAuthor<T extends WorkRef>(works: readonly T[]): Map<string, T[]> {
  const index = new Map<string, T[]>();
  for (const work of works) {
    for (const token of new Set(work.authors.map(authorToken).filter(Boolean))) {
      const matches = index.get(token);
      if (matches) matches.push(work);
      else index.set(token, [work]);
    }
  }
  return index;
}

export function worksByAuthor<T extends WorkRef>(work: WorkRef, index: ReadonlyMap<string, T[]>): Set<T> {
  return new Set(work.authors.flatMap((author) => index.get(authorToken(author)) ?? []));
}

function indexListTaste(liked: SeedList[], disliked: SeedList[]) {
  const works = [...liked, ...disliked].flatMap(({ seed, match }, slot) => [
    { ...seed, slot },
    { ...match, slot },
  ]);
  return { liked, disliked, works: indexWorksByAuthor(works) };
}

type ListTasteIndex = ReturnType<typeof indexListTaste>;

function scanList(list: SharedList, index: ListTasteIndex, holders?: ReadonlySet<number>) {
  const slots = new Set<number>();
  const books = new Map<string, { book: ListBook; owned: boolean }>();
  for (const book of list.books) {
    let owned = false;
    for (const work of worksByAuthor(book, index.works)) {
      if (!sameWork(book, work)) continue;
      owned = true;
      slots.add(work.slot);
    }
    const key = workKey(book);
    // Repeated entries can identify a seed via a different author credit; only the first entry can receive votes.
    if (!books.has(key)) books.set(key, { book, owned });
  }
  const liked = index.liked.filter(({ seed }, slot) => slots.has(slot) || holders?.has(seed.rank));
  const disliked = index.disliked.filter((_, slot) => slots.has(index.liked.length + slot));
  const fit = Math.min(MAX_FIT, Math.max(-MAX_FIT, liked.length - DISLIKED_FIT * disliked.length));
  return { books, liked, disliked, affinity: specificity(list.size) * fit };
}

export function sharedListBooks(
  liked: SeedList[],
  disliked: SeedList[],
  listsBySeed: ReadonlyMap<number, SharedList[]>,
  stored: SharedList[] = [],
  affinities?: Map<string, number>,
): RelatedBook[] {
  const lists = new Map<string, SharedList>();
  const holders = new Map<string, Set<number>>();
  for (const [rank, seedLists] of listsBySeed) {
    for (const list of seedLists) {
      lists.set(list.id, list);
      const ranks = holders.get(list.id) ?? new Set<number>();
      ranks.add(rank);
      holders.set(list.id, ranks);
    }
  }
  for (const list of stored) if (!lists.has(list.id)) lists.set(list.id, list);

  const index = indexListTaste(liked, disliked);
  // Fame is measured apart: a few reader lists must not be diluted by every stored list.
  const listCount = { reader: new Map<string, number>(), stored: new Map<string, number>() };
  const totals = new Map<string, { seed: SeedList['seed']; book: ListBook; sum: number; count: number; readerCount: number }>();
  for (const list of lists.values()) {
    const ranks = holders.get(list.id);
    const { books, liked, disliked, affinity } = scanList(list, index, ranks);
    if (!ranks) affinities?.set(list.id, affinity);
    const onList = affinity > 0 ? liked.filter(({ seed }) => seed.weight > 0) : disliked;
    for (const [key, { book, owned }] of books) {
      const counts = ranks ? listCount.reader : listCount.stored;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (owned || affinity === 0) continue;
      for (const { seed } of onList) {
        const voteKey = `${Math.sign(affinity)}:${seed.rank}:${key}`;
        const total = totals.get(voteKey) ?? { seed, book, sum: 0, count: 0, readerCount: 0 };
        total.sum += affinity;
        total.count += 1;
        if (ranks) total.readerCount += 1;
        totals.set(voteKey, total);
      }
    }
  }

  return [...totals.values()].map(({ seed, book, sum, count, readerCount }) => {
    const [counts, size] = readerCount ? [listCount.reader, holders.size] : [listCount.stored, lists.size - holders.size];
    const share = (counts.get(workKey(book)) ?? 0) / size;
    const damping = size >= MIN_LISTS_FOR_POPULAR && share > POPULAR_SHARE ? POPULAR_SHARE / share : 1;
    return {
      seed,
      work: { title: book.title, authors: book.authors },
      kind: 'lists' as const,
      weight: Math.sign(sum) * LIST_VOTE_WEIGHT * Math.abs(seed.weight) * (1 - Math.exp(-Math.abs(sum) / LIST_SATURATION)) * damping,
      count: readerCount || count,
      ...(readerCount ? {} : { storedList: true as const }),
    };
  });
}
