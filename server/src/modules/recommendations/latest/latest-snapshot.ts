import type { DiscoverItem } from '@bookorbit/types';

import type { SavedListSnapshot } from '../schema/discover.schema';

export function snapshotForReader(snapshot: SavedListSnapshot, visible: Set<DiscoverItem>, restricted: boolean): SavedListSnapshot {
  const sanitize = (item: DiscoverItem): DiscoverItem => {
    if (!restricted) return item;
    const { reason, signals, ...book } = item;
    delete book.matchSeed;
    return {
      ...book,
      reason: reason?.kind === 'seeds' ? null : reason,
      ...(signals ? { signals: signals.filter((signal) => !('seedTitle' in signal)) } : {}),
    };
  };
  const best = snapshot.best.filter((item) => visible.has(item)).map(sanitize);
  const rest = snapshot.rest.filter((item) => visible.has(item)).map(sanitize);
  const items = [...best, ...rest];
  const keys = new Set(items.map(({ workKey }) => workKey));
  const matchedKeys = snapshot.matchedKeys.filter((key) => keys.has(key));
  const { reason, ...stored } = snapshot.card;
  const supplied = new Set(stored.covers.map(({ workKey }) => workKey));
  const covers = [
    ...stored.covers.filter(({ workKey }) => keys.has(workKey)),
    ...items.filter(({ workKey }) => !supplied.has(workKey)).map(({ workKey, title, coverUrl }) => ({ workKey, title, coverUrl })),
  ].slice(0, 4);
  return {
    card: {
      ...stored,
      ...(restricted && stored.kind === 'made' ? { title: stored.sourceName } : {}),
      ...(!restricted && stored.kind !== 'web_consensus' && reason ? { reason } : {}),
      covers,
      total: items.length,
      matched: matchedKeys.length,
      inLibrary: items.filter(({ ebook, audiobook }) => ebook.ownedBookId !== null || audiobook.ownedBookId !== null).length,
      saved: true,
    },
    best,
    rest,
    matchedKeys,
  };
}
