import type { QueuedFeelBook } from '../feel/feel.service';

export interface ReadyBook {
  book: QueuedFeelBook;
  key: string;
  /** The likely address to try next. Without one the book needs a search. */
  guess?: string;
}

export interface Openings {
  now: number;
  /** When the next page may be asked for. */
  pageAt: number;
  /** When the next search may be sent. */
  searchAt: number;
  /** Searches rest after an outage. */
  searchesClosedUntil: number;
  /** When a book that is not ready yet will be. */
  due: number;
}

export type Step<T extends ReadyBook = ReadyBook> =
  | { kind: 'guess'; ready: T; url: string }
  | { kind: 'search'; ready: T }
  | { kind: 'wait'; until: number }
  /** Only searches are left to do, and those are closed. */
  | { kind: 'closed'; until: number };

/** The first book in line whose next request may go out now. Pages and searches wait apart, so neither holds up the other. */
export function nextStep<T extends ReadyBook>(books: T[], { now, pageAt, searchAt, searchesClosedUntil, due }: Openings): Step<T> {
  const nextSearchAt = Math.max(searchAt, searchesClosedUntil);
  const ready = books.find(({ guess }) => (guess ? pageAt : nextSearchAt) <= now);
  if (ready) return ready.guess ? { kind: 'guess', ready, url: ready.guess } : { kind: 'search', ready };
  const guessing = books.some(({ guess }) => guess);
  if (!guessing && searchesClosedUntil > now) return { kind: 'closed', until: Math.min(searchesClosedUntil, due) };
  const searching = books.some(({ guess }) => !guess);
  return { kind: 'wait', until: Math.min(guessing ? pageAt : Infinity, searching ? nextSearchAt : Infinity, due) };
}
