import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { DiscoverTaste, DiscoverTasteBook, DiscoverTastesResponse } from '@bookorbit/types';

import { queryFailureReason } from '../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DISCOVER_LIKE_BUILD_DELAY_MS } from '../discover.constants';
import { FeelReadError, FeelService, type QueuedFeelBook } from '../feel/feel.service';
import { ReviewEvidence, reviewMark } from '../my-reviews/review-fit';
import { MyReviewsService, type MyReviewEvidence, type ReviewReader } from '../my-reviews/my-reviews.service';
import { appealWeights } from '../pipeline/appeal-weights';
import type { DismissedWork } from '../pipeline/dismissed-work';
import type { LikedWork } from '../pipeline/liked-work';
import { ownFeelBooks } from '../pipeline/own-feel-books';
import type { BookRecord } from '../pipeline/book-record';
import type { ReadingRow } from '../pipeline/seed-selection';
import { selectPool } from '../pipeline/taste-pool';
import { workKey } from '../pipeline/work-identity';
import { differentKinds, likeness, type LikenessScale } from './book-match';
import { BookVectorsService } from './book-vectors.service';
import { CommonnessService, type PlacedBook, type PlacedPoints, type SampleReader } from './commonness.service';
import { recordHash } from './match-text';
import { sameSeries, tasteBooks, type TasteBook } from './taste-books';
import { JUDGED_SHARE } from './taste-constants';
import type { FitBook } from './taste-fit';
import { carryTastes, groupTastes, type GroupBook } from './taste-groups';
import { keepIdentity, withinLimit, type FreshTaste, type NearWork, type SavedTaste, type TasteWork } from './taste-identity';
import { TasteNamesService } from './taste-names.service';
import { shelvesOf } from './taste-shelves';
import { TasteSettingsService } from './taste-settings.service';
import { TasteStoreRepository, type ReaderTastes, type StoredTastes } from './taste-store.repository';

/** What one build found of a reader. */
export interface WorkedTastes {
  /** The saved ones when these could not be worked out, and null when there are none of either. */
  tastes: ReaderTastes | null;
  books: TasteBook[];
  /** Those of the books without a record. */
  missing: TasteBook[];
  /** For whatever else the build compares, so it is all measured alike. */
  sample: SampleReader;
  reviews?: ReviewEvidence;
}

export interface FitBooks {
  scale: LikenessScale;
  /** By key, for the books with a record and vectors. */
  books: Map<string, FitBook>;
}

/** The kinds of book a reader likes, worked out from what readers praise in the books they liked. */
@Injectable()
export class ReaderTastesService {
  private readonly logger = new Logger(ReaderTastesService.name);

  constructor(
    private readonly settings: TasteSettingsService,
    private readonly feel: FeelService,
    private readonly vectors: BookVectorsService,
    private readonly commonness: CommonnessService,
    private readonly names: TasteNamesService,
    private readonly store: TasteStoreRepository,
    private readonly discover: DiscoverStoreRepository,
    @Optional() @Inject(MyReviewsService) private readonly myReviews?: ReviewReader,
  ) {}

  /**
   * Works out and saves the reader's tastes, whether or not picks use them yet, and asks for the records they lack. Null
   * while no matching model is chosen. `queued` holds the books this Discover build already queued for records: those know
   * more of a book than the library does.
   */
  async build(
    userId: number,
    rows: ReadingRow[],
    liked: LikedWork[],
    dismissed: (DismissedWork & { createdAt?: Date | null })[],
    now: Date,
    queued: readonly QueuedFeelBook[] = [],
  ): Promise<ReaderTastes | null> {
    const worked = await this.workOut(userId, rows, liked, dismissed, now);
    if (!worked) return null;
    await this.queueMissing(worked, rows, queued);
    return worked.tastes;
  }

  /** The tastes alone: `queueMissing` waits until the build knows more of the books. A failure is logged and leaves the saved ones, and throws when those cannot be read, or when `strict` and the reviews, records or profiles cannot. */
  async workOut(
    userId: number,
    rows: ReadingRow[],
    liked: LikedWork[],
    dismissed: (DismissedWork & { createdAt?: Date | null })[],
    now: Date,
    strict = false,
  ): Promise<WorkedTastes | null> {
    const model = await this.settings.matchModel();
    if (!model) return null;
    const startedAt = Date.now();
    this.logger.debug(`[discover.tastes] [start] userId=${userId} - working out tastes`);
    let books: TasteBook[] = [];
    let missing: TasteBook[] = [];
    const sample = this.commonness.once();
    let reviews: ReviewEvidence | undefined;
    let reviewsRead = false;
    try {
      const evidence: MyReviewEvidence[] = [];
      if (this.myReviews) for await (const row of this.myReviews.readForUser(userId)) evidence.push(row);
      reviewsRead = true;
      if (evidence.length) {
        const found = new ReviewEvidence(evidence, model);
        if (found.size) reviews = found;
      }
      books = tasteBooks(selectPool(rows, liked, now, dismissed, { includeReading: true, readerSignals: true }), rows);
      const records = await (strict ? this.feel.recordsStrict(books) : this.feel.records(books));
      missing = books.filter(({ key }) => !records.has(key));
      const before = await this.store.find(userId);
      const tooFew = (lost: number) => {
        this.logger.log(
          `[discover.tastes] [end] userId=${userId} durationMs=${Date.now() - startedAt} books=${books.length} records=${records.size} lost=${lost} - too few records to work out tastes, so the saved ones stay`,
        );
        return { tastes: before, books, missing, sample, ...(reviews && { reviews }) };
      };
      const lost = lostBooks(before, books, (key) => isUsable(records.get(key)));
      if (lost || (books.length && !records.size)) return tooFew(lost);
      const profiles = await (strict ? this.feel.profilesStrict(books) : this.feel.profiles(books));
      // FeelService answers a failed read with nothing, which would group every book without its feel.
      if (records.size && !profiles.size) throw new Error('No feel profiles could be read');

      const placed = placedBooks(books, records, profiles, reviews);
      const enjoyed = books.filter(({ verdict }) => verdict > 0);
      const found = enjoyed.length ? await this.pointsOf(placed, sample) : null;
      const unplaced = found ? lostBooks(before, books, (key) => !!found.points.get(key)?.readers) : 0;
      if (unplaced) return tooFew(unplaced);
      // Switched off since the build began, so nothing more is asked or saved.
      if (!(await this.settings.matchModel())) return null;
      const built = found ? group(enjoyed, placed, found, before) : { tastes: [], alone: [], unknown: [], judged: [] };
      const tastes = await this.names.name(built.tastes, new Map([...records].map(([key, record]) => [key, { record, profile: profiles.get(key) }])));
      const saved = await this.store.save(userId, { ...built, tastes }, now);
      this.logger.log(
        `[discover.tastes] [end] userId=${userId} durationMs=${Date.now() - startedAt} books=${books.length} records=${records.size} tastes=${tastes.length} alone=${built.alone.length} unknown=${built.unknown.length} - tastes saved`,
      );
      return { tastes: saved, books, missing, sample, ...(reviews && { reviews }) };
    } catch (error) {
      // A page built without the reader's reviews must not replace one built with them.
      if (error instanceof FeelReadError || (strict && !reviewsRead)) throw error;
      const detail = queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[discover.tastes] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(detail)}" - Could not work out tastes`,
      );
      return { tastes: await this.store.find(userId), books, missing, sample, ...(reviews && { reviews }) };
    }
  }

  async queueMissing({ missing }: Pick<WorkedTastes, 'missing'>, rows: ReadingRow[], queued: readonly QueuedFeelBook[]): Promise<void> {
    // One read of the switch gives both the library's text and the mark that holds it back once off.
    if (!missing.length || !(await this.feel.matching())) return;
    // The build may queue a book twice, and the queue keeps the first.
    const known = new Map(queued.toReversed().map((book) => [workKey(book), book]));
    const likedFirst = [...missing.filter(({ verdict }) => verdict > 0), ...missing.filter(({ verdict }) => verdict <= 0)];
    const own = ownFeelBooks(likedFirst, rows, new Map()).map((book): QueuedFeelBook => ({ ...book, queuedWhileOn: true }));
    await this.feel.queue(own.map((book) => known.get(workKey(book)) ?? book));
  }

  /** The reader's books as a fit sees them, from what is saved. Null when too few books are known to measure a fit. */
  async fitBooks(
    books: readonly (TasteWork & { row?: ReadingRow | null; rating?: number | null })[],
    sample?: SampleReader,
    reviews?: ReviewEvidence,
  ): Promise<FitBooks | null> {
    const works = [...books];
    const [records, profiles] = await Promise.all([this.feel.recordsStrict(works), this.feel.profilesStrict(works)]);
    const placed = placedBooks(books, records, profiles, reviews);
    const found = await this.commonness.forFit(placed, (asked) => this.vectors.load(asked), sample);
    if (!found) return null;
    const fits = new Map<string, FitBook>();
    for (const { key, seriesName, authors, row, rating } of books) {
      const point = found.points.get(key);
      if (point) fits.set(key, { key, seriesName, authors, point, shelves: shelvesOf(records.get(key)!, row?.genres), rating });
    }
    return { scale: found.scale, books: fits };
  }

  saved(userId: number): Promise<ReaderTastes | null> {
    return this.store.find(userId);
  }

  async list(userId: number): Promise<DiscoverTastesResponse> {
    if (!(await this.settings.get()).enabled) return { tastes: [], alone: [], unknown: [], builtAt: null };
    const saved = await this.saved(userId);
    const tastes = withinLimit(saved?.tastes ?? []);
    const inTaste = new Set(tastes.flatMap(worksOf).map(({ key }) => key));
    // A book whose only taste is over the limit is in none that is shown.
    const others = new Map(saved?.tastes.flatMap(worksOf).map((work) => [work.key, work]));
    return {
      tastes: tastes.map(shownTaste),
      alone: [...(saved?.alone ?? []), ...[...others.values()].filter(({ key }) => !inTaste.has(key))].map(shownBook),
      unknown: saved?.unknown.map(shownBook) ?? [],
      builtAt: saved?.builtAt.toISOString() ?? null,
    };
  }

  async setHidden(userId: number, id: string, hidden: boolean): Promise<DiscoverTaste> {
    const taste = await this.store.setHidden(userId, id, hidden);
    if (!taste) throw new NotFoundException('Taste not found');
    if ((await this.settings.get()).enabled) await this.discover.markDue(userId, new Date(Date.now() + DISCOVER_LIKE_BUILD_DELAY_MS));
    return shownTaste(taste);
  }

  private async pointsOf(placed: PlacedBook[], sample: SampleReader): Promise<PlacedPoints> {
    const { failed } = await this.vectors.fill(placed);
    // Without them the books would drop out of the reader's tastes until the next build.
    if (failed) throw new Error(`${failed} books have no vectors yet`);
    return this.commonness.forGrouping(placed, await this.vectors.load(placed), sample);
  }
}

function group(liked: TasteBook[], placed: PlacedBook[], { points, scale }: PlacedPoints, saved: StoredTastes | null): StoredTastes {
  const known = liked.filter(({ key }) => points.get(key)?.readers).map((book) => ({ ...book, kind: points.get(book.key)!.kind }));
  const likenessOf = (a: GroupBook, b: GroupBook) => {
    const [first, second] = [points.get(a.key)!, points.get(b.key)!];
    const alike = likeness(first, second, scale);
    return differentKinds(first, second) ? { ...alike, total: -Infinity } : alike;
  };
  // What a finding rests on: a five star book can be a taste by itself.
  const marks = new Map(
    placed.map(({ work, record, review }) => [workKey(work), review ? `${recordHash(record)}:${reviewMark(review)}` : recordHash(record)]),
  );
  // Recheck settled nonfiction cores and passed-over books once under the subject weights.
  for (const { key, top, kind } of known) {
    marks.set(key, `${marks.get(key)}${kind === 'nonfiction' ? ':subject' : ''}${top ? '*' : ''}`);
  }
  const marked = (of: readonly { key: string }[]) => Object.fromEntries(of.map(({ key }) => [key, marks.get(key)!]));
  const unchanged = (of: Record<string, string> = {}) => new Set(Object.keys(of).filter((key) => of[key] === marks.get(key)));

  const usable = new Set(placed.filter(({ record }) => isUsable(record)).map(({ work }) => workKey(work)));
  const waiting = liked.filter(({ key }) => usable.has(key) && !points.has(key));
  const old = [...(saved?.tastes ?? []), ...(saved?.resting ?? [])];
  const keyNow = currentKeys([...known, ...waiting]);
  const { tastes: groups, homeless } = old.length
    ? carryTastes(
        known,
        old.map(({ core, also, settled }) => ({ core: core.map(keyNow), also: also.map(keyNow), settled: unchanged(settled) })),
        unchanged(saved?.passedOver),
        likenessOf,
      )
    : groupTastes(known, likenessOf);
  const fresh = groups.map(({ core, also, strength, nearness, from }): FreshTaste => {
    const near = (book: TasteBook) => ({ ...workOf(book), nearness: nearness.get(book.key)! });
    return { strength, core: core.map(near), also: also.map(near), settled: marked(core), before: from === null ? null : old[from] };
  });
  const tastes = keepIdentity(withWaiting(fresh, old, waiting, keyNow));
  const inTaste = new Set(tastes.flatMap(worksOf).map(({ key }) => key));
  return {
    tastes,
    alone: known.filter(({ key }) => !inTaste.has(key)).map(workOf),
    unknown: liked.filter(({ key }) => !points.get(key)?.readers && !inTaste.has(key)).map(workOf),
    judged: [...known, ...waiting.filter(({ key }) => inTaste.has(key))].map(({ key }) => key),
    passedOver: marked(homeless),
  };
}

/** Puts back the core books that only lack vectors in this build, each where it was. */
function withWaiting(
  fresh: readonly FreshTaste[],
  old: readonly SavedTaste[],
  waiting: readonly TasteBook[],
  keyNow: (saved: TasteWork) => string,
): FreshTaste[] {
  if (!waiting.length) return [...fresh];
  const open = new Map(waiting.map((book) => [book.key, book]));
  const output = [...fresh];
  for (const before of old) {
    const kept: NearWork[] = [];
    const settled: Record<string, string> = {};
    let strength = 0;
    for (const work of before.core) {
      const book = open.get(keyNow(work));
      if (!book) continue;
      open.delete(book.key);
      kept.push({ ...workOf(book), nearness: work.nearness });
      strength += book.verdict * book.weight;
      const mark = before.settled?.[work.key];
      if (mark) settled[book.key] = mark;
    }
    if (!kept.length) continue;
    const index = output.findIndex((taste) => taste.before === before);
    const now: FreshTaste = output[index] ?? { strength: 0, core: [], also: [], before };
    const joined = {
      ...now,
      strength: now.strength + strength,
      core: [...now.core, ...kept].sort((a, b) => b.nearness - a.nearness),
      settled: { ...now.settled, ...settled },
    };
    if (index < 0) output.push(joined);
    else output[index] = joined;
  }
  return output.sort((a, b) => b.strength - a.strength);
}

/** A saved book's key now: another volume speaks for a series once the reader opens an earlier one. */
function currentKeys(books: readonly TasteBook[]): (saved: TasteWork) => string {
  const keys = new Set(books.map(({ key }) => key));
  return (saved) => (keys.has(saved.key) ? saved.key : (books.find((book) => sameSeries(book, saved))?.key ?? saved.key));
}

/** A record that says what readers made of the book, not only what it is about. */
function isUsable(record: Pick<BookRecord, 'known'> | undefined): boolean {
  return record !== undefined && record.known !== 'blurb';
}

/** How many liked books the saved tastes were worked out from and that cannot be used now, when that is too many to go on; else 0. */
function lostBooks(saved: StoredTastes | null, books: readonly TasteBook[], usable: (key: string) => boolean): number {
  const judged = new Set(saved?.judged);
  const still = books.filter(({ key, verdict }) => verdict > 0 && judged.has(key));
  const lost = still.filter(({ key }) => !usable(key)).length;
  return still.length - lost < still.length * JUDGED_SHARE ? lost : 0;
}

function placedBooks(
  books: readonly (TasteWork & { row?: ReadingRow | null })[],
  records: Awaited<ReturnType<FeelService['records']>>,
  profiles: Awaited<ReturnType<FeelService['profiles']>>,
  reviews?: ReviewEvidence,
): PlacedBook[] {
  return books.flatMap((book) => {
    const record = records.get(book.key);
    if (!record) return [];
    const { key, seriesName, row } = book;
    const review = reviews?.of(book, row?.bookId);
    return [
      {
        work: book,
        seriesName,
        record,
        profile: profiles.get(key),
        phraseWeights: row ? appealWeights(record, row) : undefined,
        ...(review && { review }),
      },
    ];
  });
}

function worksOf({ core, also }: Pick<SavedTaste, 'core' | 'also'>): NearWork[] {
  return [...core, ...also];
}

function workOf({ key, title, authors, seriesName, audibleId }: TasteBook): TasteWork {
  return { key, title, authors, seriesName, audibleId };
}

function shownBook({ key, title, authors, seriesName }: TasteWork): DiscoverTasteBook {
  return { workKey: key, title, authors, ...(seriesName ? { seriesName } : {}) };
}

function shownTaste({ id, name, shares, hidden, core, also }: SavedTaste): DiscoverTaste {
  return { id, name, shares, hidden, core: core.map(shownBook), also: also.map(shownBook) };
}
