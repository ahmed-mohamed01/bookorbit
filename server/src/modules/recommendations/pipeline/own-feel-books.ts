import { stripHtml } from '../../metadata-fetch/providers/provider-utils';
import type { QueuedFeelBook } from '../feel/feel.service';
import { normalizeDiscoverAsin, type DiscoverTitle } from '../providers/audible-similar.client';
import type { AnchorWork } from './anchors';
import type { ReadingRow } from './seed-selection';
import type { PoolMember } from './taste-pool';
import { workKey, type WorkRef } from './work-identity';

export const MAX_OWN_DESCRIPTION = 6_000;

export type OwnWork = WorkRef & { audibleId: string | null };

/** The library blurb without markup, trimmed, cut to 6,000 characters; null when nothing is left. */
export function libraryBlurb(description: string | null | undefined): string | null {
  if (!description) return null;
  return stripHtml(description).trim().slice(0, MAX_OWN_DESCRIPTION) || null;
}

/** Anchors then pool members the reader liked, then the rest of each, every group in its given order. */
export function likedFirst(anchors: AnchorWork[], pool: PoolMember[]): OwnWork[] {
  return [
    ...anchors.filter(({ weight }) => weight > 0),
    ...pool.filter(({ verdict }) => verdict > 0),
    ...anchors.filter(({ weight }) => !(weight > 0)),
    ...pool.filter(({ verdict }) => !(verdict > 0)),
  ];
}

interface LibraryBook {
  blurb: string | null;
  genres: string[];
  goodreadsId?: string;
}

/** What the library says of the wanted works only: a reader's history can hold thousands of blurbs that no work here needs. */
function libraryBooks(wanted: Set<string>, rows: ReadingRow[]): Map<string, LibraryBook> {
  const found = new Map<string, LibraryBook>();
  for (const row of rows) {
    const key = workKey(row);
    if (!wanted.has(key)) continue;
    const known = found.get(key);
    const goodreadsId = known?.goodreadsId ?? row.goodreadsId ?? undefined;
    if (known) known.goodreadsId = goodreadsId;
    if (known?.blurb) continue;
    const blurb = libraryBlurb(row.description);
    if (blurb || !known) found.set(key, { blurb, genres: row.genres ?? [], goodreadsId });
  }
  return found;
}

/**
 * The reader's own books for the feel queue, in the order given. The seed match wins for blurb, genres and
 * Audible ID; the library row fills what the match lacks.
 */
export function ownFeelBooks(works: OwnWork[], rows: ReadingRow[], matches: Map<string, DiscoverTitle>): QueuedFeelBook[] {
  const keyed = works.map((work) => ({ work, key: workKey(work) }));
  const library = libraryBooks(new Set(keyed.map(({ key }) => key)), rows);
  return keyed.map(({ work, key }) => {
    const match = matches.get(key);
    const row = library.get(key);
    const matchGenres = match?.genres.flat() ?? [];
    return {
      title: work.title,
      authors: work.authors,
      description: match?.description ?? row?.blurb ?? null,
      genres: matchGenres.length ? matchGenres : (row?.genres ?? []),
      audibleId: normalizeDiscoverAsin(match?.asin) ?? normalizeDiscoverAsin(work.audibleId),
      own: true,
      ...(row?.goodreadsId ? { goodreadsId: row.goodreadsId } : {}),
    };
  });
}
