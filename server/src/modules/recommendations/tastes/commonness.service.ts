import { Injectable, Logger } from '@nestjs/common';

import { chunk } from '../../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import type { SavedFeel } from '../feel/feel.service';
import { reviewFit } from '../my-reviews/review-fit';
import type { MyReviewEvidence } from '../my-reviews/my-reviews.service';
import { RECORD_VERSION } from '../pipeline/book-record';
import { FEEL_PROFILES, FEEL_VERSION, underAiLead, type FeelProfile } from '../pipeline/feel';
import { workKey } from '../pipeline/work-identity';
import { BOOK_VECTORS, isCurrent, readBookVectors, type BookVectors, type VectorBook } from './book-vectors.service';
import { describe, likenessScale, saidOf, type BookPoint, type LikenessScale } from './book-match';
import { matchNames, matchTexts, recordHash } from './match-text';
import {
  booksSaying,
  noUsualBook,
  rarityWeight,
  SAMPLE_BOOKS,
  SAMPLE_MIN_APPEAL,
  SAMPLE_MIN_BOOKS,
  sampleOrder,
  usualAnswers,
  usualBook,
  type BookCommonness,
  type PhraseSide,
  type SampleBook,
  type UsualBook,
} from './phrase-commonness';
import { TasteSettingsService } from './taste-settings.service';
import { Turns } from './turns';
import { packFloats, unpackFloats } from './vector-math';

export const COMMONNESS_KEY = ['feel', 'settings', 'commonness'] as const;
const COMMONNESS_VERSION = 1;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A sample still short of books is taken again this soon, as vectors of a new model arrive over some time. */
const SHORT_SAMPLE_AGE_MS = 60 * 60 * 1000;
/** While books of the sample lack the reader's answers, new ones are looked for this often. */
const ANSWERS_AGE_MS = 30 * 60 * 1000;
const KEYS_PAGE = 5_000;
const SAMPLE_PAGE = 100;
const MEMO_SIZE = 150_000;
/** Books whose comparison point is kept. One takes 8 KB, so all of them about 33 MB. */
export const MAX_KEPT_POINTS = 4_000;

interface SavedCommonness {
  version: number;
  model: string;
  /** Books with vectors when the sample was taken. */
  records: number;
  takenAt: number;
  keys: string[];
  appeal: string;
  putOffs: string;
  about: string;
}

/** The books that say what is usual. */
interface UsualBooks {
  ready: boolean;
  books: SampleBook[];
  members: Set<string>;
  usual: UsualBook;
  /** Books saying the same, by side and phrase. */
  memo: Map<string, number>;
  /** The counts of the sample before this one, and the books they differ by. */
  before?: { memo: Map<string, number>; gone: SampleBook[]; come: SampleBook[] };
  /** One run for every caller that asks while it goes on. */
  measured?: Promise<LikenessScale>;
}

interface Sample extends UsualBooks {
  model: string;
  records: number;
  takenAt: number;
  keys: string[];
  /** What the sample makes of the books compared so far, which holds only while the sample does. */
  points: Map<string, Pick<BookPoint, 'readers' | 'about'>>;
  answersReadAt: number;
}

/** The sample as one build sees it, however long the build takes. */
export type SampleReader = () => Promise<Sample | null>;

export type LoadVectors = (books: PlacedBook[]) => Promise<ReadonlyMap<string, BookVectors>>;

/** A book to place, with the reader's own phrase weights when they have some. */
export interface PlacedBook extends VectorBook {
  profile: FeelProfile | null | undefined;
  phraseWeights?: readonly number[];
  review?: MyReviewEvidence;
}

export interface PlacedPoints {
  scale: LikenessScale;
  /** By work key, for the books with vectors. */
  points: Map<string, BookPoint>;
}

/** How ordinary each phrase is among all known books: readers praise almost every book for "well-developed characters". */
@Injectable()
export class CommonnessService {
  private readonly logger = new Logger(CommonnessService.name);
  private held: Sample | null = null;
  private taking: Promise<Sample | null> | null = null;

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly tastes: TasteSettingsService,
  ) {}

  /** Takes the sample at its first use and gives the same one from then on. */
  once(): SampleReader {
    let taken: Promise<Sample | null> | undefined;
    return () =>
      (taken ??= this.sample().catch((error: unknown) => {
        taken = undefined;
        throw error;
      }));
  }

  async savedSample(model: string): Promise<Sample | null> {
    if (this.held?.model === model) return this.held;
    const saved = await this.cache.get<unknown>(...COMMONNESS_KEY);
    return isSaved(saved) && saved.model === model ? this.restore(saved) : null;
  }

  /** By work key, for the books that `vectors` (from `BookVectorsService.load`) holds. */
  async forBooks(books: VectorBook[], vectors: ReadonlyMap<string, BookVectors>): Promise<Map<string, BookCommonness>> {
    return commonnessIn(await this.sample(), books, vectors);
  }

  /**
   * Books to group, and how alike two of them usually are. "Usual" is these books themselves once there are enough, so a
   * reader's groups do not move as other books become known.
   */
  async forGrouping(
    books: readonly PlacedBook[],
    vectors: ReadonlyMap<string, BookVectors>,
    sampleOf: SampleReader = this.once(),
  ): Promise<PlacedPoints> {
    const own = ownBooks(books, vectors);
    const among = own.length >= SAMPLE_MIN_BOOKS ? usualOf(own, usualBook(own)) : await sampleOf();
    const common = await commonnessIn(among, books, vectors);
    const points = await pointsIn(books, vectors, common, among);
    if (among?.ready) return { points, scale: await measured(among) };
    const shared = books.some(({ review }) => review) ? await pointsIn(books, vectors, common, null, false) : points;
    return { points, scale: likenessScale([...shared.values()]) };
  }

  /** Books as a fit sees them, with vectors read only for those not compared before, and the scale it is measured on: the sample's, so a fit means the same for every reader. Null when too few books are known. */
  async forFit(books: readonly PlacedBook[], load: LoadVectors, sampleOf: SampleReader = this.once()): Promise<PlacedPoints | null> {
    const sample = await sampleOf();
    if (!sample?.ready) return null;
    const points = new Map<string, BookPoint>();
    const unread: PlacedBook[] = [];
    for (const book of books) {
      const kept = sample.points.get(pointId(book));
      // A point with the reader's own phrase weights is theirs alone, and is never kept.
      if (kept && !book.phraseWeights && !book.review)
        points.set(workKey(book.work), { ...kept, ...saidOf(book.record, book.profile, sample.usual) });
      else unread.push(book);
    }
    if (unread.length) {
      const vectors = await load(unread);
      const found = await pointsIn(unread, vectors, await commonnessIn(sample, unread, vectors), sample);
      for (const book of unread) {
        const point = found.get(workKey(book.work));
        if (!point) continue;
        points.set(workKey(book.work), point);
        // Books come best backed first, so a full store keeps those and lets the rest be read each time.
        if (!book.phraseWeights && !book.review && sample.points.size < MAX_KEPT_POINTS)
          sample.points.set(pointId(book), { readers: point.readers, about: point.about });
      }
    }
    return { points, scale: await measured(sample) };
  }

  /**
   * How alike two known books usually are, measured over the sample, so a likeness means the same for every reader. Null
   * when too few books are known.
   */
  async scale(): Promise<LikenessScale | null> {
    const sample = await this.sample();
    return sample?.ready ? measured(sample) : null;
  }

  private async sample(): Promise<Sample | null> {
    const { model } = await this.tastes.read();
    if (model === null) return null;
    while (this.taking) await this.taking.catch(() => undefined);
    this.taking = this.current(model);
    try {
      this.held = await this.taking;
      return this.held;
    } finally {
      this.taking = null;
    }
  }

  private async current(model: string): Promise<Sample> {
    const records = await this.cache.countKeys('feel', BOOK_VECTORS);
    if (this.held && !isStale(this.held, model, records)) return this.withNewAnswers(this.held);
    const saved = await this.cache.get<unknown>(...COMMONNESS_KEY).catch(() => undefined);
    const restored = isSaved(saved) && !isStale(saved, model, records) ? await this.restore(saved) : null;
    return withCountsOf(this.held, restored ?? (await this.take(model, records)));
  }

  /**
   * The same sample with the answers its books were given since, once that is a tenth of it or more. Answers change no
   * phrase, so its counts and points are kept.
   */
  private async withNewAnswers(sample: Sample): Promise<Sample> {
    const lacking = sample.books.filter(({ record }) => !record.answers);
    if (!lacking.length || Date.now() - sample.answersReadAt < ANSWERS_AGE_MS) return sample;
    sample.answersReadAt = Date.now();
    const answered = new Map<string, SampleBook>();
    for (const page of chunk(lacking, SAMPLE_PAGE)) {
      const saved = await this.cache.getMany<SavedFeel>(
        'feel',
        FEEL_PROFILES,
        page.map(({ key }) => key),
      );
      for (const book of page) {
        const answers = saved.get(book.key)?.record?.answers;
        if (answers) answered.set(book.key, { ...book, record: { ...book.record, answers } });
      }
    }
    if (answered.size * 10 < sample.books.length) return sample;
    const books = sample.books.map((book) => answered.get(book.key) ?? book);
    return { ...sample, books, usual: { ...sample.usual, answers: usualAnswers(books) }, measured: undefined };
  }

  /** The saved sample with its phrases read again, or null when too many of its books have changed. */
  private async restore(saved: SavedCommonness): Promise<Sample | null> {
    const { model, records, takenAt, keys } = saved;
    const [appeal, putOffs, about] = [saved.appeal, saved.putOffs, saved.about].map(unpackFloats);
    if (!appeal || !putOffs || !about) return null;
    const books = await this.read(keys, model);
    if (keys.length >= SAMPLE_MIN_BOOKS && books.length < SAMPLE_MIN_BOOKS) return null;
    if (books.some((book) => book.about.length !== about.length)) return null;
    return sampleOf({ model, records, takenAt, keys }, books, { appeal, putOffs, about, answers: usualAnswers(books) });
  }

  private async take(model: string, records: number): Promise<Sample> {
    const takenAt = Date.now();
    const label = `model="${sanitizeLogValue(model)}" records=${records}`;
    this.logger.log(`[discover.commonness] [start] ${label} - sampling books`);
    try {
      const keys: string[] = [];
      for (let page: string[] = [], after = ''; ; after = page.at(-1)!) {
        page = await this.cache.keysAfter('feel', BOOK_VECTORS, after, KEYS_PAGE);
        keys.push(...page);
        if (page.length < KEYS_PAGE) break;
      }
      const books = await this.read(sampleOrder(keys), model);
      const usual = books.length < SAMPLE_MIN_BOOKS ? noUsualBook() : usualBook(books);
      const sample = sampleOf({ model, records, takenAt, keys: books.map(({ key }) => key) }, books, usual);
      await this.cache.set(...COMMONNESS_KEY, {
        version: COMMONNESS_VERSION,
        model,
        records,
        takenAt,
        keys: sample.keys,
        appeal: packFloats(usual.appeal),
        putOffs: packFloats(usual.putOffs),
        about: packFloats(usual.about),
      } satisfies SavedCommonness);
      this.logger.log(
        `[discover.commonness] [end] ${label} durationMs=${Date.now() - takenAt} sample=${books.length} ready=${sample.ready} - books sampled`,
      );
      return sample;
    } catch (error) {
      this.logger.warn(
        `[discover.commonness] [fail] ${label} durationMs=${Date.now() - takenAt} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - Could not sample books`,
      );
      throw error;
    }
  }

  /** The first books of these keys that can be sampled, up to a full sample. */
  private async read(keys: string[], model: string): Promise<SampleBook[]> {
    const books: SampleBook[] = [];
    for (const page of chunk(keys, SAMPLE_PAGE)) {
      const [rows, feels] = await Promise.all([
        this.cache.getMany<unknown>('feel', BOOK_VECTORS, page),
        this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, page),
      ]);
      for (const key of page) {
        const row = rows.get(key);
        const { record, profile } = feels.get(key) ?? {};
        if (record?.version !== RECORD_VERSION || record.appeal.length < SAMPLE_MIN_APPEAL || !isCurrent(row, model, record)) continue;
        const vectors = readBookVectors(row, record);
        if (!vectors || (books.length && vectors.about.length !== books[0].about.length)) continue;
        books.push({ key, record, profile: profile?.version === FEEL_VERSION ? underAiLead(profile) : null, ...vectors });
        if (books.length === SAMPLE_BOOKS) return books;
      }
    }
    return books;
  }
}

/** By work key, for the books that `vectors` holds. */
async function commonnessIn(
  among: UsualBooks | null,
  books: readonly VectorBook[],
  vectors: ReadonlyMap<string, BookVectors>,
): Promise<Map<string, BookCommonness>> {
  const found = new Map<string, BookCommonness>();
  const usual = among?.ready ? among.usual : noUsualBook();
  const turns = new Turns();
  for (const { work, seriesName, record } of books) {
    const key = workKey(work);
    const own = vectors.get(key);
    if (!own || found.has(key)) continue;
    const weights = { appeal: own.appeal.map(() => 1), putOffs: own.putOffs.map(() => 1) };
    if (among?.ready) {
      const texts = matchTexts(record, matchNames(work.title, seriesName));
      const outside = among.members.has(key) ? 0 : 1;
      for (const side of ['appeal', 'putOffs'] as const) {
        for (const [i, phrase] of own[side].entries()) {
          weights[side][i] = rarityWeight(countIn(among, side, texts[side][i], phrase) + outside, among.books.length);
          await turns.yield();
        }
      }
    }
    found.set(key, { ready: among?.ready ?? false, usual, ...weights });
  }
  return found;
}

async function pointsIn(
  books: readonly PlacedBook[],
  vectors: ReadonlyMap<string, BookVectors>,
  commonness: ReadonlyMap<string, BookCommonness>,
  among: UsualBooks | null,
  withReviews = true,
): Promise<Map<string, BookPoint>> {
  const points = new Map<string, BookPoint>();
  const turns = new Turns();
  for (const book of books) {
    const { work, record, profile, phraseWeights, review } = book;
    const key = workKey(work);
    const [own, common] = [vectors.get(key), commonness.get(key)];
    if (own && common && !points.has(key)) {
      const rarity = (phrase: Float32Array) => (among?.ready ? rarityWeight(booksSaying(phrase, 'appeal', among.books) + 1, among.books.length) : 1);
      points.set(key, review && withReviews ? reviewFit(book, own, common, rarity) : describe(record, profile, own, common, phraseWeights));
    }
    await turns.yield();
  }
  return points;
}

/** What a book's point rests on besides the sample. The series counts: once it is known, its name is hidden from the texts. */
function pointId({ work, seriesName, record }: PlacedBook): string {
  return [workKey(work), recordHash(record), record.appeal.map(({ spread }) => spread[0]).join(''), seriesName ?? ''].join('\n');
}

/** Those of a reader's books that say enough to tell what is usual, at most a full sample. */
function ownBooks(books: readonly PlacedBook[], vectors: ReadonlyMap<string, BookVectors>): SampleBook[] {
  const own = new Map<string, SampleBook>();
  for (const { work, record, profile } of books) {
    const key = workKey(work);
    const found = vectors.get(key);
    if (found && record.appeal.length >= SAMPLE_MIN_APPEAL) own.set(key, { key, record, profile: profile ?? null, ...found });
  }
  return sampleOrder([...own.keys()])
    .slice(0, SAMPLE_BOOKS)
    .map((key) => own.get(key)!);
}

function measured(among: UsualBooks): NonNullable<UsualBooks['measured']> {
  among.measured ??= measure(among).catch((error: unknown) => {
    among.measured = undefined;
    throw error;
  });
  return among.measured;
}

/** How alike two of the books usually are, each as it is to every reader. */
async function measure({ books, usual }: UsualBooks): Promise<LikenessScale> {
  const turns = new Turns();
  const points: BookPoint[] = [];
  for (const { record, profile, ...vectors } of books) {
    const appeal: number[] = [];
    for (const phrase of vectors.appeal) {
      appeal.push(rarityWeight(booksSaying(phrase, 'appeal', books), books.length));
      await turns.yield();
    }
    points.push(describe(record, profile, vectors, { ready: true, usual, appeal, putOffs: [] }));
  }
  return likenessScale(points);
}

function countIn({ books, memo, before }: UsualBooks, side: PhraseSide, text: string, phrase: Float32Array): number {
  const id = `${side}\n${text}`;
  const known = memo.get(id);
  if (known !== undefined) return known;
  const counted = before?.memo.get(id);
  before?.memo.delete(id);
  const count =
    before && counted !== undefined
      ? counted - booksSaying(phrase, side, before.gone) + booksSaying(phrase, side, before.come)
      : booksSaying(phrase, side, books);
  if (memo.size >= MEMO_SIZE) memo.delete(memo.keys().next().value!);
  memo.set(id, count);
  return count;
}

function sampleOf(taken: Pick<Sample, 'model' | 'records' | 'takenAt' | 'keys'>, books: SampleBook[], usual: UsualBook): Sample {
  return { ...taken, ...usualOf(books, usual), points: new Map(), answersReadAt: Date.now() };
}

/** A new sample is mostly the books of the last one, so a phrase counted then is only compared with those that differ. */
function withCountsOf(last: Sample | null, sample: Sample): Sample {
  if (!last || last.model !== sample.model) return sample;
  const byKey = (books: readonly SampleBook[]) => new Map(books.map((book) => [book.key, book]));
  const [then, now] = [byKey(last.books), byKey(sample.books)];
  const gone = last.books.filter((book) => !saysTheSame(book, now.get(book.key)));
  const come = sample.books.filter((book) => !saysTheSame(book, then.get(book.key)));
  if (gone.length + come.length < sample.books.length) sample.before = { memo: last.memo, gone, come };
  return sample;
}

function saysTheSame(a: SampleBook, b: SampleBook | undefined): boolean {
  if (!b) return false;
  return (['appeal', 'putOffs'] as const).every(
    (side) => a[side].length === b[side].length && a[side].every((phrase, i) => phrase.every((value, n) => value === b[side][i][n])),
  );
}

function usualOf(books: SampleBook[], usual: UsualBook): UsualBooks {
  return {
    ready: books.length >= SAMPLE_MIN_BOOKS,
    books,
    members: new Set(books.map(({ key }) => key)),
    usual,
    memo: new Map(),
  };
}

function isStale(taken: Pick<Sample, 'model' | 'records' | 'takenAt' | 'keys'>, model: string, records: number): boolean {
  const age = Date.now() - taken.takenAt;
  const grown = records > taken.records && records * 10 >= taken.records * 11;
  return taken.model !== model || grown || age >= MAX_AGE_MS || (taken.keys.length < SAMPLE_BOOKS && age >= SHORT_SAMPLE_AGE_MS);
}

function isSaved(value: unknown): value is SavedCommonness {
  const saved = value as Partial<SavedCommonness> | null | undefined;
  return (
    saved?.version === COMMONNESS_VERSION &&
    typeof saved.model === 'string' &&
    Number.isFinite(saved.records) &&
    Number.isFinite(saved.takenAt) &&
    Array.isArray(saved.keys)
  );
}
