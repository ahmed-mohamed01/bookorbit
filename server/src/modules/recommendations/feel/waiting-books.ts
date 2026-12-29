import type { DiscoverCache } from '../discover-cache';
import type { QueuedFeelBook } from './feel.service';

export const MAX_WAITING_BOOKS = 1_000;
const KEY = 'next';

/** Books waiting for a page from one source, in the order to ask for them, kept in one saved row so a restart loses none. */
export class WaitingBooks {
  private lastChange: Promise<void> = Promise.resolve();

  constructor(
    private readonly cache: Pick<DiscoverCache, 'get' | 'set'>,
    private readonly domain: string,
    /** What the source knows the book by; a book without one is not kept. */
    private readonly idOf: (book: QueuedFeelBook) => string | undefined,
  ) {}

  async list(): Promise<QueuedFeelBook[]> {
    return (await this.cache.get<QueuedFeelBook[]>('feel', this.domain, KEY)) ?? [];
  }

  /** Puts these books first, in their own order. */
  add(books: QueuedFeelBook[]): Promise<void> {
    return this.change((waiting) => {
      const byId = new Map<string, QueuedFeelBook>();
      for (const book of [...books, ...waiting]) {
        const id = this.idOf(book);
        if (id && !byId.has(id)) byId.set(id, book);
      }
      return [...byId.values()].slice(0, MAX_WAITING_BOOKS);
    });
  }

  async remove(ids: ReadonlySet<string>): Promise<void> {
    if (ids.size) await this.change((waiting) => waiting.filter((book) => !ids.has(this.idOf(book) ?? '')));
  }

  /** One change at a time: each reads the whole row and writes it back. */
  private change(update: (waiting: QueuedFeelBook[]) => QueuedFeelBook[]): Promise<void> {
    const change = this.lastChange.then(async () => this.cache.set('feel', this.domain, KEY, update(await this.list())));
    this.lastChange = change.catch(() => undefined);
    return change;
  }
}
