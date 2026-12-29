import { randomUUID } from 'node:crypto';

import { MAX_TASTES } from './taste-constants';

/** A book of a saved taste. */
export interface TasteWork {
  key: string;
  title: string;
  authors: string[];
  seriesName: string | null;
  audibleId: string | null;
}

export interface NearWork extends TasteWork {
  nearness: number;
}

export interface SavedTaste {
  id: string;
  name: string;
  /** One sentence on what its books have in common; empty until the AI has named it. */
  shares: string;
  strength: number;
  /** Nearest to the rest first. */
  core: NearWork[];
  also: NearWork[];
  hidden: boolean;
  /** The core's keys when the AI named it. Null while it still needs a name. */
  namedFor: string[] | null;
  /** Core books found to belong here, by key, with what was known of each: it is asked again only when that changes. */
  settled?: Record<string, string>;
}

/**
 * The strongest tastes, for wherever they are used: all are saved, so that hiding one lets the next one up. A hidden one
 * takes no other's place.
 */
export function withinLimit(tastes: readonly SavedTaste[]): SavedTaste[] {
  let shown = 0;
  return tastes.filter(({ hidden }) => hidden || ++shown <= MAX_TASTES);
}

/** `before` is the saved taste it carries on, if any. */
export type FreshTaste = Pick<SavedTaste, 'strength' | 'core' | 'also' | 'settled'> & { before: SavedTaste | null };

/** Gives each taste its id, name and hidden mark. One that has lost over half the books it was named for needs a new name. */
export function keepIdentity(fresh: readonly FreshTaste[]): SavedTaste[] {
  return fresh.map(({ before, ...taste }) => {
    if (!before) return { ...taste, id: randomUUID(), name: '', shares: '', hidden: false, namedFor: null };
    const { id, name, shares, hidden, namedFor } = before;
    const keys = new Set(taste.core.map(({ key }) => key));
    const left = namedFor?.filter((key) => keys.has(key)).length ?? 0;
    return { ...taste, id, name, shares, hidden, namedFor: namedFor && left * 2 >= namedFor.length ? namedFor : null };
  });
}
