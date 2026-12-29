import { Injectable, Logger } from '@nestjs/common';

import { chunk, mapWithConcurrency } from '../../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { AiError } from '../../ai/ai-client.types';
import { DAY_MS } from '../discover.constants';
import { isAiOutage } from '../feel/feel-ai.service';
import type { BookRecord } from '../pipeline/book-record';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { MATCH_BATCH_SIZE, MATCH_PARALLEL, MatchModelClient } from './match-model.client';
import { matchNames, matchTexts, recordHash, textsHash, type MatchTexts } from './match-text';
import { TasteSettingsService, type MatchModel } from './taste-settings.service';
import { packVectors, unpackVectors } from './vector-math';

/** Where vectors are saved in the feel cache, by work key. */
export const BOOK_VECTORS = 'vectors';
const VECTORS_VERSION = 1;
/** A book the model would not take is asked about again after this long. */
const REFUSED_RETRY_MS = 30 * DAY_MS;
/** With this many refused and none taken, it is the model that is wrong and not the books. */
const REFUSED_AT_ONCE = 5;
const READ_SIZE = 500;

export interface VectorBook {
  work: WorkRef;
  /** When it is known: its own texts may call it by its series as well as its title. */
  seriesName: string | null;
  record: BookRecord;
}

/** Vectors of length 1, in the order of the record's phrases. */
export interface BookVectors {
  appeal: Float32Array[];
  putOffs: Float32Array[];
  about: Float32Array;
}

export interface SavedVectors {
  version: number;
  model: string;
  /** Of the record alone. */
  hash: string;
  /** The series hidden in the texts, null when none was known. */
  seriesName: string | null;
  points: string;
  about: string;
  /** Set when the model would not take the texts: there are no vectors. */
  refusedAt?: number;
}

export interface VectorFill {
  books: number;
  /** Missing, from another model or written from an older record. */
  due: number;
  saved: number;
  /** Due books the model would not take, left alone until their record or the model changes, or a month passes. */
  refused: number;
  /** Due books left without vectors, those not tried after the model stopped answering included. */
  failed: number;
}

interface DueBook {
  key: string;
  texts: MatchTexts;
  hash: string;
  seriesName: string | null;
}

/** The meaning of each book's record as vectors, the same for every reader, saved once per work. */
@Injectable()
export class BookVectorsService {
  private readonly logger = new Logger(BookVectorsService.name);

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly client: MatchModelClient,
    private readonly tastes: TasteSettingsService,
  ) {}

  /** Saves vectors for the books that need them. Does nothing while no matching model is chosen. */
  async fill(books: VectorBook[]): Promise<VectorFill> {
    const result: VectorFill = { books: 0, due: 0, saved: 0, refused: 0, failed: 0 };
    const use = await this.tastes.matchModel();
    if (!use) return result;
    const startedAt = Date.now();
    const model = sanitizeLogValue(use.model);
    this.logger.log(`[discover.vectors_fill] [start] connectionId=${use.connectionId} model="${model}" books=${books.length} - saving book vectors`);
    let stopped = false;
    const refused: DueBook[] = [];
    const attempt = async (batch: DueBook[]): Promise<void> => {
      stopped ||= !(await this.tastes.matchModel().catch(() => null));
      if (stopped) {
        result.failed += batch.length;
        return;
      }
      try {
        await this.save(batch, use);
        result.saved += batch.length;
      } catch (error) {
        const refusal = isRefusal(error);
        this.logger.warn(
          `[discover.vectors_fill] [fail] connectionId=${use.connectionId} model="${model}" books=${batch.length} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - Could not save a batch of book vectors`,
        );
        if (refusal && batch.length > 1) {
          for (const book of batch) await attempt([book]);
          return;
        }
        if (refusal) refused.push(batch[0]);
        else result.failed += batch.length;
        stopped ||= isOutage(error) || (!result.saved && refused.length >= REFUSED_AT_ONCE);
      }
    };
    for (const page of chunk([...byKey(books)], READ_SIZE)) {
      const due = await this.due(page, use.model);
      result.books += page.length;
      result.due += due.length;
      await mapWithConcurrency(batches(due), MATCH_PARALLEL, attempt);
    }
    if (!result.saved && refused.length >= REFUSED_AT_ONCE) result.failed += refused.length;
    else if (refused.length) {
      await this.saveRefused(refused, use);
      result.refused = refused.length;
    }
    this.logger.log(
      `[discover.vectors_fill] [end] connectionId=${use.connectionId} model="${model}" books=${result.books} durationMs=${Date.now() - startedAt} due=${result.due} saved=${result.saved} refused=${result.refused} failed=${result.failed} - book vectors saved`,
    );
    return result;
  }

  /** Those of the books that `fill` would save vectors for. */
  async missing(books: VectorBook[]): Promise<VectorBook[]> {
    const use = await this.tastes.matchModel();
    if (!use) return [];
    const missing: VectorBook[] = [];
    for (const page of chunk([...byKey(books)], READ_SIZE)) {
      const due = new Set((await this.due(page, use.model)).map(({ key }) => key));
      missing.push(...page.flatMap(([key, book]) => (due.has(key) ? [book] : [])));
    }
    return missing;
  }

  /**
   * Vectors by work key. A book is absent when it has none from the current model, or its record has changed since. A
   * book takes about 55 KB here, so pass a large library a part at a time.
   */
  async load(books: VectorBook[]): Promise<Map<string, BookVectors>> {
    const found = new Map<string, BookVectors>();
    const use = await this.tastes.matchModel();
    if (!use) return found;
    for (const page of chunk([...byKey(books)], READ_SIZE)) {
      const saved = await this.cache.getMany<unknown>(
        'feel',
        BOOK_VECTORS,
        page.map(([key]) => key),
      );
      for (const [key, { record }] of page) {
        const row = saved.get(key);
        if (!isCurrent(row, use.model, record)) continue;
        const vectors = readBookVectors(row, record);
        if (vectors) found.set(key, vectors);
      }
    }
    return found;
  }

  private async due(page: [string, VectorBook][], model: string): Promise<DueBook[]> {
    const keys = page.map(([key]) => key);
    const saved = await this.cache.getManyEmptied<unknown>('feel', BOOK_VECTORS, keys, [['points'], ['about']]);
    return page.flatMap(([key, { work, record, seriesName }]) => {
      const texts = matchTexts(record, matchNames(work.title, seriesName));
      const row = saved.get(key);
      const book = { key, texts, hash: recordHash(record), seriesName };
      if (!isCurrent(row, model, record)) return [book];
      if (row.refusedAt !== undefined) return Date.now() - row.refusedAt >= REFUSED_RETRY_MS ? [book] : [];
      // The first to know the series hides it for everyone.
      const learned = !row.seriesName && !!seriesName && textsHash(texts) !== textsHash(matchTexts(record, matchNames(work.title)));
      return learned ? [book] : [];
    });
  }

  private async save(batch: DueBook[], use: MatchModel): Promise<void> {
    const vectors = await this.client.embed(
      batch.flatMap(({ texts }) => textsOf(texts)),
      use,
    );
    let start = 0;
    const rows = new Map<string, SavedVectors>();
    for (const { key, texts, hash, seriesName } of batch) {
      const own = vectors.slice(start, (start += textsOf(texts).length));
      const about = own.pop()!;
      rows.set(key, { version: VECTORS_VERSION, model: use.model, hash, seriesName, points: packVectors(own), about: packVectors([about]) });
    }
    await this.cache.setMany('feel', BOOK_VECTORS, rows);
  }

  private async saveRefused(books: DueBook[], use: MatchModel): Promise<void> {
    const refusedAt = Date.now();
    const rows = books.map(({ key, hash, seriesName }): [string, SavedVectors] => [
      key,
      { version: VECTORS_VERSION, model: use.model, hash, seriesName, points: '', about: '', refusedAt },
    ]);
    await this.cache.setMany('feel', BOOK_VECTORS, new Map(rows));
  }
}

/** A saved row's vectors, or null when it does not hold one for each phrase of the record. */
export function readBookVectors(row: SavedVectors, { appeal, putOffs }: Pick<BookRecord, 'appeal' | 'putOffs'>): BookVectors | null {
  if (typeof row.points !== 'string' || typeof row.about !== 'string') return null;
  const points = unpackVectors(row.points, appeal.length + putOffs.length);
  const about = unpackVectors(row.about, 1)?.[0];
  if (!points || !about || points.some(({ length }) => length !== about.length)) return null;
  return { appeal: points.slice(0, appeal.length), putOffs: points.slice(appeal.length), about };
}

export function isCurrent(row: unknown, model: string, record: BookRecord): row is SavedVectors {
  const saved = row as Partial<SavedVectors> | null | undefined;
  return saved?.version === VECTORS_VERSION && saved.model === model && saved.hash === recordHash(record);
}

/** The model answered, and would not take these texts or gave nothing that can be used for them. */
function isRefusal(error: unknown): boolean {
  return error instanceof AiError && (!isAiOutage(error) || error.details.failure === 'provider-error');
}

function isOutage(error: unknown): boolean {
  return isAiOutage(error) && !isRefusal(error);
}

function textsOf({ appeal, putOffs, about }: MatchTexts): string[] {
  return [...appeal, ...putOffs, about];
}

function byKey(books: VectorBook[]): Map<string, VectorBook> {
  return new Map(books.map((book) => [workKey(book.work), book]));
}

/** Whole books in each batch, so one request saves or loses all of a book. */
function batches(due: DueBook[]): DueBook[][] {
  const groups: DueBook[][] = [];
  let texts = MATCH_BATCH_SIZE;
  for (const book of due) {
    const count = textsOf(book.texts).length;
    if (texts + count > MATCH_BATCH_SIZE) {
      groups.push([]);
      texts = 0;
    }
    groups.at(-1)!.push(book);
    texts += count;
  }
  return groups;
}
