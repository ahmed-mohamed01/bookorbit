import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { DiscoverCache } from '../discover-cache';
import { GOODREADS_CACHE_VERSION } from '../discover.constants';
import type { ReaderList } from '../lists/goodreads-pages.parser';
import type { ListBook } from '../lists/list-book';
import { GOODREADS_ORIGIN } from '../lists/list.config';
import type { SharedList } from '../pipeline/shared-lists';
import { DiscoverSourceError } from './discover-source';
import type { GoodreadsSimilarClient } from './goodreads-similar.client';

const HOST = new URL(GOODREADS_ORIGIN).hostname;
/** "Best books ever" says nothing about taste. */
export const MAX_READER_LIST_BOOKS = 500;
/** Lists read per seed, the most voted first: one page for the book's lists and one per list. */
export const READER_LISTS_PER_SEED = 8;

/** The reader-made lists to read for a book: small enough to say something, the most voted first. */
export function chooseReaderLists(lists: ReaderList[]): ReaderList[] {
  return lists
    .filter(({ books }) => books > 1 && books <= MAX_READER_LIST_BOOKS)
    .sort((a, b) => b.voters - a.voters || a.id.localeCompare(b.id))
    .slice(0, READER_LISTS_PER_SEED);
}

/**
 * Reader-made Goodreads lists that hold the reader's seeds. A build reads only what is saved; one background fill at a
 * time fetches what is missing, through the shared Goodreads budget, so a build never waits on Goodreads.
 */
export class GoodreadsReaderListsService {
  private readonly logger = new Logger(GoodreadsReaderListsService.name);
  private warming?: Promise<void>;

  constructor(
    private readonly cache: DiscoverCache,
    private readonly client?: Pick<GoodreadsSimilarClient, 'bookLists' | 'readerList'>,
    private readonly enabled: () => Promise<boolean> = () => Promise.resolve(true),
    private readonly waitForFill = false,
  ) {}

  /** Saved lists by Goodreads book ID. Books with none saved yet are absent and queued for the background fill. */
  async forSeeds(bookIds: string[]): Promise<Map<string, SharedList[]>> {
    try {
      if (!bookIds.length || !(await this.enabled())) return new Map();
      const read = async () => {
        const chosen = await this.cache.getMany<ReaderList[]>('goodreads-lists', HOST, bookIds.map(key));
        const listIds = [...new Set([...chosen.values()].flat().map(({ id }) => id))];
        const books = await this.cache.getMany<ListBook[]>('goodreads-list', HOST, listIds.map(key));
        const found = new Map<string, SharedList[]>();
        for (const id of bookIds) {
          const lists = chosen.get(key(id));
          if (!lists) continue;
          found.set(
            id,
            lists.flatMap((list) => {
              const saved = books.get(key(list.id));
              return saved ? [{ id: list.id, size: list.books, books: saved }] : [];
            }),
          );
        }
        return { found, chosen, books };
      };
      const { found, chosen, books } = await read();
      const missing = bookIds.filter((id) => {
        const lists = chosen.get(key(id));
        return !lists || lists.some(({ id: listId }) => !books.has(key(listId)));
      });
      if (!this.client || !missing.length) return found;
      this.warming ??= this.fill(missing, this.client).finally(() => {
        this.warming = undefined;
      });
      if (!this.waitForFill) return found;
      await this.warming;
      return (await read()).found;
    } catch {
      return new Map();
    }
  }

  private async fill(bookIds: string[], client: Pick<GoodreadsSimilarClient, 'bookLists' | 'readerList'>): Promise<void> {
    for (const id of bookIds) {
      const startedAt = Date.now();
      let fetched = 0;
      try {
        if (!(await this.enabled())) return;
        let lists = await this.cache.get<ReaderList[]>('goodreads-lists', HOST, key(id));
        if (!lists) {
          fetched += 1;
          lists = chooseReaderLists(await client.bookLists(id));
          await this.cache.set('goodreads-lists', HOST, key(id), lists);
        }
        for (const list of lists) {
          if (await this.cache.get<ListBook[]>('goodreads-list', HOST, key(list.id))) continue;
          fetched += 1;
          await this.cache.set('goodreads-list', HOST, key(list.id), await client.readerList(list));
        }
        if (fetched) {
          this.logger.debug(
            `[discover.goodreads_reader_lists] [end] bookId="${sanitizeLogValue(id)}" durationMs=${Date.now() - startedAt} pages=${fetched} lists=${lists.length} - read reader lists for one book`,
          );
        }
      } catch (error) {
        const errorClass = error instanceof Error ? error.name : 'UnknownError';
        const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        this.logger.warn(
          `[discover.goodreads_reader_lists] [fail] bookId="${sanitizeLogValue(id)}" durationMs=${Date.now() - startedAt} pages=${fetched} errorClass=${errorClass} error="${detail}" - could not read reader lists`,
        );
        if (!(error instanceof DiscoverSourceError) || error.scope === 'source') return;
      }
    }
  }
}

function key(id: string): string {
  return `${id}@${GOODREADS_CACHE_VERSION}`;
}
