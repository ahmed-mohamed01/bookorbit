import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DiscoverOpinionsService, opinionBook } from '../opinions/discover-opinions.service';
import { FEEL_AXES, FEEL_VERSION, confirmFeel, underAiLead, type FeelProfile } from '../pipeline/feel';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { FeelAiService, isAiOutage, type FeelBook, type FeelText } from './feel-ai.service';
import { HardcoverFeelClient, type HardcoverRating } from './hardcover-feel.client';

const PROFILES = 'v1';
const SETTINGS = 'settings';
const RANKING_KEY = 'ranking';
const QUEUE = 'queue';
const QUEUE_KEY = 'next';
const MAX_QUEUED = 1_000;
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
/** After the AI was down or refused its key, so each book does not spend one of the day's calls on the same failure. */
const AI_REST_MS = 60 * 60 * 1000;

export interface QueuedFeelBook extends FeelBook {
  audibleId: string | null;
}

/** Why the AI has not read a saved profile yet: AI off, today's calls spent, or no text to read. */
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
}

export interface FeelFill {
  hardcoverAsked: boolean;
  aiCalled: boolean;
  aiPending: AiPending | null;
  profile: FeelProfile | null;
}

/** Feel profiles of books, the same for every reader, saved once per work. */
@Injectable()
export class FeelService {
  private readonly logger = new Logger(FeelService.name);
  private aiRestUntil = 0;

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly hardcover: HardcoverFeelClient,
    private readonly ai: FeelAiService,
    private readonly opinions: DiscoverOpinionsService,
  ) {}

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
    const keys = [...new Set(works.map(workKey))];
    const found = new Map<string, FeelProfile>();
    if (!keys.length) return found;
    const startedAt = Date.now();
    try {
      for (const [key, saved] of await this.cache.getMany<SavedFeel>('feel', PROFILES, keys)) {
        if (saved.profile && saved.profile.version === FEEL_VERSION) found.set(key, underAiLead(saved.profile));
      }
    } catch (error) {
      this.logFailure('discover.feel_read', `works=${keys.length}`, startedAt, error, 'Could not read feel profiles');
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
      for (const [key, saved] of await this.cache.getMany<SavedFeel>('feel', PROFILES, keys)) if (saved.rating) found.set(key, saved.rating);
    } catch (error) {
      this.logFailure('discover.feel_read', `works=${keys.length} ratings=true`, startedAt, error, 'Could not read reader ratings');
    }
    return found;
  }

  /** Books to profile, first come first, ahead of what was queued before. Books with a current profile are skipped. */
  async queue(books: QueuedFeelBook[]): Promise<number> {
    if (!books.length) return 0;
    const startedAt = Date.now();
    try {
      const saved = await this.cache.getMany<SavedFeel>('feel', PROFILES, books.map(workKey));
      const ratingsOn = await this.ratingsOn();
      const aiReady = await this.aiReady();
      const due = books.filter((book) => isDue(saved.get(workKey(book)), Date.now(), ratingsOn, aiReady));
      if (!due.length) return 0;
      const queued = await this.withQueueLease(QUEUE_LEASE_TRIES, async () => {
        const previous = (await this.cache.get<QueuedFeelBook[]>('feel', QUEUE, QUEUE_KEY)) ?? [];
        const seen = new Set<string>();
        const next = [...due, ...previous].filter((book) => {
          const key = workKey(book);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        await this.cache.set('feel', QUEUE, QUEUE_KEY, next.slice(0, MAX_QUEUED));
        return due.length;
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

  /** Takes the next due book and its saved profile, or null when none is due or a build holds the queue. */
  async next(): Promise<{ book: QueuedFeelBook; saved: SavedFeel | null } | null> {
    const taken = await this.withQueueLease(1, async () => {
      const queued = (await this.cache.get<QueuedFeelBook[]>('feel', QUEUE, QUEUE_KEY)) ?? [];
      if (!queued.length) return null;
      const ratingsOn = await this.ratingsOn();
      const aiReady = await this.aiReady();
      for (let start = 0; start < queued.length; start += QUEUE_PROBE_SIZE) {
        const keys = queued.slice(start, start + QUEUE_PROBE_SIZE).map(workKey);
        const saved = await this.cache.getMany<SavedFeel>('feel', PROFILES, keys);
        const index = keys.findIndex((key) => isDue(saved.get(key), Date.now(), ratingsOn, aiReady));
        if (index < 0) continue;
        const selected = start + index;
        await this.cache.set('feel', QUEUE, QUEUE_KEY, queued.slice(selected + 1));
        return { book: queued[selected], saved: saved.get(keys[index]) ?? null };
      }
      await this.cache.set('feel', QUEUE, QUEUE_KEY, []);
      return null;
    });
    return taken ?? null;
  }

  /**
   * Reads Hardcover moods, asks the AI to read the book when `withAi` and today's calls allow, and saves the result. A
   * profile the AI did not read is marked `aiPending`, so it is filled again once the AI can read it. A queued book's
   * saved profile can be supplied from the due check, with null meaning it was checked and is missing.
   */
  async fill(book: QueuedFeelBook, withAi: boolean, checked?: SavedFeel | null): Promise<FeelFill> {
    const key = workKey(book);
    const apiKey = await this.hardcover.apiKey();
    const before = checked === undefined ? await this.cache.get<SavedFeel>('feel', PROFILES, key).catch(() => undefined) : checked;
    const current = before && !profileDue(before, Date.now()) ? before : undefined;
    // A profile Hardcover and the AI both read, saved before ratings were kept, only needs its rating: one search.
    if (apiKey && current?.hardcoverAsked && !current.aiPending && current.rating === undefined) {
      const answer = await this.hardcover.feel(book, apiKey, false);
      await this.cache.set('feel', PROFILES, key, { ...current, rating: answer?.rating ?? null });
      return { hardcoverAsked: true, aiCalled: false, aiPending: null, profile: current.profile };
    }
    const answer = apiKey ? await this.hardcover.feel(book, apiKey) : undefined;
    const hardcover = answer?.feel;

    // The AI reads every axis itself: Hardcover's moods only confirm what it reads. A profile the AI read while
    // Hardcover was off holds that read unchanged, so only the moods are new.
    let ai = current && !current.hardcoverAsked && !current.aiPending ? (current.profile ?? undefined) : undefined;
    let aiCalled = false;
    let aiPending: AiPending | null = null;
    if (!ai) {
      const choice = withAi && !this.aiResting() ? await this.ai.serverChoice() : null;
      const text = choice ? await this.text(book) : null;
      if (!choice || !text) aiPending = 'off';
      else if (!text.publisher && !text.critics.length && !text.readers.length) aiPending = 'text';
      else if (!(await this.ai.charge())) aiPending = 'cap';
      else {
        aiCalled = true;
        try {
          ai = await this.ai.profile(book, text, {}, choice);
        } catch (error) {
          if (isAiOutage(error)) this.aiRestUntil = Date.now() + AI_REST_MS;
          throw error;
        }
      }
    }
    const profile = confirmFeel(ai, hardcover ?? undefined) ?? null;
    const saved: SavedFeel = {
      profile: profile && FEEL_AXES.some((axis) => profile.axes[axis]) ? profile : null,
      savedAt: Date.now(),
      hardcoverAsked: apiKey !== null,
      ...(apiKey ? { rating: answer?.rating ?? null } : {}),
      ...(aiPending ? { aiPending } : {}),
    };
    await this.cache.set('feel', PROFILES, key, saved);
    return { hardcoverAsked: apiKey !== null, aiCalled, aiPending, profile: saved.profile };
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

  /** Whether the AI could read a book now: a slot is set, it is not resting after an outage and today's calls are not spent. */
  private async aiReady(): Promise<boolean> {
    if (this.aiResting()) return false;
    const choice = await this.ai.serverChoice().catch(() => null);
    return choice !== null && (await this.ai.underCap().catch(() => false));
  }

  private async ratingsOn(): Promise<boolean> {
    return (await this.hardcover.apiKey().catch(() => null)) !== null;
  }

  private async text(book: QueuedFeelBook): Promise<FeelText> {
    const sources = await this.opinions
      .savedSources(opinionBook({ title: book.title, authors: book.authors, audibleId: book.audibleId }))
      .catch(() => undefined);
    const readers = [...(sources?.audible?.helpful ?? []), ...(sources?.audible?.critical ?? [])].map(({ title, body }) => `${title}\n${body}`);
    return { publisher: book.description, critics: (sources?.critics ?? []).map(({ excerpt }) => excerpt).filter(Boolean), readers };
  }

  private logFailure(event: string, fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(`[${event}] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`);
  }
}

/**
 * Due for a profile; with Hardcover on, for the rating or moods a profile saved without Hardcover lacks; and, while the
 * AI can read, for the read a profile filled without it lacks.
 */
function isDue(saved: SavedFeel | undefined, now: number, ratingsOn: boolean, aiReady: boolean): boolean {
  if (!saved) return true;
  return profileDue(saved, now) || (ratingsOn && saved.rating === undefined) || (aiReady && aiDue(saved, now));
}

function aiDue(saved: SavedFeel, now: number): boolean {
  if (!saved.aiPending) return false;
  return saved.aiPending !== 'text' || now - saved.savedAt >= NO_TEXT_RETRY_MS;
}

function profileDue(saved: SavedFeel, now: number): boolean {
  if (saved.profile) return saved.profile.version !== FEEL_VERSION;
  return now - saved.savedAt >= EMPTY_RETRY_MS;
}
