import { chunk } from '../../../common/utils/batch.utils';
import type { FeelService } from '../feel/feel.service';
import type { BookRecord } from '../pipeline/book-record';
import type { LikedWork } from '../pipeline/liked-work';
import { knownAnswers, type ReaderAnswers } from '../pipeline/reader-answers';
import type { ReadingRow } from '../pipeline/seed-selection';
import { verdictOf } from '../pipeline/taste-pool';
import { authorToken, workKey } from '../pipeline/work-identity';
import type { BookVectors, BookVectorsService } from '../tastes/book-vectors.service';
import { SAME_PHRASE } from '../tastes/phrase-commonness';
import { sameSeries } from '../tastes/taste-books';
import { Turns } from '../tastes/turns';
import { dot } from '../tastes/vector-math';
import { namedPhrases, type ReviewEvidence } from './review-fit';

// Two independent sources keep one series or author's habits from looking like the reader's preference.
const MIN_REVIEW_SOURCES = 2;
// The reader-answer prompt describes 0.6 as clearly present.
const HIGH_ANSWER = 0.6;
// Add two points per independent mention starting at the minimum, with at most six to keep taste fit dominant.
const REVIEW_BONUS_STEP = 2;
const MAX_REVIEW_BONUS = 6;
// Read shared records and their vectors in bounded pages when finding confirmed phrases.
const REVIEW_BOOK_PAGE = 100;
// Check the event-loop budget between blocks of cosine comparisons.
const COMPARISONS_PER_TURN_CHECK = 128;

type ReviewedBook = Pick<ReadingRow, 'title' | 'authors' | 'seriesName'> & { key: string; authorKeys: Set<string> };

class Support {
  private readonly votes: ReviewedBook[] = [];
  private independent = false;

  add(book: ReviewedBook): void {
    if (this.points === MAX_REVIEW_BONUS || this.votes.some((other) => other.key === book.key || sameSeries(other, book))) return;
    if (
      book.authorKeys.size &&
      this.votes.some(({ authorKeys }) => authorKeys.size && ![...authorKeys].some((author) => book.authorKeys.has(author)))
    ) {
      this.independent = true;
    }
    this.votes.push(book);
  }

  get points(): number {
    return this.independent ? Math.min(MAX_REVIEW_BONUS, (this.votes.length - MIN_REVIEW_SOURCES + 1) * REVIEW_BONUS_STEP) : 0;
  }
}

function highAnswers(answers?: ReaderAnswers): number[] {
  return knownAnswers(answers).flatMap((answer, index) => (answer && answer.value >= HIGH_ANSWER ? [index] : []));
}

function alike(a: Float32Array, b: Float32Array): boolean {
  // Stored vectors are unit length, so the dot product is cosine.
  return a.length === b.length && dot(a, b) >= SAME_PHRASE;
}

export class ReviewBonus {
  constructor(
    private readonly phrases: readonly { vector: Float32Array; points: number }[],
    private readonly answers: ReadonlyMap<number, number>,
  ) {}

  get needsVectors(): boolean {
    return this.phrases.length > 0;
  }

  score(record: BookRecord, vectors?: BookVectors): number {
    const answerPoints = Math.max(0, ...highAnswers(record.answers).map((index) => this.answers.get(index) ?? 0));
    const phrase =
      vectors && this.phrases.find(({ vector, points }) => points > answerPoints && vectors.appeal.some((other) => alike(vector, other)));
    return phrase ? phrase.points : answerPoints;
  }
}

export async function reviewBonus(
  reviews: ReviewEvidence,
  rows: readonly ReadingRow[],
  likes: readonly LikedWork[],
  feel: Pick<FeelService, 'recordsStrict'>,
  vectors: Pick<BookVectorsService, 'load'>,
): Promise<ReviewBonus | undefined> {
  const liked = new Set(likes.map(workKey));
  const books = rows.flatMap((row) => {
    const verdict = verdictOf(row);
    const key = workKey(row);
    if (!(verdict === null ? liked.has(key) : verdict > 0)) return [];
    const review = reviews.of(row, row.bookId);
    return review ? [{ row, key, review }] : [];
  });
  if (books.length < MIN_REVIEW_SOURCES) return undefined;

  const phrases = new Map<string, { vector: Float32Array; reviews: Set<ReviewedBook> }>();
  const answers = new Map<number, Support>();
  const turns = new Turns();
  for (const page of chunk(books, REVIEW_BOOK_PAGE)) {
    const confirmed = page.filter(({ review }) => review.confirmed.length);
    const records = confirmed.length ? await feel.recordsStrict(confirmed.map(({ row }) => row)) : new Map<string, BookRecord>();
    const asked = confirmed.flatMap(({ row, key }) => {
      const record = records.get(key);
      return record ? [{ work: row, seriesName: row.seriesName, record }] : [];
    });
    const shared = asked.length ? await vectors.load(asked) : new Map<string, BookVectors>();
    for (const { row, key, review } of page) {
      const book = {
        title: row.title,
        authors: row.authors,
        seriesName: row.seriesName,
        key,
        authorKeys: new Set(row.authors.map(authorToken).filter(Boolean)),
      };
      for (const index of highAnswers({ moods: review.moods, characters: review.characters, suits: null })) {
        const support = answers.get(index) ?? new Support();
        support.add(book);
        answers.set(index, support);
      }
      const own = shared.get(key);
      const named = namedPhrases(review).map(({ vector }) => vector);
      const confirmed =
        records.get(key)?.appeal.flatMap(({ text }, i) => (review.confirmed.includes(text) && own?.appeal[i] ? [own.appeal[i]] : [])) ?? [];
      for (const vector of [...named, ...confirmed]) {
        const key = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64');
        const phrase = phrases.get(key) ?? { vector, reviews: new Set<ReviewedBook>() };
        phrase.reviews.add(book);
        phrases.set(key, phrase);
      }
    }
  }
  const unique = [...phrases.values()].sort((a, b) => b.reviews.size - a.reviews.size);
  const repeatedPhrases: { vector: Float32Array; points: number }[] = [];
  for (const phrase of unique) {
    const support = new Support();
    for (const book of phrase.reviews) support.add(book);
    for (const [index, other] of unique.entries()) {
      if (support.points === MAX_REVIEW_BONUS) break;
      if (other !== phrase && alike(phrase.vector, other.vector)) {
        for (const book of other.reviews) support.add(book);
      }
      if (index % COMPARISONS_PER_TURN_CHECK === 0) await turns.yield();
    }
    if (support.points) repeatedPhrases.push({ vector: phrase.vector, points: support.points });
  }
  repeatedPhrases.sort((a, b) => b.points - a.points);
  const repeatedAnswers = new Map([...answers].flatMap(([key, support]) => (support.points ? [[key, support.points] as const] : [])));
  return repeatedPhrases.length || repeatedAnswers.size ? new ReviewBonus(repeatedPhrases, repeatedAnswers) : undefined;
}
