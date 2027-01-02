import { isDeepStrictEqual } from 'node:util';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { queryFailureReason } from '../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { AiSlotChoice } from '../../ai/ai-client.types';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DiscoverOpinionsService, opinionKey } from '../opinions/discover-opinions.service';
import { opinionBook, type OpinionBook } from '../opinions/opinion-sources';
import { mergeTags, RECORD_VERSION, type BookRecord } from '../pipeline/book-record';
import { FEEL_AXES, FEEL_PROFILES, FEEL_VERSION, confirmFeel, underAiLead, type FeelProfile } from '../pipeline/feel';
import type { ReaderAnswers } from '../pipeline/reader-answers';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { DiscoverSourceError } from '../providers/discover-source';
import { TasteSettingsService } from '../tastes/taste-settings.service';
import { FeelAiService, isAiOutage, isBudgetSpent, utcDay, type FeelBook, type FeelRead } from './feel-ai.service';
import { HardcoverFeelClient, type HardcoverFeelAnswer, type HardcoverRating } from './hardcover-feel.client';
import { REFUSED_REST_MS, hardcoverFailure } from './hardcover-rest';
import { HARDCOVER_DUE, HARDCOVER_REVIEWS, RECORD_SOURCES, type DueReviews, type RecordSource, type SavedReviews } from './reader-reviews';
import { RecordSourcesService } from './record-sources.service';
import { recordText, reviewsRead, type RecordText } from './record-text';

const SETTINGS = 'settings';
const RANKING_KEY = 'ranking';
const QUEUE = 'queue';
const QUEUE_KEY = 'next';
/** Books whose record only lacks the reader's answers, taken once nothing else is due. */
const ANSWERS_KEY = 'answers';
const MAX_QUEUED = 1_000;
const FIRST_REVIEWS_RETRY_MS = 60 * 60_000;
/** Breakdowns over one book after the first, each with an answer for another before it, that count as its own failure. */
const DOWNS_OF_ITS_OWN = 4;
const LONGEST_REVIEWS_RETRY_MS = 7 * 24 * 60 * 60_000;
const QUEUE_PROBE_SIZE = 32;
const LEASE = 'lease';
/** Builds and the warm-up both rewrite the queue row, so each holds this lease for its read and write. */
const QUEUE_LEASE_MS = 30_000;
const QUEUE_LEASE_TRIES = 5;
const QUEUE_LEASE_WAIT_MS = 200;
/** A book whose profile came out empty is tried again after this long. */
const EMPTY_RETRY_MS = 30 * 24 * 60 * 60 * 1000;
/** A book the AI had no text for is offered to it again after this long, once reviews may have been saved. */
const NO_TEXT_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
export const BLURB_RECORD_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const FAILED_RECORD_RETRY_MS = 24 * 60 * 60 * 1000;
/** New text rewrites a record at most this often. */
const MORE_TEXT_REWRITE_MS = 24 * 60 * 60 * 1000;
/** After the AI was down or refused its key, so each book does not spend one of the day's calls on the same failure. */
const AI_REST_MS = 60 * 60 * 1000;
const OWN_SOURCES = 'own-sources';
/** Review fetches the feel fill may make a day for readers' own books: the Guardian key's 500, less the warm-up's 150 and 50 left for lists and readers. */
export const OWN_SOURCES_DAILY_CAP = 300;
/** How long own-book fetches rest after one fails: the Guardian client's own pause after a refused request. */
export const OWN_SOURCES_REST_MS = 60 * 60_000;

export interface QueuedFeelBook extends FeelBook {
  audibleId: string | null;
  /** One of a reader's own books: it goes first, and its reviews are fetched before the AI reads it. */
  own?: true;
  /** An award or list book to compare with readers' tastes: its Audible reviews are fetched before the AI reads it. */
  candidate?: true;
  goodreadsId?: string;
  /** Queued while the new engine was on: not read while it is off. */
  queuedWhileOn?: true;
}

/**
 * Why the AI has not read a saved profile yet: 'off', the AI is off; 'cap', today's calls or the month's budget are spent
 * or the book's reviews could not be fetched now; 'text', there is no text to read.
 */
export type AiPending = 'off' | 'cap' | 'text';

export interface SavedFeel {
  profile: FeelProfile | null;
  savedAt: number;
  /** Hardcover was asked: false when it was off or had no key, so a later fill may try it. */
  hardcoverAsked: boolean;
  /** Hardcover's reader rating: null when it has none, absent when not yet asked. */
  rating?: HardcoverRating | null;
  /** Set when the AI did not read the book, so the profile is filled again once it can. */
  aiPending?: AiPending;
  /** Absent: never written. Null: the AI gave none. */
  record?: BookRecord | null;
  /** When the record was last written or checked (ms). */
  recordAt?: number;
  /** When a candidate's Audible reviews were last asked for (ms), whether or not that worked. */
  listenersAt?: number;
  /** Audible reviews were fetched that the record was not written from yet. */
  newReviews?: true;
  /** What Hardcover answered while the AI could not read the book, so that it is not asked again once it can. */
  hardcover?: { feel: FeelProfile | null; tags: string[] };
}

/** What the fill did since it was last asked, for the candidate pass's log line. */
export interface FeelProgress {
  hardcover: number;
  records: number;
  answers: number;
}

export interface FeelFill {
  hardcoverAsked: boolean;
  aiCalled: boolean;
  aiPending: AiPending | null;
  profile: FeelProfile | null;
}

type AiOutcome = { kind: AiPending | 'blurb' } | ({ kind: 'read'; from: RecordSource[] } & FeelRead);

/** Feel profiles of books, the same for every reader, saved once per work. */
export class FeelReadError extends Error {
  override readonly name = 'FeelReadError';

  constructor(cause: unknown) {
    super(queryFailureReason(cause) ?? (cause instanceof Error ? cause.message : String(cause)), { cause });
  }
}

@Injectable()
export class FeelService {
  private readonly logger = new Logger(FeelService.name);
  /** Until when each book is left alone. */
  private readonly pausedRecords = new Map<string, number>();
  private readonly pausedAnswers = new Map<string, number>();
  private aiRestUntil = 0;
  /** The last book Hardcover could not be asked about: a second time in a row it is set aside. */
  private hardcoverFailed: string | null = null;
  /** Books whose own Hardcover request failed once: they are asked about once more, behind the others. */
  private readonly hardcoverRetried = new Set<string>();
  private listenersRestUntil = 0;
  private progress: FeelProgress = { hardcover: 0, records: 0, answers: 0 };
  private ownSourcesRestUntil = 0;

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly hardcover: HardcoverFeelClient,
    private readonly ai: FeelAiService,
    private readonly opinions: DiscoverOpinionsService,
    private readonly recordSources: RecordSourcesService,
    @Inject(TasteSettingsService) private readonly tastes: Pick<TasteSettingsService, 'matchModel'>,
  ) {}

  /** Records and answers only serve ranking by taste, so none is paid for until a matching model is chosen. */
  async matching(): Promise<boolean> {
    return (await this.tastes.matchModel().catch(() => null)) !== null;
  }

  /** For what only a switched-off engine may replace: a failed read is not off. */
  async switchedOff(): Promise<boolean> {
    return this.tastes.matchModel().then(
      (model) => model === null,
      () => false,
    );
  }

  /** Whether picks are ranked by feel. Off until the replay test has picked the weights. */
  async rankingEnabled(): Promise<boolean> {
    const saved = await this.cache.get<{ enabled?: boolean }>('feel', SETTINGS, RANKING_KEY).catch(() => undefined);
    return saved?.enabled === true;
  }

  async setRankingEnabled(enabled: boolean): Promise<void> {
    await this.cache.set('feel', SETTINGS, RANKING_KEY, { enabled });
  }

  /** Saved profiles by work key. Books with none are absent; a failed read gives an empty map, never an error. */
  async profiles(works: WorkRef[]): Promise<Map<string, FeelProfile>> {
    const startedAt = Date.now();
    try {
      return await this.profilesStrict(works);
    } catch (error) {
      this.logFailure('discover.feel_read', `works=${new Set(works.map(workKey)).size}`, startedAt, error, 'Could not read feel profiles');
      return new Map();
    }
  }

  /** For what would replace a saved taste page: a failed read is a FeelReadError. */
  async profilesStrict(works: WorkRef[]): Promise<Map<string, FeelProfile>> {
    const found = new Map<string, FeelProfile>();
    for (const [key, saved] of await this.savedStrict(works)) {
      if (saved.profile && saved.profile.version === FEEL_VERSION) found.set(key, underAiLead(saved.profile));
    }
    return found;
  }

  /** Saved Hardcover reader ratings by work key. Books without one are absent; a failed read gives an empty map. */
  async ratings(works: WorkRef[]): Promise<Map<string, HardcoverRating>> {
    const keys = [...new Set(works.map(workKey))];
    const found = new Map<string, HardcoverRating>();
    if (!keys.length) return found;
    const startedAt = Date.now();
    try {
      for (const [key, saved] of await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, keys)) if (saved.rating) found.set(key, saved.rating);
    } catch (error) {
      this.logFailure('discover.feel_read', `works=${keys.length} ratings=true`, startedAt, error, 'Could not read reader ratings');
    }
    return found;
  }

  /** Saved records of the current version, by work key; a failed read gives an empty map. */
  async records(works: WorkRef[]): Promise<Map<string, BookRecord>> {
    const startedAt = Date.now();
    try {
      return await this.recordsStrict(works);
    } catch (error) {
      this.logFailure(
        'discover.feel_read',
        `works=${new Set(works.map(workKey)).size} records=true`,
        startedAt,
        error,
        'Could not read book records',
      );
      return new Map();
    }
  }

  async recordsStrict(works: WorkRef[]): Promise<Map<string, BookRecord>> {
    const found = new Map<string, BookRecord>();
    for (const [key, saved] of await this.savedStrict(works)) {
      if (saved.record?.version === RECORD_VERSION) found.set(key, saved.record);
    }
    return found;
  }

  private async savedStrict(works: WorkRef[]): Promise<Map<string, SavedFeel>> {
    const keys = [...new Set(works.map(workKey))];
    if (!keys.length) return new Map();
    try {
      return await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, keys);
    } catch (error) {
      throw new FeelReadError(error);
    }
  }

  /** Work keys of those without a record to compare, never given one or known by a blurb whose reviews may be asked for again. */
  async candidatesDue(works: WorkRef[], now = Date.now()): Promise<Set<string>> {
    const keys = [...new Set(works.map(workKey))];
    const saved = keys.length ? await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, keys) : new Map<string, SavedFeel>();
    return new Set(
      keys.filter((key) => {
        const entry = saved.get(key);
        const record = currentRecord(entry);
        return !record || (record.known === 'blurb' && now - (entry?.listenersAt ?? 0) >= EMPTY_RETRY_MS);
      }),
    );
  }

  /**
   * Queues due books: the reader's own books first, then own books already waiting, then books due for more than a
   * record, then books due only for one, then the rest of what was queued before. Each group keeps its order. A work
   * offered twice keeps its first place, so a waiting own book is not replaced by the same work offered as a pick.
   * With `last`, books only take room left behind all that wait, and with `behindOwn` behind the own books that do. Those whose record only lacks the reader's answers wait
   * apart, for `nextUnanswered`. Returns how many of these books are due, without those.
   */
  async queue(books: QueuedFeelBook[], { last = false, behindOwn = false } = {}): Promise<number> {
    if (!books.length) return 0;
    const startedAt = Date.now();
    try {
      const saved = await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, books.map(workKey));
      const ratingsOn = await this.ratingsOn();
      const aiReady = await this.aiReady();
      const matching = await this.matching();
      const now = Date.now();
      const offeredBooks: QueuedFeelBook[] = matching ? books.map((book) => ({ ...book, queuedWhileOn: true })) : books;
      const moreText = aiReady && matching ? await this.withNewText(books, saved, now) : undefined;
      const ownDue: QueuedFeelBook[] = [];
      const otherDue: QueuedFeelBook[] = [];
      const recordOnly: QueuedFeelBook[] = [];
      const unanswered: QueuedFeelBook[] = [];
      for (const book of offeredBooks) {
        const key = workKey(book);
        const due = isDue(saved.get(key), now, ratingsOn, aiReady, this.recordPaused(key, now), book.own && moreText?.has(key));
        if (!due || (due === 'record' && !matching)) {
          if (matching && this.answersDue(key, saved.get(key), now)) unanswered.push(book);
          continue;
        }
        if (book.own) ownDue.push(book);
        else if (due === 'other') otherDue.push(book);
        else recordOnly.push(book);
      }
      const dueCount = ownDue.length + otherDue.length + recordOnly.length;
      if (!dueCount && !unanswered.length) return 0;
      const queued = await this.withQueueLease(QUEUE_LEASE_TRIES, async () => {
        if (unanswered.length) await this.addUnanswered(unanswered);
        if (!dueCount) return 0;
        const previous = (await this.cache.get<QueuedFeelBook[]>('feel', QUEUE, QUEUE_KEY)) ?? [];
        const seen = new Set<string>();
        const offered = [...otherDue, ...recordOnly];
        const waitingOwn = previous.filter(({ own }) => own);
        const own = behindOwn ? [...waitingOwn, ...ownDue] : [...ownDue, ...waitingOwn];
        const ordered = last ? [...previous, ...ownDue, ...offered] : [...own, ...offered, ...previous];
        const candidates = new Set(matching ? ordered.filter(({ candidate }) => candidate).map(workKey) : []);
        // While off, the same work as a build offers it takes the place of one queued while on, which would not be read.
        const readable = new Map(
          (matching ? [] : [...offeredBooks, ...previous].filter(({ queuedWhileOn }) => !queuedWhileOn))
            .reverse()
            .map((book) => [workKey(book), book]),
        );
        const next = ordered.flatMap((book): QueuedFeelBook[] => {
          const key = workKey(book);
          if (seen.has(key)) return [];
          seen.add(key);
          const kept = book.queuedWhileOn ? (readable.get(key) ?? book) : book;
          return [candidates.has(key) && !kept.own ? { ...kept, candidate: true } : kept];
        });
        // While off, what cannot be read waits at the back, so that it takes no room from what can.
        const inTurn = matching ? next : [...next.filter((book) => !book.queuedWhileOn), ...next.filter((book) => book.queuedWhileOn)];
        await this.cache.set('feel', QUEUE, QUEUE_KEY, inTurn.slice(0, MAX_QUEUED));
        return dueCount;
      });
      if (queued === undefined) {
        this.logger.warn(
          `[discover.feel_queue] [fail] books=${books.length} durationMs=${Date.now() - startedAt} errorClass=LeaseHeld error="queue busy" - Could not queue books for feel profiles`,
        );
        return 0;
      }
      return queued;
    } catch (error) {
      this.logFailure('discover.feel_queue', `books=${books.length}`, startedAt, error, 'Could not queue books for feel profiles');
      return 0;
    }
  }

  /**
   * Takes the next due book and its saved profile, or null when none is due, a build holds the queue or the AI rests
   * after an outage. A book taken or dropped comes back with its reader's next build or a later candidate pass. Own books
   * whose reviews cannot be fetched now are held at the front, and so are those that need Hardcover while it rests.
   */
  async next(): Promise<{ book: QueuedFeelBook; saved: SavedFeel | null } | null> {
    if (this.aiResting()) return null;
    const taken = await this.withQueueLease(1, async () => {
      const queued = (await this.cache.get<QueuedFeelBook[]>('feel', QUEUE, QUEUE_KEY)) ?? [];
      if (!queued.length) return null;
      const ratingsOn = await this.ratingsOn();
      const aiReady = await this.aiReady();
      const matching = await this.matching();
      const hardcoverRests = ratingsOn && (await this.hardcover.restingUntil()) > 0;
      const held: QueuedFeelBook[] = [];
      let sourcesLeft: boolean | undefined;
      for (let start = 0; start < queued.length; start += QUEUE_PROBE_SIZE) {
        const probed = queued.slice(start, start + QUEUE_PROBE_SIZE);
        const keys = probed.map(workKey);
        const saved = await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, keys);
        const now = Date.now();
        const moreText = aiReady && matching ? await this.withNewText(probed, saved, now) : undefined;
        for (const [index, key] of keys.entries()) {
          const book = probed[index];
          const selected = start + index;
          if (book.queuedWhileOn && !matching) {
            held.push(book);
            continue;
          }
          const due = isDue(saved.get(key), now, ratingsOn, aiReady, this.recordPaused(key, now), book.own && moreText?.has(key));
          if (due === null || (due === 'record' && !matching)) continue;
          if (hardcoverRests && needsHardcover(saved.get(key))) {
            held.push(book);
            continue;
          }
          if (book.own && matching) {
            sourcesLeft ??= await this.ownSourcesLeft(now);
            if (!sourcesLeft) {
              held.push(book);
              continue;
            }
          }
          await this.cache.set('feel', QUEUE, QUEUE_KEY, [...held, ...queued.slice(selected + 1)]);
          return { book, saved: saved.get(key) ?? null };
        }
      }
      if (held.length !== queued.length) await this.cache.set('feel', QUEUE, QUEUE_KEY, held);
      return null;
    });
    return taken ?? null;
  }

  /** Queues those whose record only lacks the reader's answers, behind the books that wait for them already. Returns how many. */
  async queueAnswers(books: QueuedFeelBook[]): Promise<number> {
    if (!books.length || !(await this.matching())) return 0;
    const saved = await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, books.map(workKey));
    const now = Date.now();
    const unanswered = books.filter((book) => this.answersDue(workKey(book), saved.get(workKey(book)), now));
    if (!unanswered.length) return 0;
    const queued = await this.withQueueLease(QUEUE_LEASE_TRIES, async () => {
      await this.addUnanswered(unanswered);
      return unanswered.length;
    });
    return queued ?? 0;
  }

  /** Takes the next book whose record only lacks the reader's answers. Null when none waits or the AI cannot be asked now. */
  async nextUnanswered(): Promise<QueuedFeelBook | null> {
    if (!(await this.matching()) || !(await this.aiReady())) return null;
    const taken = await this.withQueueLease(1, async () => {
      const waiting = (await this.cache.get<QueuedFeelBook[]>('feel', QUEUE, ANSWERS_KEY)) ?? [];
      if (!waiting.length) return null;
      for (let start = 0; start < waiting.length; start += QUEUE_PROBE_SIZE) {
        const keys = waiting.slice(start, start + QUEUE_PROBE_SIZE).map(workKey);
        const saved = await this.cache.getMany<SavedFeel>('feel', FEEL_PROFILES, keys);
        const now = Date.now();
        const index = keys.findIndex((key) => this.answersDue(key, saved.get(key), now));
        if (index < 0) continue;
        await this.cache.set('feel', QUEUE, ANSWERS_KEY, waiting.slice(start + index + 1));
        return waiting[start + index];
      }
      await this.cache.set('feel', QUEUE, ANSWERS_KEY, []);
      return null;
    });
    return taken ?? null;
  }

  /**
   * Asks for the reviews of the book that has waited longest for them. False when none is due or Hardcover rests. The book
   * waits until Hardcover has answered for it: a refusal, throttle or outage puts it behind the others, and a failure of
   * its own, which is logged too, puts it off for longer each time. Throws when the waiting books cannot be read or written.
   */
  async fillNextReviews(): Promise<boolean> {
    const apiKey = await this.hardcover.apiKey();
    if (!apiKey || (await this.hardcover.reviewsRestingUntil(apiKey))) return false;
    const due = await this.cache.nextDue<DueReviews>('feel', HARDCOVER_DUE, new Date());
    if (!due) return false;
    const { key, value } = due;
    // They differ once the title rules have changed since the row was written.
    const current = workKey(value.book);
    const startedAt = Date.now();
    try {
      const answer = await this.hardcover.reviewsForOpen(value.book, apiKey, value.id);
      if (answer === undefined) return false;
      const reviews = answer ?? (await this.cache.get<SavedReviews>('feel', HARDCOVER_REVIEWS, current))?.reviews ?? [];
      if (!(await this.recordSources.saveHardcover(value.book, reviews))) throw namedError('ReviewsNotSaved', 'Hardcover reviews could not be saved');
      if (key !== current) await this.cache.removeDue('feel', HARDCOVER_DUE, key);
    } catch (error) {
      this.logFailure(
        'discover.reviews_fill',
        `key="${sanitizeLogValue(key)}"`,
        startedAt,
        error,
        "Could not fetch a waiting book's Hardcover reviews",
      );
      const { row, at } = putOffReviews(value, error, this.hardcover.reviewsAnsweredAt);
      for (const waiting of new Set([key, current])) await this.cache.putOffDue('feel', HARDCOVER_DUE, waiting, row, new Date(at));
    }
    return true;
  }

  /**
   * Adds the reader's answers to a saved record, from saved text only, and changes nothing else in it. True when the AI
   * was asked. A failure, or a book with no text, waits as a failed record does.
   */
  async fillAnswers(book: QueuedFeelBook): Promise<boolean> {
    const key = workKey(book);
    const record = currentRecord(await this.cache.get<SavedFeel>('feel', FEEL_PROFILES, key));
    const choice = this.aiResting() ? null : await this.ai.serverChoice();
    if (!lacksAnswers(record) || !choice) return false;
    const { text } = await this.text(book, true);
    if (!text.publisher && reviewsRead(text) === 0) {
      pauseFor(this.pausedAnswers, key, Date.now());
      return false;
    }
    if (!(await this.matching()) || !(await this.ai.charge())) return false;
    let answers: ReaderAnswers;
    try {
      answers = await this.ai.answers(book, text, record.tags, choice);
    } catch (error) {
      if (isBudgetSpent(error)) return false;
      if (isAiOutage(error)) this.aiRestUntil = Date.now() + AI_REST_MS;
      else pauseFor(this.pausedAnswers, key, Date.now());
      throw error;
    }
    this.progress.answers++;
    // Another process may have written the record again meanwhile: its answers would be of other text.
    const latest = await this.cache.get<SavedFeel>('feel', FEEL_PROFILES, key);
    if (latest?.record && isDeepStrictEqual(latest.record, record)) {
      await this.cache.set('feel', FEEL_PROFILES, key, { ...latest, record: { ...latest.record, answers } });
    }
    return true;
  }

  /** Never throws: without its answers the record is whole, and the answers fill asks for them later. */
  private async answerNewRecord(book: QueuedFeelBook): Promise<void> {
    const startedAt = Date.now();
    try {
      await this.fillAnswers(book);
    } catch (error) {
      this.logFailure('discover.answers_fill', `key="${sanitizeLogValue(workKey(book))}"`, startedAt, error, 'Record saved without its answers');
    }
  }

  private answersDue(key: string, saved: SavedFeel | undefined, now: number): boolean {
    return lacksAnswers(currentRecord(saved)) && !isPaused(this.pausedAnswers, key, now);
  }

  /** Readers' own books first, those just offered before those that wait. The caller holds the queue lease. */
  private async addUnanswered(books: QueuedFeelBook[]): Promise<void> {
    const waiting = (await this.cache.get<QueuedFeelBook[]>('feel', QUEUE, ANSWERS_KEY)) ?? [];
    const ordered = [...books.filter(({ own }) => own), ...waiting.filter(({ own }) => own), ...waiting, ...books];
    const byKey = new Map<string, QueuedFeelBook>();
    for (const book of ordered) if (!byKey.has(workKey(book))) byKey.set(workKey(book), book);
    await this.cache.set('feel', QUEUE, ANSWERS_KEY, [...byKey.values()].slice(0, MAX_QUEUED));
  }

  /**
   * Reads Hardcover moods, asks the AI to read the book when `withAi` and today's calls allow, and saves the result. A
   * profile the AI did not read is marked `aiPending`, so it is filled again once the AI can read it. A queued book's
   * saved profile can be supplied from the due check, with null meaning it was checked and is missing. A record it wrote
   * is saved first, then given the reader's answers by a second call.
   */
  async fill(book: QueuedFeelBook, withAi: boolean, checked?: SavedFeel | null): Promise<FeelFill> {
    const key = workKey(book);
    const apiKey = await this.hardcover.apiKey();
    const before = checked === undefined ? await this.cache.get<SavedFeel>('feel', FEEL_PROFILES, key).catch(() => undefined) : checked;
    const now = Date.now();
    const known = before && !profileDue(before, now) ? before : undefined;
    const choice = withAi && !this.aiResting() ? await this.ai.serverChoice() : null;
    const matching = await this.matching();
    const checksId = matching && !!choice && !!known && (await this.awaitingIdCheck([book], new Map([[key, known]]), now)).has(key);
    const current = checksId ? await this.withOwnReviews(book, known, now) : known;
    const rewrite =
      matching && choice && current && (recordDue(current, now) || (await this.withMoreText([book], new Map([[key, current]]), now)).has(key));
    if (checksId && current && !rewrite && isDue(current, now, apiKey !== null, true, false) === null) {
      return { hardcoverAsked: false, aiCalled: false, aiPending: null, profile: current.profile };
    }
    const refill = rewrite ? current : undefined;
    const read = current?.profile && !current.aiPending ? current : undefined;
    // A profile Hardcover and the AI both read, saved before ratings were kept, only needs its rating: one search.
    if (!refill && apiKey && current?.hardcoverAsked && !current.aiPending && current.rating === undefined) {
      const answer = await this.askHardcover(book, apiKey, { withTags: false });
      await this.cache.set('feel', FEEL_PROFILES, key, { ...current, rating: answer?.rating ?? null });
      return { hardcoverAsked: true, aiCalled: false, aiPending: null, profile: current.profile };
    }
    const savedAnswer = answerKept(current);
    const answer = apiKey ? (savedAnswer ?? (await this.askHardcover(book, apiKey, { withReviews: matching }))) : undefined;
    if (answer?.reviews) await this.recordSources.saveHardcover(book, answer.reviews);
    // Before the profile is saved, which makes the book no longer due: a stop between the two then loses nothing.
    if (answer?.reviewsDue) await this.cache.addDue('feel', HARDCOVER_DUE, key, dueReviews(book, answer.reviewsDue), new Date(now));
    if (answer === null) await this.cache.removeDue('feel', HARDCOVER_DUE, key);
    const hardcoverAsked = apiKey !== null;

    // The AI reads every axis itself: Hardcover's moods only confirm what it reads. A profile the AI read while
    // Hardcover was off holds that read unchanged, so only the moods are new.
    const reusedProfile = !refill && read?.hardcoverAsked === false ? read.profile : null;
    const asksListeners = matching && !!book.candidate && !!choice && !reusedProfile;
    const refused = asksListeners && !(await this.askListeners(book, now));
    const listenersAt = asksListeners && !refused ? now : before?.listenersAt;
    const outcome = reusedProfile ? undefined : await this.readWithAi(book, choice, refill, answer, refused, matching);

    const aiCalled = outcome?.kind === 'read';
    const aiPending = outcome && outcome.kind !== 'read' && outcome.kind !== 'blurb' ? outcome.kind : null;
    const kept = outcome?.kind === 'blurb' ? refill : outcome && (!aiCalled || refill) ? read : undefined;
    const saved: SavedFeel = kept
      ? withHardcover(kept, answer, now)
      : aiPending && !hardcoverAsked && current
        ? // Neither source was asked, so what Hardcover gave earlier stays.
          { ...current, savedAt: Date.now(), aiPending }
        : {
            profile: confirmedProfile(aiCalled ? outcome.profile : (reusedProfile ?? undefined), answer?.feel),
            savedAt: Date.now(),
            hardcoverAsked,
            ...(apiKey ? { rating: answer?.rating ?? before?.rating ?? null } : {}),
            ...(aiPending ? { aiPending, ...keptAnswer(answer) } : {}),
            ...(before?.record !== undefined ? { record: before.record } : {}),
            ...(before?.recordAt !== undefined ? { recordAt: before.recordAt } : {}),
          };
    await this.cache.set('feel', FEEL_PROFILES, key, {
      ...saved,
      // While off, a book without text says nothing about a record that was never asked for.
      ...(matching || outcome?.kind === 'read' ? recordUpdate(outcome, kept ?? before, now) : {}),
      ...(listenersAt === undefined ? {} : { listenersAt }),
    });
    if (outcome?.kind === 'read' && outcome.record) {
      this.progress.records++;
      if (matching) await this.answerNewRecord(book);
    }
    return { hardcoverAsked, aiCalled, aiPending, profile: saved.profile };
  }

  private async readWithAi(
    book: QueuedFeelBook,
    choice: AiSlotChoice | null,
    refill: SavedFeel | undefined,
    answer: HardcoverFeelAnswer | null | undefined,
    listenersRefused: boolean,
    matching: boolean,
  ): Promise<AiOutcome> {
    if (choice && matching && book.own && (await this.ownSources(book, Date.now())) === 'wait') return { kind: 'cap' };
    if (!choice) return { kind: 'off' };
    const { text, genres } = await this.text(book, matching);
    const reviewCount = reviewsRead(text);
    if (refill && !refill.aiPending && currentRecord(refill)?.known === 'blurb' && reviewCount === 0) return { kind: 'blurb' };
    if (listenersRefused && reviewCount === 0) {
      // Read now, it would be known by its blurb for a month.
      pauseFor(this.pausedRecords, workKey(book), Date.now(), this.listenersRestUntil - Date.now());
      return { kind: 'cap' };
    }
    if (!text.publisher && reviewCount === 0) return { kind: 'text' };
    // Switched off while the reviews were gathered.
    if (matching && !(await this.matching())) return { kind: 'off' };
    if (!(await this.ai.charge())) return { kind: 'cap' };

    try {
      const read = await this.ai.profile(book, text, mergeTags(answer?.tags ?? [], genres, book.genres), {}, choice, matching);
      return { kind: 'read', from: text.from, ...read };
    } catch (error) {
      if (isBudgetSpent(error)) return { kind: 'cap' };
      const now = Date.now();
      if (isAiOutage(error)) this.aiRestUntil = now + AI_REST_MS;
      else this.pauseRecord(workKey(book), now);
      throw error;
    }
  }

  /**
   * Asks Hardcover. A book that got no whole answer goes behind the others that wait and is asked about again: once for a
   * failure of its own, each time after a refusal or throttle. One that fails again, or is twice in a row the one
   * Hardcover is down for, is set aside for a day. Reviews that could not be read wait by themselves.
   */
  private async askHardcover(
    book: QueuedFeelBook,
    apiKey: string,
    { withTags = true, withReviews = true } = {},
  ): Promise<HardcoverFeelAnswer | null> {
    const key = workKey(book);
    try {
      const answer = await (!withTags
        ? this.hardcover.feel(book, apiKey, false)
        : withReviews
          ? this.hardcover.feel(book, apiKey)
          : this.hardcover.feel(book, apiKey, true, false));
      this.hardcoverFailed = null;
      this.hardcoverRetried.delete(key);
      this.progress.hardcover++;
      return answer;
    } catch (error) {
      const kind = hardcoverFailure(error)?.kind;
      const again = kind === 'down' ? this.hardcoverFailed !== key : kind !== undefined || !this.hardcoverRetried.delete(key);
      if (kind === undefined && again) this.retryOnce(key);
      if (kind === 'down') this.hardcoverFailed = key;
      if (again) await this.queue([book], { last: true });
      else this.pauseRecord(key, Date.now());
      throw error;
    }
  }

  private retryOnce(key: string): void {
    if (this.hardcoverRetried.size >= MAX_QUEUED) this.hardcoverRetried.clear();
    this.hardcoverRetried.add(key);
  }

  /**
   * Fetches a candidate's Audible reviews. False when Audible takes no requests now; after any other failure, which is
   * logged, the book is read from what there is.
   */
  private async askListeners(book: QueuedFeelBook, now: number): Promise<boolean> {
    if (now < this.listenersRestUntil) return false;
    try {
      await this.opinions.warmListeners(opinionReference(book));
      return true;
    } catch (error) {
      this.logFailure('discover.feel_sources', `key="${sanitizeLogValue(workKey(book))}"`, now, error, "Candidate's reviews were not fetched");
      if (!(error instanceof DiscoverSourceError) || error.scope !== 'source') return true;
      this.listenersRestUntil = Date.now() + REFUSED_REST_MS;
      return false;
    }
  }

  /**
   * Makes sure an own book's review sources are saved: 'wait' when they could not be fetched now. An old copy whose
   * refresh failed is used only when it holds reviews. Never throws.
   */
  private async ownSources(book: QueuedFeelBook, now: number): Promise<'ready' | 'wait'> {
    const reference = opinionReference(book);
    try {
      if (!(await this.ownSourcesDue(reference))) return 'ready';
      if (now < this.ownSourcesRestUntil) return 'wait';
      const asked = await this.ownSourcesAsked(now);
      if (asked >= OWN_SOURCES_DAILY_CAP) return 'wait';
      await this.cache.set('feel', OWN_SOURCES, utcDay(now), { asked: asked + 1 });
      await this.opinions.warm(reference, false);

      const sources = await this.opinions.savedSources(reference);
      if (!sources) throw namedError('SourcesNotSaved', 'fetch saved no review sources');
      if (!(await this.ownSourcesDue(reference))) return 'ready';
      this.restOwnSources(book, now, namedError('SourcesNotRefreshed', 'refresh failed, the old copy is kept'));
      return reviewsRead(recordText(book.description, sources)) > 0 ? 'ready' : 'wait';
    } catch (error) {
      this.restOwnSources(book, now, error);
      return 'wait';
    }
  }

  private async ownSourcesDue(reference: OpinionBook): Promise<boolean> {
    return (await this.opinions.savedState([reference])).get(opinionKey(reference))?.sourcesDue ?? true;
  }

  private restOwnSources(book: QueuedFeelBook, startedAt: number, error: unknown): void {
    this.ownSourcesRestUntil = Date.now() + OWN_SOURCES_REST_MS;
    this.logFailure('discover.feel_sources', `key="${sanitizeLogValue(workKey(book))}"`, startedAt, error, "Own book's reviews were not fetched");
  }

  /** Whether an own-book fetch may be made now: not resting, and today's are not all spent. A failed read says no. */
  private async ownSourcesLeft(now: number): Promise<boolean> {
    if (now < this.ownSourcesRestUntil) return false;
    return (await this.ownSourcesAsked(now).catch(() => Infinity)) < OWN_SOURCES_DAILY_CAP;
  }

  private async ownSourcesAsked(now: number): Promise<number> {
    return (await this.cache.get<{ asked: number }>('feel', OWN_SOURCES, utcDay(now)))?.asked ?? 0;
  }

  private pauseRecord(key: string, now: number): void {
    pauseFor(this.pausedRecords, key, now);
  }

  private recordPaused(key: string, now: number): boolean {
    return isPaused(this.pausedRecords, key, now);
  }

  private async withQueueLease<T>(tries: number, work: () => Promise<T>): Promise<T | undefined> {
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, QUEUE_LEASE_WAIT_MS));
      const now = Date.now();
      const until = new Date(now + QUEUE_LEASE_MS);
      if (!(await this.cache.claimLease('feel', LEASE, QUEUE, new Date(now), until))) continue;
      try {
        return await work();
      } finally {
        await this.cache.releaseLease('feel', LEASE, QUEUE, until, new Date(Date.now()));
      }
    }
    return undefined;
  }

  private aiResting(): boolean {
    return Date.now() < this.aiRestUntil;
  }

  /** Whether an admin has set the AI up for this, however much of it is spent. */
  async aiOn(): Promise<boolean> {
    return (await this.ai.serverChoice().catch(() => null)) !== null;
  }

  budgetLeft(): Promise<boolean> {
    return this.ai.budgetLeft().catch(() => false);
  }

  takeProgress(): FeelProgress {
    const { progress } = this;
    this.progress = { hardcover: 0, records: 0, answers: 0 };
    return progress;
  }

  /** After an AI call of another part was refused in a way that would repeat. */
  restAi(): void {
    this.aiRestUntil = Date.now() + AI_REST_MS;
  }

  /** Whether the AI could read a book now: a slot is set, it is not resting after an outage and neither today's calls nor the month's budget are spent. */
  async aiReady(review = false): Promise<boolean> {
    if (this.aiResting()) return false;
    const choice = await this.ai.serverChoice().catch(() => null);
    return choice !== null && (await this.ai.underCap(Date.now(), review).catch(() => false));
  }

  private async ratingsOn(): Promise<boolean> {
    return (await this.hardcover.apiKey().catch(() => null)) !== null;
  }

  /** Without `matching`, as while the new engine is off, only the blurb and the saved reviews of critics and listeners. */
  private async text(book: QueuedFeelBook, matching: boolean): Promise<{ text: RecordText; genres: string[] }> {
    if (!matching) {
      const saved = await this.opinions.savedSources(opinionReference(book)).catch(() => undefined);
      const reviews = (list: { title: string; body: string }[] = []) => list.map(({ title, body }) => `${title}\n${body}`);
      const text = {
        publisher: book.description,
        critics: (saved?.critics ?? []).map(({ excerpt }) => excerpt).filter(Boolean),
        helpful: reviews(saved?.audible?.helpful),
        critical: reviews(saved?.audible?.critical),
        threads: [],
        from: [],
      };
      return { text, genres: [] };
    }
    const sources = await this.opinions.savedSources(opinionReference(book), true).catch(() => undefined);
    const more = await this.recordSources.forBook(book);
    return { text: recordText(book.description, sources, more), genres: more.genres ?? [] };
  }

  /** Work keys of the own books here whose record can be written again from a source saved since. */
  private async withMoreText(books: QueuedFeelBook[], saved: Map<string, SavedFeel>, now: number): Promise<Set<string>> {
    const candidates = rewritable(books, saved, now);
    if (!candidates.length) return new Set();
    const found = await this.recordSources.withText(candidates);
    return new Set(
      candidates.map(workKey).filter((key) => saved.get(key)?.newReviews || lacksSource(currentRecord(saved.get(key)), found.get(key) ?? [])),
    );
  }

  /** Those whose record can be written again, and those whose Audible answer awaits its ID check and may bring text for it. */
  private async withNewText(books: QueuedFeelBook[], saved: Map<string, SavedFeel>, now: number): Promise<Set<string>> {
    const [more, checks] = await Promise.all([this.withMoreText(books, saved, now), this.awaitingIdCheck(books, saved, now)]);
    return new Set([...more, ...checks]);
  }

  private async awaitingIdCheck(books: QueuedFeelBook[], saved: Map<string, SavedFeel>, now: number): Promise<Set<string>> {
    const candidates = rewritable(books, saved, now).filter((book) => book.audibleId && !this.recordPaused(workKey(book), now));
    if (!candidates.length) return new Set();
    const startedAt = Date.now();
    try {
      const states = await this.opinions.savedState(candidates.map(opinionReference));
      return new Set(candidates.filter((book) => states.get(opinionKey(opinionReference(book)))?.idCheckDue).map(workKey));
    } catch (error) {
      this.logFailure('discover.feel_sources', `books=${candidates.length}`, startedAt, error, 'Could not read which reviews are due');
      return new Set();
    }
  }

  /** Makes the ID check of an own book's Audible answer. Text it brings is marked first, so a failed rewrite does not lose it. */
  private async withOwnReviews(book: QueuedFeelBook, saved: SavedFeel, now: number): Promise<SavedFeel> {
    const key = workKey(book);
    const outcome = await this.ownSources(book, now);
    // A failed refresh keeps the old copy without an error, and that copy can hold a critic's review.
    if (outcome === 'wait' || (await this.awaitingIdCheck([book], new Map([[key, saved]]), now)).has(key)) {
      this.pauseRecord(key, now);
      return saved;
    }
    const sources = await this.opinions.savedSources(opinionReference(book));
    if (!recordText(null, sources).from.includes('audible')) return saved;
    const marked: SavedFeel = { ...saved, newReviews: true };
    await this.cache.set('feel', FEEL_PROFILES, key, marked);
    return marked;
  }

  private logFailure(event: string, fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(`[${event}] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`);
  }
}

function pauseFor(paused: Map<string, number>, key: string, now: number, forMs = FAILED_RECORD_RETRY_MS): void {
  for (const [other, until] of paused) if (until <= now) paused.delete(other);
  paused.set(key, now + forMs);
}

function isPaused(paused: ReadonlyMap<string, number>, key: string, now: number): boolean {
  return (paused.get(key) ?? 0) > now;
}

/** Asked with its reviews while the AI could not read the book. Books without text are asked again: they wait for reviews. */
function answerKept(saved: SavedFeel | undefined): HardcoverFeelAnswer | undefined {
  if (!saved?.hardcover || !saved.aiPending || saved.aiPending === 'text') return undefined;
  const { feel, tags } = saved.hardcover;
  return { feel: feel ?? undefined, rating: saved.rating ?? null, tags };
}

function keptAnswer(answer: HardcoverFeelAnswer | null | undefined): Pick<SavedFeel, 'hardcover'> {
  // One saved before its reviews were asked for is asked again with them; those that could not be read wait by themselves.
  if (answer === undefined || (answer && !answer.reviews && !answer.reviewsDue)) return {};
  return { hardcover: { feel: answer?.feel ?? null, tags: answer?.tags ?? [] } };
}

/** Whether filling this book sends Hardcover a request. */
function needsHardcover(saved: SavedFeel | undefined): boolean {
  return !answerKept(saved);
}

/**
 * When a book whose reviews could not be read is asked for again. An outage is not its own failure, unless Hardcover keeps
 * breaking down over this book while it answers for others: each time rests the review query for every book.
 */
function putOffReviews(row: DueReviews, error: unknown, answeredAt: number): { row: DueReviews; at: number } {
  const now = Date.now();
  const kind = hardcoverFailure(error)?.kind;
  if (kind === undefined) {
    const failures = row.failures ?? 0;
    return { row: { ...row, failures: failures + 1 }, at: now + reviewsRetryMs(failures) };
  }
  if (kind !== 'down') return { row, at: now };
  const counts = row.downAt !== undefined && answeredAt > row.downAt;
  const downs = (row.downs ?? 0) + (counts ? 1 : 0);
  const own = counts && downs >= DOWNS_OF_ITS_OWN;
  return { row: { ...row, downAt: now, downs }, at: own ? now + reviewsRetryMs(downs - DOWNS_OF_ITS_OWN) : now };
}

/** 1, 4, 16 and 64 hours, then a week each time. */
function reviewsRetryMs(failures: number): number {
  return Math.min(FIRST_REVIEWS_RETRY_MS * 4 ** failures, LONGEST_REVIEWS_RETRY_MS);
}

function dueReviews({ title, authors }: WorkRef, id: number): DueReviews {
  return { book: { title, authors }, id };
}

function namedError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

function opinionReference(book: QueuedFeelBook): OpinionBook {
  return opinionBook({ title: book.title, authors: book.authors, audibleId: book.audibleId });
}

function confirmedProfile(ai: FeelProfile | undefined, hardcover: FeelProfile | undefined): FeelProfile | null {
  const profile = confirmFeel(ai, hardcover);
  return profile && FEEL_AXES.some((axis) => profile.axes[axis]) ? profile : null;
}

function withHardcover(kept: SavedFeel, answer: HardcoverFeelAnswer | null | undefined, now: number): SavedFeel {
  if (answer === undefined) return kept;
  const rating = answer?.rating ?? kept.rating ?? null;
  if (kept.hardcoverAsked) return { ...kept, rating };
  return {
    ...kept,
    profile: confirmedProfile(kept.profile ?? undefined, answer?.feel),
    savedAt: now,
    hardcoverAsked: true,
    rating,
  };
}

/** The own books here whose record may be written again: it has one, not written within a day. */
function rewritable(books: QueuedFeelBook[], saved: Map<string, SavedFeel>, now: number): QueuedFeelBook[] {
  return books.filter((book) => {
    const entry = saved.get(workKey(book));
    return book.own && currentRecord(entry) && now - (entry?.recordAt ?? 0) >= MORE_TEXT_REWRITE_MS;
  });
}

function currentRecord(saved: SavedFeel | null | undefined): BookRecord | undefined {
  const record = saved?.record;
  return record?.version === RECORD_VERSION ? record : undefined;
}

/** A blurb's answers are never sure enough to compare by, so it gets them only when it is written again from reviews. */
export function lacksAnswers(record: BookRecord | undefined): record is BookRecord {
  return !!record && !record.answers && record.known !== 'blurb';
}

/** A kept record, with the sources of an answer that gave none: only text it was not offered makes it due again. */
function offered(record: BookRecord | undefined, sources: RecordSource[]): BookRecord | undefined {
  return record && { ...record, from: RECORD_SOURCES.filter((source) => record.from?.includes(source) || sources.includes(source)) };
}

function recordUpdate(outcome: AiOutcome | undefined, saved: SavedFeel | null | undefined, now: number): Partial<SavedFeel> {
  // A record that was not asked for is left to be written once it is.
  if (outcome?.kind === 'read' && outcome.record !== undefined) {
    const before = currentRecord(saved);
    // A record left with the publisher's words only, though reviews were sent, had its reply refused.
    const refused = outcome.record?.known === 'blurb' && outcome.record.reviewsRead > 0 && !!before && before.known !== 'blurb';
    const record = (refused ? null : outcome.record) ?? offered(before, outcome.from) ?? null;
    return { record, recordAt: now, newReviews: undefined };
  }
  if (outcome?.kind === 'text') return { record: currentRecord(saved) ?? null, recordAt: now };
  if (outcome?.kind === 'blurb') return { recordAt: now };
  return {};
}

/**
 * Due for a profile; with Hardcover on, for the rating or moods a profile saved without Hardcover lacks; and, while the
 * AI can read, for the read a profile filled without it lacks. A book due only for its record is told apart: it
 * waits behind the others, unless it is a reader's own. After a failed read a book waits out its pause, but for a rating.
 */
function isDue(
  saved: SavedFeel | undefined,
  now: number,
  ratingsOn: boolean,
  aiReady: boolean,
  paused: boolean,
  moreText = false,
): 'other' | 'record' | null {
  if (paused) return saved?.profile && ratingsOn && saved.rating === undefined && !profileDue(saved, now) ? 'other' : null;
  if (!saved || profileDue(saved, now) || (ratingsOn && saved.rating === undefined) || (aiReady && aiDue(saved, now))) return 'other';
  if (aiReady && (moreText || recordDue(saved, now))) return 'record';
  return null;
}

/** Whether a source with text is missing from what the record was written from. */
function lacksSource(record: BookRecord | undefined, sources: RecordSource[]): boolean {
  if (!record) return false;
  const from = record.from ?? [];
  // Threads are not reviews: a fill with nothing else skips the AI for a blurb-only record, so it would come due every day.
  return sources.some((source) => !from.includes(source) && !(source === 'reddit' && record.known === 'blurb'));
}

export function recordDue(saved: SavedFeel, now: number): boolean {
  const { record } = saved;
  if (record === undefined || (record !== null && record.version !== RECORD_VERSION)) return true;
  return (record === null || record.known === 'blurb') && now - (saved.recordAt ?? saved.savedAt) >= BLURB_RECORD_RETRY_MS;
}

function aiDue(saved: SavedFeel, now: number): boolean {
  if (!saved.aiPending) return false;
  return saved.aiPending !== 'text' || now - saved.savedAt >= NO_TEXT_RETRY_MS;
}

function profileDue(saved: SavedFeel, now: number): boolean {
  if (saved.profile) return saved.profile.version !== FEEL_VERSION;
  return now - saved.savedAt >= EMPTY_RETRY_MS;
}
