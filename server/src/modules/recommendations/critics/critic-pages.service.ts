import { isDeepStrictEqual } from 'node:util';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { utcDay } from '../feel/feel-ai.service';
import type { QueuedFeelBook } from '../feel/feel.service';
import { WaitingBooks } from '../feel/waiting-books';
import type { GuardianOpinion, OpinionBook } from '../opinions/opinion-sources';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { ReviewWantedRepository } from '../reviews/review-wanted.repository';
import { normalizeWebSettings, WEB_SETTINGS_KEY } from '../web/web-lists.settings';
import { WebPageFetcher, type PageOutcome } from '../web/web-page.fetcher';
import { searchFailing, SearxngSearchClient, WebSearchError, type WebSearchAnswer } from '../web/web-search.client';
import { guessedReviewUrl, isOnSite, reviewResultFor, sameCriticBook, sameGuessedBook, siteReviewUrl, type ReviewResult } from './critic-match';
import { CRITIC_SITES, criticOpinion, type CriticPage, type CriticSite, type CriticSiteConfig, type CriticSwitches } from './critic-site';
import { cooldown, countFailure, failedToday, isFailing, isHourly, normalPage, recordDay, type SiteState } from './critic-site-state';
import { nextStep, type ReadyBook } from './critic-step';

export type CriticOpenStatus = 'queued' | 'complete' | 'stopped';

export const CRITIC_SEARCH_SPACING_MS = 10_000;
export const CRITIC_NOT_REVIEWED_MS = 90 * DAY_MS;
export const CRITIC_PAUSE_MS = DAY_MS;
export const CRITIC_PAUSES_BEFORE_OFF = 3;

const SETTINGS = 'critic-settings';
const SETTINGS_KEY = 'switches';
const STATE = 'critic-state';
const PAGES = 'critic-page';
const GUESSES = 'critic-guess';
const ATTEMPTS = 'critic-attempt';
const OWN = 'critic-own';
const FAILED_RETRY_MS = DAY_MS;
const UNSURE_RETRY_MS = 7 * DAY_MS;
const HOUR_MS = 60 * 60_000;
/** The wait of a book whose trouble may be the site's or the search server's, and not its own. */
const PUT_OFF_MS = HOUR_MS;
const STORE_REST_MS = 5 * 60_000;
/** In an outage every fourth try goes to a book nobody opened, so one that always fails cannot hold up the rest. */
const OPENED_TRIES = 4;
/** As much as the AI record reads of it. */
const OWN_DESCRIPTION_CHARACTERS = 3_000;
/** A walk of a large library is hundreds of ranked queries. */
const IDLE_WALK_MS = 6 * HOUR_MS;
const BATCH_SIZE = 200;
/** How often a running walk looks for books that were added, rated, started or finished meanwhile. */
const LIBRARY_LOOK_MS = 5 * 60_000;
const BOOK_RETRY_MS = [2, 5, 10].map((minutes) => minutes * 60_000);
const SEARCH_REST_MS = 5 * 60_000;
const SEARCH_TURN_MS = 1_000;
const OPEN_WINDOW_MS = 30 * 60_000;
const FAILURE_LIMIT = 3;
const GONE = /^status (?:404|410)$/;

type OnSaved = (book: QueuedFeelBook) => Promise<void>;
type SavedPage = { savedAt: number } & (
  { status: 'found'; url: string; page: CriticPage } | { status: 'not reviewed' | 'unsure' } | { status: 'failed'; waitMs?: number }
);
/** Missed, or when it gave a page that could not be read. */
type SavedGuesses = Record<string, 'missed' | number>;

interface Attempt {
  trouble?: number;
  /** When its page last could not be read. */
  troubleAt?: number;
  retryAt?: number;
  /** Likely addresses that could not be read: not missed, but the next address and the search go first. */
  skip?: string[];
  /** When the site asked for time, or the search failed, on its turn. */
  outageAt?: number;
  /** How often that happened again though others were answered in between. */
  outages?: number;
  refused?: boolean;
  result?: ReviewResult;
}

interface Candidate extends ReadyBook {
  opened: boolean;
  guesses: SavedGuesses;
  attempt: Attempt;
  /** It failed on an earlier day while others were answered. */
  failedBefore: boolean;
  putOff: boolean;
}

interface Batch {
  ready: Candidate[];
  due: number;
}

interface Stop {
  reason: 'empty' | 'off' | 'paused' | 'refused' | 'cooldown' | 'turn';
  until: number;
}

interface Fill {
  asked: number;
  guessed: number;
  guessHits: number;
  found: number;
  notReviewed: number;
  unsure: number;
  failed: number;
  notQueued: number;
}

class SiteRun {
  readonly waiting: WaitingBooks;
  readonly opened: WaitingBooks;
  adding: Promise<void> = Promise.resolve();
  opening = 0;
  filling = false;
  added = false;
  restUntil = 0;
  waitUntil = 0;
  pageAt = 0;
  wantsSearch = false;
  wantsOpened = false;
  openedBatch?: Batch;
  offeredBatch?: Batch;
  offers?: Map<string, QueuedFeelBook>;
  offerRevision = 0;
  offerOffset = 0;
  offerDue = Infinity;
  libraryBatch?: Batch;
  /** What this walk is done with. Only ids: a book that moves in the order is neither skipped nor met twice. */
  readonly librarySeen = new Set<number>();
  /** Books passed over while searches rest. */
  readonly librarySearches = new Set<number>();
  libraryLookAt = 0;
  libraryDue = Infinity;
  libraryAt = 0;
  /** When the next whole walk starts; until then only books not seen yet are looked for. */
  libraryWalkAt = Infinity;
  libraryFound = false;
  /** How often in a row the site was rested. */
  siteOutages = 0;
  private wake?: () => void;

  constructor(
    readonly config: CriticSiteConfig,
    cache: DiscoverStoreRepository,
  ) {
    this.waiting = new WaitingBooks(cache, `critic-waiting-${config.site}`, workKey);
    this.opened = new WaitingBooks(cache, `critic-opened-${config.site}`, workKey);
  }

  get site(): CriticSite {
    return this.config.site;
  }

  joined(opened: boolean): void {
    if (opened) {
      this.openedBatch = undefined;
    } else {
      this.offerRevision++;
      this.offers = this.offeredBatch = undefined;
      this.offerOffset = 0;
      this.offerDue = Infinity;
    }
    this.added = true;
    this.waitUntil = 0;
    this.wake?.();
  }

  async sleepUntil(time: number): Promise<void> {
    if (this.added) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(1, time - Date.now()));
      timer.unref();
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.wake = undefined;
  }
}

@Injectable()
export class CriticPagesService {
  private readonly logger = new Logger(CriticPagesService.name);
  private readonly runs: SiteRun[];
  private nextSearchAt = 0;
  private searching = false;
  private lastSearched?: SiteRun;
  private searchRestUntil = 0;
  private searchOutages = 0;
  private searchedAt = 0;
  private ownWrites: Promise<void> = Promise.resolve();
  private lastSettingsChange: Promise<void> = Promise.resolve();
  private onSaved?: OnSaved;

  constructor(
    private readonly search: SearxngSearchClient,
    private readonly pages: WebPageFetcher,
    private readonly cache: DiscoverStoreRepository,
    @Inject(CRITIC_SITES) sites: CriticSiteConfig[],
    @Optional() @Inject(ReviewWantedRepository) private readonly library?: Pick<ReviewWantedRepository, 'criticPage'>,
  ) {
    this.runs = sites.map((config) => new SiteRun(config, cache));
  }

  async switches(): Promise<CriticSwitches> {
    const saved = await this.cache.get<Partial<CriticSwitches>>('feel', SETTINGS, SETTINGS_KEY);
    const offReason: Partial<Record<CriticSite, string>> = { ...saved?.offReason };
    const on = (site: CriticSite) => saved?.[site] === true || offReason[site] === 'failing';
    const switches = { kirkus: on('kirkus'), bookmarks: on('bookmarks') };
    // Earlier versions turned off a site that only failed: that one is on again.
    for (const site of ['kirkus', 'bookmarks'] as const) if (switches[site]) delete offReason[site];
    return { ...switches, offReason: offReason as CriticSwitches['offReason'] };
  }

  /** Since when a site has given nothing readable, once that has lasted for days. */
  async failingSince(): Promise<Partial<Record<CriticSite, string>>> {
    const states = await Promise.all(this.runs.map(async ({ site }) => [site, await this.savedState(site)] as const));
    return Object.fromEntries(
      states.flatMap(([site, state]) => (isFailing(state) ? [[site, new Date(state.failingSince ?? state.lastBadDay!).toISOString()]] : [])),
    );
  }

  async setSwitch(site: CriticSite, on: boolean): Promise<void> {
    let turnedOn = false;
    await this.changeSettings(async (switches) => {
      turnedOn = on && !switches[site];
      if (turnedOn) await this.saveState(site, { pausedUntil: 0, pauses: 0 });
      const offReason = { ...switches.offReason };
      delete offReason[site];
      return { ...switches, [site]: on, offReason };
    });
    for (const run of this.runs) {
      if (run.site !== site) continue;
      if (turnedOn) run.restUntil = 0;
      run.joined(true);
    }
  }

  async forBook({ title, author }: OpinionBook): Promise<GuardianOpinion[]> {
    const key = workKey({ title, authors: [author] });
    return (await this.savedOpinions([key])).get(key) ?? [];
  }

  async openStatus(book: OpinionBook, opening = true): Promise<CriticOpenStatus | undefined> {
    if (!book.title.trim() || !book.author.trim()) return;
    try {
      const now = Date.now();
      const key = workKey({ title: book.title, authors: [book.author] });
      const [switches, searchUrl] = await Promise.all([this.switches(), this.searchUrl()]);
      const enabled = this.runs.filter(({ site }) => switches[site]);
      if (!enabled.length) return;
      const statuses = await Promise.all(
        enabled.map(async (run) => {
          const { site, config } = run;
          const saved = await this.cache.get<SavedPage>('feel', PAGES, `${site}:${key}`);
          if (answered(saved, now)) return 'complete';
          if (!searchUrl) return;
          const [state, guesses, attempt] = await Promise.all([
            this.savedState(site),
            this.cache.get<SavedGuesses>('feel', GUESSES, `${site}:${key}`),
            this.cache.get<Attempt>('feel', ATTEMPTS, `${site}:${key}`),
          ]);
          const guess = !!nextGuess(config, { title: book.title, authors: [book.author] }, guesses ?? {}, attempt?.skip);
          if (state.pausedUntil > now || retryAt(saved, guess) > now) return;
          if (!opening && attempt?.refused && ((this.library && run.libraryAt <= now) || run.offeredBatch?.ready.length)) return;
          const eligible = Math.max(
            run.restUntil,
            state.cooldownUntil ?? 0,
            state.pageAt ?? 0,
            run.pageAt,
            attempt?.retryAt ?? 0,
            !guess && !attempt?.result ? this.searchAt(run) : 0,
          );
          if (eligible <= now + OPEN_WINDOW_MS) return 'queued';
        }),
      );
      if (statuses.includes('queued')) return 'queued';
      if (statuses.every((status) => status === 'complete') && !Object.keys(switches.offReason).length) return 'complete';
      return 'stopped';
    } catch {
      return undefined;
    }
  }

  /** The sites whose saved page has text for a book's record, by work key. Never throws. */
  async withText(books: WorkRef[]): Promise<Map<string, CriticSite[]>> {
    const opinions = await this.savedOpinions([...new Set(books.map(workKey))]);
    const found = new Map<string, CriticSite[]>();
    for (const [key, saved] of opinions) {
      const sites = saved.flatMap(({ review, excerpt }) => (excerpt ? [review.source as CriticSite] : []));
      if (sites.length) found.set(key, sites);
    }
    return found;
  }

  warm(books: QueuedFeelBook[], onSaved: OnSaved): void {
    this.onSaved = onSaved;
    if (!books.length) return;
    const own = new Map(books.filter((book) => book.own).map((book) => [workKey(book), book]));
    const saved = (this.ownWrites = this.ownWrites.then(() => this.rememberOwn(own)));
    for (const run of this.runs) this.add(run, this.library ? books.filter((book) => !book.own) : books, false, saved);
  }

  open({ title, author, audibleId }: OpinionBook): void {
    const book = { title, authors: [author], description: null, genres: [], audibleId: audibleId ?? null };
    for (const run of this.runs) this.add(run, [book], true);
  }

  resume(onSaved: OnSaved): void {
    this.onSaved = onSaved;
    for (const run of this.runs) this.start(run);
  }

  /** Kept until every site that is on has answered: a page found later has the book's record written again. */
  private async rememberOwn(own: Map<string, QueuedFeelBook>): Promise<void> {
    if (!own.size) return;
    const startedAt = Date.now();
    try {
      const entries = [...own];
      const now = Date.now();
      const switches = await this.switches();
      const sites = this.runs.filter(({ site }) => switches[site]);
      for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
        const batch = entries.slice(offset, offset + BATCH_SIZE);
        const keys = batch.map(([key]) => key);
        const [saved, ...pages] = await Promise.all([
          this.cache.getMany<QueuedFeelBook | null>('feel', OWN, keys),
          ...sites.map(({ site }) => this.savedByKey<SavedPage>(PAGES, site, keys)),
        ]);
        const changed = batch.flatMap(([key, book]): [string, QueuedFeelBook | null][] => {
          const next = pages.every((page) => answered(page.get(key), now))
            ? null
            : { ...book, description: book.description?.slice(0, OWN_DESCRIPTION_CHARACTERS) ?? null };
          return isDeepStrictEqual(saved.get(key) ?? null, next) ? [] : [[key, next]];
        });
        if (changed.length) await this.cache.setMany('feel', OWN, new Map(changed));
      }
    } catch (error) {
      this.logger.warn(
        `[discover.critic_waiting] [fail] books=${own.size} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="store failed" - could not remember own books`,
      );
    }
  }

  private start(run: SiteRun): void {
    if (run.filling || Date.now() < Math.max(run.restUntil, run.waitUntil)) return;
    run.filling = true;
    void this.fill(run);
  }

  private add(run: SiteRun, books: QueuedFeelBook[], opened: boolean, saved?: Promise<void>): void {
    if (opened) run.opening++;
    run.adding = run.adding.then(async () => {
      const startedAt = Date.now();
      try {
        await saved;
        if (opened && !(await this.switches())[run.site]) return;
        const unique = new Map<string, QueuedFeelBook>();
        for (const book of books) {
          const key = workKey(book);
          if (book.title.trim() && book.authors[0]?.trim() && !unique.has(key)) unique.set(key, book);
        }
        const now = Date.now();
        const lacking: QueuedFeelBook[] = [];
        const entries = [...unique];
        for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
          const batch = entries.slice(offset, offset + BATCH_SIZE);
          const pages = await this.savedByKey<SavedPage>(
            PAGES,
            run.site,
            batch.map(([key]) => key),
          );
          for (const [key, book] of batch) if (!answered(pages.get(key), now)) lacking.push(book);
        }
        if (opened && lacking.length) {
          const key = `${run.site}:${workKey(lacking[0])}`;
          const attempt = await this.cache.get<Attempt>('feel', ATTEMPTS, key);
          if (attempt?.refused || attempt?.outages) await this.cache.set('feel', ATTEMPTS, key, { ...attempt, refused: false, outages: 0 });
        }
        if (opened && lacking.length) await run.opened.add(lacking);
        else if (lacking.length) await run.waiting.add(lacking);
        if (lacking.length || !opened) {
          run.joined(opened);
          this.start(run);
        }
      } catch (error) {
        this.logger.warn(
          `[discover.critic_waiting] [fail] site=${run.site} books=${books.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="store failed" - could not add books to the critic waiting list`,
        );
        if (opened) setTimeout(() => this.add(run, books, true), STORE_REST_MS).unref();
      } finally {
        if (opened) run.opening--;
      }
    });
  }

  private async fill(run: SiteRun): Promise<void> {
    const startedAt = Date.now();
    const deadline = startedAt + HOUR_MS;
    const fill: Fill = { asked: 0, guessed: 0, guessHits: 0, found: 0, notReviewed: 0, unsure: 0, failed: 0, notQueued: 0 };
    let stop: Stop = { reason: 'turn', until: deadline };
    let failed = false;
    try {
      while (Date.now() < deadline) {
        run.added = false;
        const result = await this.turn(run, fill, deadline);
        if (!result) continue;
        if (result.reason === 'empty' && run.added) continue;
        stop = result;
        break;
      }
    } catch (error) {
      failed = true;
      run.restUntil = Math.max(run.restUntil, Date.now() + STORE_REST_MS);
      this.logger.warn(
        `[discover.critic_pages] [fail] site=${run.site} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="fill failed" - critic pages fill failed`,
      );
    }
    if (!failed) {
      if (stop.reason === 'empty' || stop.reason === 'off') run.waitUntil = stop.until;
      else run.restUntil = stop.until;
    }
    run.wantsOpened = run.wantsSearch = false;
    run.filling = false;
    if (fill.asked || fill.guessed) {
      this.logger.debug(
        `[discover.critic_pages] [end] site=${run.site} durationMs=${Date.now() - startedAt} asked=${fill.asked} guessed=${fill.guessed} guessHits=${fill.guessHits} found=${fill.found} notReviewed=${fill.notReviewed} unsure=${fill.unsure} failed=${fill.failed} notQueued=${fill.notQueued} stopped=${failed ? 'failed' : stop.reason} - critic pages fill ended`,
      );
    }
  }

  private async turn(run: SiteRun, fill: Fill, deadline: number): Promise<Stop | undefined> {
    const now = Date.now();
    if (!(await this.switches())[run.site]) return { reason: 'off', until: now + HOUR_MS };
    const searchUrl = await this.searchUrl();
    if (!searchUrl) return { reason: 'off', until: now + HOUR_MS };
    const state = await this.savedState(run.site);
    if (recordDay(state, utcDay(now))) await this.saveState(run.site, state);
    run.pageAt = Math.max(run.pageAt, state.pageAt ?? 0);
    if (state.pausedUntil > now) return { reason: 'paused', until: state.pausedUntil };
    if ((state.cooldownUntil ?? 0) > now) return { reason: 'cooldown', until: state.cooldownUntil! };
    if (run.openedBatch && run.openedBatch.due <= now) run.openedBatch = undefined;
    if (run.opening) {
      await run.adding;
      return;
    }
    const opened = run.openedBatch ?? (await this.loadBatch(run, await run.opened.list(), 'opened'));
    if (run.added) return;
    run.openedBatch = opened;
    const cooling = !!state.cooldownLevel;
    const askable = this.askable(opened.ready, cooling);
    const priority = askable.filter(({ attempt }) => !attempt.refused);
    const othersSearch = othersTurn(this.searchOutages);
    run.wantsOpened = priority.length > 0 && !othersSearch;
    let ready = othersTurn(run.siteOutages) ? [] : priority.filter(({ guess }) => guess || (this.searchRestUntil <= now && !othersSearch));
    const first = ready.length > 0;
    if (!first) {
      const excluded = new Set(opened.ready.map(({ key }) => key));
      const library = await this.libraryBatch(run, excluded, cooling, deadline);
      if (run.added || Date.now() >= deadline) return;
      const stuck = this.searchOutages > 0 && library?.every(({ guess, attempt }) => !guess && attempt.outageAt);
      ready = library?.length && !stuck ? library : [...(await this.offeredBatch(run, excluded, cooling)), ...(library ?? [])];
      if (othersSearch && ready.every(({ guess }) => guess)) ready = [...priority, ...ready];
      if (!ready.length) ready = askable;
    }
    const retry = Math.min(...[opened, run.libraryBatch].map((batch) => nextRetry(batch?.ready, now)));
    const due = Math.min(opened.due, retry, run.libraryAt || Infinity, run.offerDue, run.offeredBatch?.due ?? Infinity);
    if (!ready.length) return { reason: 'empty', until: Math.min(due, now + HOUR_MS) };

    run.wantsSearch = ready.some(({ guess }) => !guess);
    const step = nextStep(ready, {
      now: Date.now(),
      pageAt: run.pageAt,
      searchAt: this.searchAt(run, first),
      searchesClosedUntil: this.searchRestUntil,
      due: Math.min(opened.due, retry, first ? Infinity : run.libraryAt || (run.libraryBatch ? run.libraryLookAt : Infinity)),
    });
    if (step.kind === 'wait' || step.kind === 'closed') {
      await run.sleepUntil(Math.min(step.until, deadline));
      return;
    }
    if (run.added) return;
    if (!fill.asked && !fill.guessed) this.logger.debug(`[discover.critic_pages] [start] site=${run.site} - critic pages fill started`);
    const candidate = step.ready;
    if (step.kind === 'guess') return this.read(run, fill, candidate, step.url);
    this.searching = true;
    this.lastSearched = run;
    await this.ask(run, fill, searchUrl, candidate);
  }

  private searchAt(run: SiteRun, opened = true): number {
    const now = Date.now();
    const at = Math.max(this.nextSearchAt, this.searchRestUntil, this.searching ? now + SEARCH_TURN_MS : 0);
    const others = this.runs.filter((other) => other !== run);
    const yieldsToOpen = !opened && others.some((other) => other.opening || other.wantsOpened);
    const yieldsTurn = this.lastSearched === run && others.some((other) => other.wantsSearch && (!opened || other.wantsOpened));
    if (yieldsToOpen) return Math.max(at, now + SEARCH_TURN_MS);
    return at + (yieldsTurn ? SEARCH_TURN_MS : 0);
  }

  private async libraryBatch(run: SiteRun, excluded: Set<string>, cooling: boolean, deadline: number): Promise<Candidate[] | undefined> {
    if (!this.library || run.libraryAt > Date.now()) return;
    run.libraryAt = 0;
    if (run.libraryWalkAt <= Date.now()) {
      run.librarySeen.clear();
      run.libraryDue = run.libraryWalkAt = Infinity;
      run.libraryFound = false;
    }
    while (!run.added && Date.now() < deadline) {
      const resting = this.searchRestUntil > Date.now();
      if (!resting && run.librarySearches.size) {
        run.librarySearches.clear();
        run.libraryLookAt = 0;
      }
      const askable = (books: Candidate[]) => this.askable(books, cooling, excluded).filter(({ guess }) => guess || !resting);
      if (Date.now() < run.libraryLookAt) {
        const available = askable(run.libraryBatch?.ready ?? []);
        if (available.length) {
          run.libraryFound = true;
          return available;
        }
      }
      const rows = await this.library.criticPage(BATCH_SIZE, new Set([...run.librarySeen, ...run.librarySearches]), new Date());
      const now = Date.now();
      if (!rows.length) {
        run.libraryBatch = undefined;
        run.libraryAt = now + LIBRARY_LOOK_MS;
        if (run.librarySearches.size) {
          run.libraryAt = Math.min(run.libraryAt, this.searchRestUntil);
          return;
        }
        // Retries come due one by one: an hour's worth goes into one walk.
        if (run.libraryWalkAt === Infinity)
          run.libraryWalkAt = now + (run.libraryFound ? HOUR_MS : Math.min(IDLE_WALK_MS, Math.max(HOUR_MS, run.libraryDue - now)));
        run.libraryAt = Math.min(run.libraryAt, run.libraryWalkAt);
        return;
      }
      const batch = await this.loadBatch(
        run,
        rows.map(({ title, authors }) => ({ title, authors, description: null, genres: [], audibleId: null })),
      );
      run.libraryBatch = batch;
      run.libraryLookAt = now + LIBRARY_LOOK_MS;
      run.libraryDue = Math.min(run.libraryDue, batch.due);
      const left = new Set(batch.ready.flatMap(({ key }) => (excluded.has(key) ? [] : [key])));
      const needSearch = new Set(resting ? batch.ready.flatMap(({ key, guess }) => (guess ? [] : [key])) : []);
      const before = run.librarySeen.size + run.librarySearches.size;
      for (const row of rows) {
        const key = workKey(row);
        if (!left.has(key)) run.librarySeen.add(row.bookId);
        else if (needSearch.has(key)) run.librarySearches.add(row.bookId);
      }
      if (run.librarySeen.size + run.librarySearches.size === before && !askable(batch.ready).length) {
        run.libraryAt = Math.min(run.libraryLookAt, nextRetry(batch.ready, now));
        return;
      }
    }
  }

  private async offers(run: SiteRun): Promise<Map<string, QueuedFeelBook>> {
    if (run.offers) return run.offers;
    const revision = run.offerRevision;
    const offers = new Map((await run.waiting.list()).map((book) => [workKey(book), book]));
    if (run.offerRevision === revision) run.offers = offers;
    return offers;
  }

  private async offeredBatch(run: SiteRun, excluded: Set<string>, cooling: boolean): Promise<Candidate[]> {
    const available = this.askable(run.offeredBatch?.ready ?? [], cooling, excluded);
    if (available.length) return available;
    const revision = run.offerRevision;
    const offers = await this.offers(run);
    const books = [...offers.values()];
    while (revision === run.offerRevision) {
      const next = books.slice(run.offerOffset, run.offerOffset + BATCH_SIZE);
      if (!next.length) {
        if (run.offerDue <= Date.now()) {
          run.offerDue = Infinity;
          run.offerOffset = 0;
          continue;
        }
        return [];
      }
      run.offerOffset += next.length;
      const batch = await this.loadBatch(run, next, 'offered');
      if (revision !== run.offerRevision) break;
      run.offeredBatch = batch;
      run.offerDue = Math.min(run.offerDue, batch.due);
      const ready = this.askable(batch.ready, cooling, excluded);
      if (ready.length) return ready;
    }
    return [];
  }

  private async loadBatch(run: SiteRun, books: QueuedFeelBook[], list?: 'opened' | 'offered'): Promise<Batch> {
    const opened = list === 'opened';
    const { site, config } = run;
    const byKey = new Map(books.map((book) => [workKey(book), book]));
    const keys = [...byKey.keys()];
    const [saved, guesses, attempts] = await Promise.all([
      this.savedByKey<SavedPage>(PAGES, site, keys),
      this.savedByKey<SavedGuesses>(GUESSES, site, keys),
      this.savedByKey<Attempt | null>(ATTEMPTS, site, keys),
    ]);
    const now = Date.now();
    const done = new Set<string>();
    const ready: Candidate[] = [];
    let due = Infinity;
    for (const [key, book] of byKey) {
      const page = saved.get(key);
      if (answered(page, now)) {
        done.add(key);
        continue;
      }
      const savedGuesses = guesses.get(key) ?? {};
      const attempt = { ...attempts.get(key) };
      const guess = attempt.result?.url ?? nextGuess(config, book, savedGuesses, attempt.skip);
      // Offers are read again when one is due; the other lists keep a waiting book in the batch.
      const retry = Math.max(retryAt(page, !!guess), list === 'offered' ? (attempt.retryAt ?? 0) : 0);
      if (retry > now) due = Math.min(due, retry);
      else {
        const putOff = page?.status === 'failed' && !!page.waitMs;
        // One more try is enough to tell whether it is the book.
        if (putOff)
          Object.assign(attempt, { trouble: FAILURE_LIMIT, troubleAt: page.savedAt, outages: FAILURE_LIMIT, outageAt: page.savedAt }, { ...attempt });
        ready.push({ book, key, guess, guesses: savedGuesses, opened, attempt, failedBefore: page?.status === 'failed' && !putOff, putOff });
      }
    }
    if (opened) {
      await run.opened.remove(done);
      ready.sort((a, b) => priorityOf(a) - priorityOf(b));
    } else if (list) {
      await run.waiting.remove(done);
      ready.sort((a, b) => priorityOf(a) - priorityOf(b) || triedAt(saved.get(a.key)) - triedAt(saved.get(b.key)));
    }
    return { ready, due };
  }

  private async ask(run: SiteRun, fill: Fill, searchUrl: string, ready: Candidate): Promise<void> {
    fill.asked++;
    // It failed before, and others were answered since: that says more about the query than about the search server.
    const oddQuery = !!ready.attempt.outageAt && this.searchedAt > ready.attempt.outageAt;
    const answer = await this.find(run, searchUrl, ready.book, oddQuery);
    if (!answer) {
      if (oddQuery) ready.attempt.retryAt = Date.now() + BOOK_RETRY_MS[2];
      await this.outage(run, fill, ready, this.searchedAt);
      return;
    }
    this.searchedAt = Date.now();
    const result = reviewResultFor(answer.results, run.config, ready.book);
    ready.attempt.outages = ready.attempt.outageAt = 0;
    if (!result && ready.attempt.skip?.length) return this.retryLater(run, ready);
    if (!result) {
      // An address that gave something unreadable gets its second try before the book counts as not reviewed.
      if (Object.values(ready.guesses).some((guess) => guess !== 'missed')) return this.finish(run, fill, ready, 'failed');
      const searched = !answer.results.length || answer.results.some(({ url }) => isOnSite(url, run.config));
      await this.finish(run, fill, ready, searched ? 'not reviewed' : 'unsure');
      return;
    }
    ready.guess = result.url;
    ready.attempt.result = result;
    await this.saveAttempt(run, ready);
  }

  private async find(run: SiteRun, searchUrl: string, book: QueuedFeelBook, oddQuery: boolean): Promise<WebSearchAnswer | null> {
    const startedAt = Date.now();
    let failure: unknown;
    try {
      const answer = await this.search.search(searchUrl, run.config.query(book.title, book.authors[0]));
      if (!searchFailing(answer) || answer.results.some(({ url }) => isOnSite(url, run.config))) {
        this.searchOutages = 0;
        return answer;
      }
      failure = new WebSearchError('search engines failed');
    } catch (error) {
      failure = error;
    } finally {
      this.nextSearchAt = Date.now() + CRITIC_SEARCH_SPACING_MS;
      this.searching = false;
    }
    if (oddQuery) return null;
    const restMs = Math.min(SEARCH_REST_MS * 2 ** Math.min(this.searchOutages, 5), HOUR_MS);
    this.searchOutages++;
    this.searchRestUntil = Date.now() + restMs;
    const detail = failure instanceof WebSearchError ? sanitizeLogValue(failure.message) : 'search failed';
    this.logger.warn(
      `[discover.critic_search] [fail] site=${run.site} durationMs=${Date.now() - startedAt} errorClass=${errorClass(failure)} error="${detail}" - critic searches rest for ${restMs / 60_000} minutes`,
    );
    return null;
  }

  private async read(run: SiteRun, fill: Fill, ready: Candidate, url: string): Promise<Stop | undefined> {
    const { site, config } = run;
    const startedAt = Date.now();
    const result = ready.attempt.result;
    if (!result) fill.guessed++;
    const outcome = await this.page(run, url);
    // Read after the page: an admin may have turned the site off and on while it was asked for.
    const state = await this.savedState(site);
    recordDay(state, utcDay(Date.now()));
    state.pageAt = run.pageAt;
    if (outcome.kind === 'refused') {
      if (!outcome.challenge && (outcome.status === 429 || outcome.status === 503 || outcome.unread)) {
        if (outcome.status && outcome.status >= 500) failedToday(state, ready.key, ready.failedBefore || ready.putOff, Date.now());
        return this.trouble(run, fill, ready, state, startedAt, outcome.retryAfterSeconds);
      }
      return this.pause(run, ready, state, outcome, startedAt);
    }
    const finalUrl = outcome.kind === 'page' ? (result ? siteReviewUrl(outcome.url, config) : guessedReviewUrl(outcome.url, url, config)) : null;
    // A likely address that leads elsewhere is how some sites say there is no such page.
    const gone = outcome.kind === 'failed' ? GONE.test(outcome.reason) : outcome.kind === 'page' && !result && !finalUrl;
    const page = outcome.kind === 'page' && finalUrl ? parsed(config, outcome.html) : null;
    const odd = siteAnswered(outcome) && !(outcome.kind === 'failed' && /^status 5\d\d$/.test(outcome.reason));
    if (page || gone) {
      normalPage(state, !!page, Date.now());
      run.siteOutages = 0;
      await this.saveState(site, state);
      const { attempt } = ready;
      if (attempt.trouble || attempt.outageAt) {
        attempt.trouble = attempt.troubleAt = attempt.retryAt = attempt.outages = attempt.outageAt = 0;
        if (!result) await this.saveAttempt(run, ready);
      }
      if (page && finalUrl && (result ? sameCriticBook(page, ready.book, result) : sameGuessedBook(page, ready.book))) {
        if (!result) fill.guessHits++;
        await this.finish(run, fill, ready, 'found', { url: finalUrl.href, page });
      } else if (result) {
        await this.finish(run, fill, ready, 'not reviewed');
      } else {
        await this.recordGuess(run, ready, url, 'missed');
      }
    } else {
      if (siteAnswered(outcome)) failedToday(state, ready.key, ready.failedBefore || ready.putOff, Date.now());
      const cools =
        (isHourly(state) || !ready.putOff) &&
        countFailure(state, ready.key, outcome.kind === 'page' && !!finalUrl, this.othersReady(run, ready.key), ready.failedBefore);
      const stop = cools ? this.cool(run, state, startedAt) : undefined;
      await this.saveState(site, state);
      if (!odd || result) await this.stepAside(run, fill, ready, state, url);
      else await this.recordGuess(run, ready, url, (state.answeredAt ?? 0) > Number(ready.guesses[url]) ? 'missed' : 'failed');
      return stop;
    }
  }

  private othersReady(run: SiteRun, key: string): boolean {
    const now = Date.now();
    return [run.openedBatch, run.libraryBatch, run.offeredBatch].some((batch) =>
      batch?.ready.some((other) => other.key !== key && (other.attempt.retryAt ?? 0) <= now && (other.guess || this.searchRestUntil <= now)),
    );
  }

  /** A page that could not be read makes way for the next book, and is tried again at growing waits. */
  private async stepAside(run: SiteRun, fill: Fill, ready: Candidate, state: SiteState, url: string): Promise<void> {
    const { attempt } = ready;
    const othersAnswered = (state.answeredAt ?? 0) > (attempt.troubleAt ?? Infinity) || (ready.failedBefore && !state.cooldownLevel);
    attempt.trouble = (attempt.trouble ?? 0) + 1;
    attempt.troubleAt = Date.now();
    if (attempt.trouble > FAILURE_LIMIT) return this.finish(run, fill, ready, 'failed', undefined, othersAnswered ? undefined : PUT_OFF_MS);
    await this.retryLater(run, ready, url);
  }

  /** Without an address, the search found nothing: every address that failed gets another turn. */
  private async retryLater(run: SiteRun, ready: Candidate, url?: string): Promise<void> {
    const { attempt } = ready;
    attempt.retryAt = Date.now() + BOOK_RETRY_MS[Math.min(Math.max(attempt.trouble ?? 0, 1), FAILURE_LIMIT) - 1];
    if (!attempt.result) {
      attempt.skip = url ? [...(attempt.skip ?? []), url] : undefined;
      ready.guess = nextGuess(run.config, ready.book, ready.guesses, attempt.skip);
    }
    if (run.offeredBatch?.ready.includes(ready)) run.offerDue = Math.min(run.offerDue, attempt.retryAt);
    await this.saveAttempt(run, ready);
  }

  /** While the site or the search is in doubt, books that have not failed go first: they tell more. */
  private askable(books: Candidate[], cooling: boolean, excluded?: Set<string>): Candidate[] {
    const now = Date.now();
    const failures = ({ attempt }: Candidate) =>
      Math.max(cooling ? (attempt.troubleAt ?? 0) : 0, cooling || this.searchOutages ? (attempt.outageAt ?? 0) : 0);
    return books.filter(({ key, attempt }) => (attempt.retryAt ?? 0) <= now && !excluded?.has(key)).sort((a, b) => failures(a) - failures(b));
  }

  private async page(run: SiteRun, url: string): Promise<PageOutcome> {
    let outcome: PageOutcome;
    try {
      outcome = await this.pages.page(url, { critic: true });
    } catch (error) {
      outcome = { kind: 'failed', reason: errorClass(error) };
    }
    run.pageAt = Date.now() + Math.max(2_000 + Math.random() * 3_000, outcome.crawlDelayMs ?? 0);
    return outcome;
  }

  private async trouble(run: SiteRun, fill: Fill, ready: Candidate, state: SiteState, startedAt: number, retryAfter?: number): Promise<Stop> {
    const stop = this.cool(run, state, startedAt, retryAfter);
    await this.saveState(run.site, state);
    await this.outage(run, fill, ready, state.answeredAt ?? 0);
    return stop;
  }

  /** An outage is no try of the book. Only one that meets it again and again while others are answered is put off. */
  private async outage(run: SiteRun, fill: Fill, ready: Candidate, workedAt: number): Promise<void> {
    const { attempt } = ready;
    const again = !!attempt.outageAt && workedAt > attempt.outageAt;
    if (again) attempt.outages = (attempt.outages ?? 0) + 1;
    attempt.outageAt = Date.now();
    if ((attempt.outages ?? 0) >= FAILURE_LIMIT) await this.finish(run, fill, ready, 'failed', undefined, PUT_OFF_MS);
    else await this.saveAttempt(run, ready);
  }

  private cool(run: SiteRun, state: SiteState, startedAt: number, retryAfter?: number): Stop {
    run.siteOutages++;
    const until = (run.restUntil = cooldown(state, Date.now(), retryAfter));
    this.logger.warn(
      `[discover.critic_cooldown] [fail] site=${run.site} durationMs=${Date.now() - startedAt} cooldownUntil=${until} errorClass=SiteUnavailable error="page unavailable" - critic site cooling down`,
    );
    return { reason: 'cooldown', until };
  }

  private async pause(
    run: SiteRun,
    ready: Candidate,
    state: SiteState,
    outcome: PageOutcome & { kind: 'refused' },
    startedAt: number,
  ): Promise<Stop> {
    const { site } = run;
    const pausedUntil = Date.now() + CRITIC_PAUSE_MS;
    state.pausedUntil = run.restUntil = pausedUntil;
    const pauses = ++state.pauses;
    await this.saveState(site, state);
    this.rotate(run, ready);
    await this.saveAttempt(run, ready);
    // The next library walk would meet the book at its old place; the opened list asks for refused books last of all.
    if (!ready.opened) {
      await run.opened.add([ready.book]);
      run.joined(true);
    }
    const off = pauses >= CRITIC_PAUSES_BEFORE_OFF;
    if (off) await this.turnOff(site);
    const detail = outcome.challenge ? 'challenge' : outcome.status ? `${outcome.reason} ${outcome.status}` : outcome.reason;
    this.logger.warn(
      `[discover.critic_block] [fail] site=${site} durationMs=${Date.now() - startedAt} pauses=${pauses} off=${off} errorClass=SiteRefused error="${detail}" - the site refused BookOrbit, so it is ${off ? 'turned off' : 'paused for a day'}`,
    );
    return { reason: 'refused', until: pausedUntil };
  }

  private rotate(run: SiteRun, ready: Candidate): void {
    ready.attempt.refused = true;
    ready.attempt.result = undefined;
    ready.guess = nextGuess(run.config, ready.book, ready.guesses, ready.attempt.skip);
    for (const batch of [run.openedBatch, run.libraryBatch, run.offeredBatch]) {
      if (!batch?.ready.includes(ready)) continue;
      batch.ready = [...batch.ready.filter((candidate) => candidate !== ready), ready];
      if (ready.opened) batch.ready.sort((a, b) => priorityOf(a) - priorityOf(b));
    }
  }

  private async recordGuess(run: SiteRun, ready: Candidate, url: string, result: 'missed' | 'failed'): Promise<void> {
    ready.guesses[url] = result === 'missed' ? 'missed' : Date.now();
    ready.guess = nextGuess(run.config, ready.book, ready.guesses, ready.attempt.skip);
    await this.cache.set('feel', GUESSES, `${run.site}:${ready.key}`, ready.guesses);
  }

  private saveAttempt(run: SiteRun, { key, attempt }: Candidate): Promise<void> {
    const active = attempt.trouble || attempt.outageAt || attempt.refused || attempt.result || attempt.skip?.length;
    return this.cache.set('feel', ATTEMPTS, `${run.site}:${key}`, active ? { ...attempt } : null);
  }

  private async finish(
    run: SiteRun,
    fill: Fill,
    ready: Candidate,
    status: SavedPage['status'],
    found?: { url: string; page: CriticPage },
    waitMs?: number,
  ): Promise<void> {
    const { site } = run;
    const { key, book } = ready;
    const savedAt = Date.now();
    await this.cache.set('feel', PAGES, `${site}:${key}`, { savedAt, status, ...found, ...(waitMs ? { waitMs } : {}) });
    // Looked for afresh once the answer has run out.
    if (status === 'not reviewed' && Object.keys(ready.guesses).length) await this.cache.set('feel', GUESSES, `${site}:${key}`, null);
    if (Object.keys(ready.attempt).length) {
      await this.cache.set('feel', ATTEMPTS, `${site}:${key}`, null);
    }

    const offers = await this.offers(run);
    const offered = offers.get(key);
    const keys = new Set([key]);
    if (status === 'found' || status === 'not reviewed') {
      if (offered) await run.waiting.remove(keys);
      if (ready.opened || run.openedBatch?.ready.some((candidate) => candidate.key === key)) await run.opened.remove(keys);
    }
    for (const batch of [run.openedBatch, run.libraryBatch, run.offeredBatch]) {
      if (batch) batch.ready = batch.ready.filter((candidate) => candidate.key !== key);
    }
    if (status === 'failed' || status === 'unsure') {
      const due = savedAt + (status === 'failed' ? (waitMs ?? FAILED_RETRY_MS) : UNSURE_RETRY_MS);
      if (offered) run.offerDue = Math.min(run.offerDue, due);
      if (ready.opened) {
        if (run.openedBatch) run.openedBatch.due = Math.min(run.openedBatch.due, due);
      } else if (!offered) run.libraryDue = Math.min(run.libraryDue, due);
    }
    if (status === 'not reviewed') fill.notReviewed++;
    else fill[status]++;
    if (found && criticOpinion(site, found.url, found.page).excerpt) {
      await this.ownWrites;
      const own = (await this.cache.get<QueuedFeelBook>('feel', OWN, key)) ?? (offered?.own ? offered : book.own ? book : undefined);
      if (own) {
        try {
          await this.onSaved?.(own);
        } catch {
          fill.notQueued++;
        }
      }
    }
  }

  private turnOff(site: CriticSite): Promise<void> {
    return this.changeSettings((switches) =>
      Promise.resolve(switches[site] ? { ...switches, [site]: false, offReason: { ...switches.offReason, [site]: 'blocked' } } : switches),
    );
  }

  private async searchUrl(): Promise<string | null> {
    return normalizeWebSettings(await this.cache.get<Record<string, unknown>>(...WEB_SETTINGS_KEY)).searchUrl;
  }

  private async savedState(site: CriticSite): Promise<SiteState> {
    const state = await this.cache.get<SiteState>('feel', STATE, site);
    return state ? { ...state } : { pausedUntil: 0, pauses: 0 };
  }

  private saveState(site: CriticSite, state: SiteState): Promise<void> {
    return this.cache.set('feel', STATE, site, state);
  }

  private async savedByKey<T>(domain: string, site: CriticSite, keys: string[]): Promise<Map<string, T>> {
    const prefix = `${site}:`;
    const saved = await this.cache.getMany<T>(
      'feel',
      domain,
      keys.map((key) => prefix + key),
    );
    return new Map([...saved].map(([key, value]) => [key.slice(prefix.length), value]));
  }

  private async savedOpinions(keys: string[]): Promise<Map<string, GuardianOpinion[]>> {
    const found = new Map<string, GuardianOpinion[]>();
    if (!keys.length || !this.runs.length) return found;
    const startedAt = Date.now();
    try {
      const switches = await this.switches();
      // A site its own answers turned off keeps showing what it gave; one an admin turned off does not.
      const shown = this.runs.map(({ site }) => site).filter((site) => switches[site] || switches.offReason[site]);
      if (!shown.length) return found;
      const saved = await this.cache.getMany<SavedPage>(
        'feel',
        PAGES,
        shown.flatMap((site) => keys.map((key) => `${site}:${key}`)),
      );
      for (const key of keys) {
        const opinions = shown.flatMap((site) => {
          const page = saved.get(`${site}:${key}`);
          return page?.status === 'found' ? [criticOpinion(site, page.url, page.page)] : [];
        });
        if (opinions.length) found.set(key, opinions);
      }
      return found;
    } catch (error) {
      this.logger.warn(
        `[discover.critic_read] [fail] books=${keys.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="read failed" - could not read saved critic pages`,
      );
      return new Map();
    }
  }

  /** One change at a time: each reads the whole row and writes it back. */
  private changeSettings(update: (switches: CriticSwitches) => Promise<CriticSwitches>): Promise<void> {
    const change = this.lastSettingsChange.then(async () => this.cache.set('feel', SETTINGS, SETTINGS_KEY, await update(await this.switches())));
    this.lastSettingsChange = change.catch(() => undefined);
    return change;
  }
}

function answered(page: SavedPage | undefined, now: number): boolean {
  return page?.status === 'found' || (page?.status === 'not reviewed' && page.savedAt + CRITIC_NOT_REVIEWED_MS > now);
}

function triedAt(page?: SavedPage): number {
  return page?.status === 'failed' || page?.status === 'unsure' ? page.savedAt : 0;
}

function retryAt(page: SavedPage | undefined, guess: boolean): number {
  if (page?.status === 'failed') return page.savedAt + (page.waitMs ?? FAILED_RETRY_MS);
  if (page?.status === 'unsure' && !guess) return page.savedAt + UNSURE_RETRY_MS;
  return 0;
}

function nextGuess(config: CriticSiteConfig, book: WorkRef, guesses: SavedGuesses, skip: string[] = []): string | undefined {
  const now = Date.now();
  return config
    .guesses(book.title, book.authors[0])
    .find((url) => guesses[url] !== 'missed' && !(Number(guesses[url]) + FAILED_RETRY_MS > now) && !skip.includes(url));
}

function nextRetry(books: Candidate[] = [], now: number): number {
  return Math.min(Infinity, ...books.flatMap(({ attempt }) => (attempt.retryAt && attempt.retryAt > now ? [attempt.retryAt] : [])));
}

function priorityOf({ attempt }: Candidate): number {
  return attempt.refused ? 1 : 0;
}

function othersTurn(outages: number): boolean {
  return outages > 0 && outages % OPENED_TRIES === 0;
}

function parsed(config: CriticSiteConfig, html: string): CriticPage | null {
  try {
    return config.parse(html);
  } catch {
    return null;
  }
}

function siteAnswered(outcome: PageOutcome): boolean {
  return (
    outcome.kind === 'page' ||
    (outcome.kind === 'failed' && outcome.reason.startsWith('status ')) ||
    (outcome.kind === 'skipped' && (outcome.reason === 'type' || outcome.reason === 'size' || outcome.reason === 'redirects'))
  );
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
