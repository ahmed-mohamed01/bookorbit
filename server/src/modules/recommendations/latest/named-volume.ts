import type { DiscoverItem, DiscoverLatestCard, DiscoverSection, DiscoverWebArticle } from '@bookorbit/types';

import type { BrowseHeaderDraft } from '../browse/browse-header';
import type { ListDetail } from '../lists/list-store.repository';
import type { DismissedWork } from '../pipeline/dismissed-work';
import type { SavedListSnapshot } from '../schema/discover.schema';
import type { WebArticle } from '../web/web-article';
import type { CountedBook } from './latest-cards';

/** A first book's work key to the later volume the article names in that place. */
export type NamedVolumes = Record<string, ListDetail>;
export type VolumeSnapshot = SavedListSnapshot & { volumes?: NamedVolumes };
/** A first book's work key to what one reader sees instead: null when they may not see that volume. */
export type VolumeSwaps = ReadonlyMap<string, DiscoverItem | null>;

type Annotate = (rows: BrowseHeaderDraft[]) => Promise<DiscoverSection[]>;
type Dismissal = (work: DismissedWork) => boolean;

export function namedVolumes(article: WebArticle | null | undefined): NamedVolumes {
  const volumes: NamedVolumes = {};
  for (const entry of article?.entries ?? []) if ('key' in entry && entry.volume) volumes[entry.key] ??= entry.volume;
  return volumes;
}

/** When the article first had the books that were matched late, by work key. */
export function lateSince(article: WebArticle | null | undefined): Record<string, string> | undefined {
  const since = (article?.entries ?? []).flatMap((entry) => ('key' in entry && entry.seenAt ? [[entry.key, entry.seenAt] as const] : []));
  return since.length ? Object.fromEntries(since) : undefined;
}

function row(id: string, items: BrowseHeaderDraft['items']): BrowseHeaderDraft {
  return { id, source: 'web', kind: 'list', title: '', year: null, items };
}

/** The volumes that take a first book's place for this reader, who has read the books in `read`. */
export async function volumeSwaps(
  lists: { id: string; volumes: NamedVolumes; read: ReadonlySet<string>; keys: ReadonlySet<string> }[],
  annotate: Annotate,
  dismissal: Dismissal,
): Promise<Map<string, VolumeSwaps>> {
  const wanted = lists.flatMap(({ id, volumes, read, keys }) => {
    const places = [...read].flatMap((key) => (volumes[key] && !keys.has(volumes[key].workKey) ? [[key, volumes[key]] as const] : []));
    return places.length ? [{ id, places }] : [];
  });
  if (!wanted.length) return new Map();
  const sections = await annotate(
    wanted.map(({ id, places }) =>
      row(
        id,
        places.map(([, volume]) => volume),
      ),
    ),
  );
  const visible = new Map(sections.map(({ id, items }) => [id, new Map(items.map((item) => [item.workKey, item]))]));
  return new Map(
    wanted.map(({ id, places }) => [
      id,
      new Map(places.map(([key, volume]) => [key, dismissal(volume) ? null : (visible.get(id)?.get(volume.workKey) ?? null)])),
    ]),
  );
}

/** As `volumeSwaps` for saved lists, whose stored books carry the read state of the day they were saved. */
export async function savedSwaps(
  lists: { id: string; books: DiscoverItem[]; volumes: NamedVolumes | undefined }[],
  annotate: Annotate,
  dismissal: Dismissal,
): Promise<Map<string, VolumeSwaps>> {
  const named = lists.flatMap(({ id, books, volumes }) => {
    const items = books.flatMap((book) => {
      if (!volumes?.[book.workKey]) return [];
      const item = { ...book, reason: { kind: 'list' as const, listTitle: '', otherListCount: 0 } };
      delete item.read;
      return [item];
    });
    return items.length ? [{ id, items, volumes: volumes!, keys: new Set(books.map(({ workKey }) => workKey)) }] : [];
  });
  if (!named.length) return new Map();
  const sections = await annotate(named.map(({ id, items }) => row(id, items)));
  const read = new Map(sections.map(({ id, items }) => [id, new Set(items.filter((item) => item.read).map(({ workKey }) => workKey))]));
  return volumeSwaps(
    named.map(({ id, volumes, keys }) => ({ id, volumes, keys, read: read.get(id) ?? new Set<string>() })),
    annotate,
    dismissal,
  );
}

export function swapBooks(books: DiscoverItem[], swaps: VolumeSwaps | undefined): DiscoverItem[] {
  if (!swaps) return books;
  return books.flatMap((book) => {
    const to = swaps.get(book.workKey);
    if (to === undefined) return [book];
    return to ? [{ ...to, reason: book.reason, ...(book.tasteMatched ? { tasteMatched: true as const } : {}) }] : [];
  });
}

/** The match stays the first book's: only what is shown changes. */
export function swapMatches<T extends CountedBook>(books: T[], swaps: VolumeSwaps | undefined): T[] {
  if (!swaps) return books;
  return books.flatMap((book) => {
    const to = swaps.get(book.item.workKey);
    if (to === undefined) return [book];
    // It stands on the same list, so for the same reason.
    return to ? [{ ...book, item: { ...to, reason: (book.item as DiscoverItem).reason } }] : [];
  });
}

export function swapCovers<T extends Pick<DiscoverLatestCard, 'covers'>>(card: T, swaps: VolumeSwaps | undefined): T {
  if (!swaps) return card;
  const covers = card.covers.flatMap((cover) => {
    const to = swaps.get(cover.workKey);
    if (to === undefined) return [cover];
    return to ? [{ workKey: to.workKey, title: to.title, coverUrl: to.coverUrl }] : [];
  });
  return { ...card, covers };
}

export function swapArticle(article: DiscoverWebArticle, swaps: VolumeSwaps | undefined): DiscoverWebArticle {
  if (!swaps) return article;
  const entries = article.entries.flatMap((entry): DiscoverWebArticle['entries'] => {
    const to = 'workKey' in entry ? swaps.get(entry.workKey) : undefined;
    if (to === undefined) return [entry];
    return to ? [{ position: entry.position, workKey: to.workKey }] : [];
  });
  const hidden = article.entries.length - entries.length;
  return { entries, shown: article.shown - hidden, named: article.named === null ? null : Math.max(0, article.named - hidden) };
}
