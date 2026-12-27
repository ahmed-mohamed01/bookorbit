import type { BrowseHeaderDraft } from '../browse/browse-header';
import { REDDIT_ROW_MIN_BOOKS, redditLikeKey } from './reddit-rows.service';

const REDDIT_NOTE = 'with picks from Reddit';

/**
 * A "More like" Reddit list for a book the reader already has a made row for joins that row instead of showing as a
 * second row for the same book: its books go after the made row's own, once each.
 */
export function mergeRedditLike(
  lists: BrowseHeaderDraft[],
  personal: BrowseHeaderDraft[],
): { lists: BrowseHeaderDraft[]; personal: BrowseHeaderDraft[] } {
  const merged = new Map<string, BrowseHeaderDraft>();
  const kept = lists.filter((list) => {
    const key = redditLikeKey(list.id);
    const row = key ? personal.find(({ id }) => id === `more_like:${key}` || id === `because:${key}`) : undefined;
    if (!row) return true;
    const base = merged.get(row.id) ?? row;
    const have = new Set(base.items.map(({ workKey }) => workKey));
    merged.set(row.id, {
      ...base,
      subtitle: base.subtitle?.includes(REDDIT_NOTE) ? base.subtitle : base.subtitle ? `${base.subtitle} · ${REDDIT_NOTE}` : REDDIT_NOTE,
      items: [...base.items, ...list.items.filter(({ workKey }) => !have.has(workKey))],
    });
    return false;
  });
  return { lists: kept, personal: personal.map((row) => merged.get(row.id) ?? row) };
}

function isRedditRow(id: string): boolean {
  return id.startsWith('reddit:');
}

export function tooShort(id: string, count: number): boolean {
  return isRedditRow(id) && count < REDDIT_ROW_MIN_BOOKS;
}
