import type { DiscoverCriticOffReason } from '@bookorbit/types';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { utcDay } from '../feel/feel-ai.service';
import type { QueuedFeelBook } from '../feel/feel.service';
import { WaitingBooks } from '../feel/waiting-books';
import { SYSTEM_CLOCK } from '../lists/request-spacer';
import type { GuardianOpinion, OpinionBook } from '../opinions/opinion-sources';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { normalizeWebSettings, WEB_SETTINGS_KEY } from '../web/web-lists.settings';
import { WebPageFetcher, type PageOutcome } from '../web/web-page.fetcher';
import { searchFailing, SearxngSearchClient, WebSearchError, type WebSearchAnswer } from '../web/web-search.client';
import { guessedReviewUrl, isOnSite, reviewResultFor, sameCriticBook, sameGuessedBook, siteReviewUrl } from './critic-match';
import { CRITIC_SITES, criticOpinion, type CriticPage, type CriticSite, type CriticSiteConfig, type CriticSwitches } from './critic-site';
import { nextStep, type ReadyBook, type Step } from './critic-step';

/** Each of these is per site. */
export const CRITIC_PAGES_PER_DAY = 30;
export const CRITIC_SEARCHES_PER_DAY = 20;
export const CRITIC_SPACING_MS = 60_000;
/** Both sites share the search server, whose engines suspend it after a few quick searches. */
export const CRITIC_SEARCH_SPACING_MS = 5 * 60_000;
export const CRITIC_NOT_REVIEWED_MS = 90 * DAY_MS;
export const CRITIC_PAUSE_MS = DAY_MS;
export const CRITIC_PAUSES_BEFORE_OFF = 3;
/** Days in a row on which the site answered, but never with a page to read. */
export const CRITIC_BAD_DAYS_BEFORE_OFF = 3;
/** Books one call may add to a site's waiting list, counting only those that need a page. */
export const CRITIC_BOOKS_PER_WARM = 200;

const SETTINGS = 'critic-settings';
const SETTINGS_KEY = 'switches';
const STATE = 'critic-state';
const DAYS = 'critic-days';
const PAGES = 'critic-page';
const GUESSES = 'critic-guess';
const FAILED_RETRY_MS = DAY_MS;
const UNSURE_RETRY_MS = 7 * DAY_MS;
const HOUR_MS = 60 * 60 * 1000;
/** Doubles with each outage in a row, up to an hour. SearXNG leaves a rate-limited engine out for about 3 minutes. */
const SEARCH_REST_MS = 5 * 60 * 1000;
/** How long the site that searched last leaves the next search to the other one. */
const SEARCH_TURN_MS = 2 * 60 * 1000;
/** This many in a row say the site or its layout changed, not that a page is odd. */
const FAILURES_IN_A_ROW = 3;
/** After this many failing fills in a UTC day the site waits for the next. */
const FAILING_FILLS_PER_DAY = 2;
const GONE = /^status (?:404|410)$/;

type OnSaved = (book: QueuedFeelBook) => Promise<void>;

/** 'unsure': the search gave only other sites' pages, so nothing shows that an engine looked at this one. */
type SavedPage = { savedAt: number } & ({ status: 'found'; url: string; page: CriticPage } | { status: 'not reviewed' | 'unsure' | 'failed' });

/** What came of a book's likely addresses. One that failed is tried once more; one that is 'missed' never again. */
type SavedGuesses = Record<string, 'missed' | 'failed'>;

interface SiteState {
  pausedUntil: number;
  /** Pauses since a page was last read. */
  pauses: number;
  /** Days since a page was last read on which a fill read none because of what the site answered. */
  badDays?: number;
  /** The UTC day counted last. */
  lastBadDay?: string;
}

interface SiteDay {
  pages: number;
  searches: number;
  failingFills?: number;
}

interface Stop {
  reason: 'empty' | 'off' | 'cap' | 'paused' | 'refused' | 'search' | 'unreadable' | 'failing';
  /** When the site has something to do again. */
  until: number;
}

interface Turn {
  step: Exclude<Step, { kind: 'closed' }>;
  searchUrl: string;
  state: SiteState;
  /** What was read of the day and what is charged to it go by one time, or midnight could fall between them. */
  now: number;
}

interface Fill {
  /** Books searched for. */
  asked: number;
  guessed: number;
  guessHits: number;
  found: number;
  notReviewed: number;
  unsure: number;
  failed: number;
  notQueued: number;
  /** In a row, in this fill only. */
  unreadable: number;
  failures: number;
  /** Those of the failures in a row that were not the site's answer. */
  unanswered: number;
  readPage: boolean;
}

/** One site's fill and what it remembers between fills. All of it starts empty, so a restart goes on from the saved list. */
class SiteRun {
  readonly waiting: WaitingBooks;
  /** Books are added one call after another, as each looks at the list before it adds. */
  adding: Promise<void> = Promise.resolve();
  filling = false;
  /** Set when books join the list, so a running fill reads it again before it ends. */
  added = false;
  /** No fill before this, whoever asks. */
  restUntil = 0;
  /** When the list has something to do. */
  waitUntil = 0;
  /** When the next page may be asked for. */
  pageAt = 0;
  /** Has a book to search for, so the other site leaves it the next search. */
  wantsSearch = false;
  /** Books that met a refusal or an outage, the oldest first. The others go before them, so one book cannot hold up the list. */
  readonly aside = new Set<string>();
  private wake: (() => void) | undefined;

  constructor(
    readonly config: CriticSiteConfig,
    cache: DiscoverStoreRepository,
  ) {
    this.waiting = new WaitingBooks(cache, `critic-waiting-${config.site}`, workKey);
  }

  get site(): CriticSite {
    return this.config.site;
  }

  setAside(key: string): void {
    this.aside.delete(key);
    this.aside.add(key);
  }

  joined(): void {
    this.added = true;
    this.wake?.();
  }

  /** Ends early when books join the list. */
  async sleepUntil(time: number): Promise<void> {
    if (this.added) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, time - Date.now());
      timer.unref();
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.wake = undefined;
  }
}

/** Critics' review pages, found at a likely address or through the admin's search server and read once per book, in the background. */
@Injectable()
export class CriticPagesService {
  private readonly logger = new Logger(CriticPagesService.name);
  private readonly runs: SiteRun[];
  private nextSearchAt = 0;
  private lastSearched: SiteRun | undefined;
  private searchRestUntil = 0;
  /** In a row, over both sites. */
  private searchOutages = 0;
  private lastSettingsChange: Promise<void> = Promise.resolve();
  private onSaved: OnSaved | undefined;

  constructor(
    private readonly search: SearxngSearchClient,
    private readonly pages: WebPageFetcher,
    private readonly cache: DiscoverStoreRepository,
    @Inject(CRITIC_SITES) sites: CriticSiteConfig[],
  ) {
    this.runs = sites.map((config) => new SiteRun(config, cache));
  }

  async switches(): Promise<CriticSwitches> {
    const saved = await this.cache.get<Partial<CriticSwitches>>('feel', SETTINGS, SETTINGS_KEY);
    return { kirkus: saved?.kirkus === true, bookmarks: saved?.bookmarks === true, offReason: saved?.offReason ?? {} };
  }

  /** An admin's choice. Turning a site on forgets its refusals; saving "on" again does not. */
  async setSwitch(site: CriticSite, on: boolean): Promise<void> {
    let turnedOn = false;
    await this.changeSettings(async (switches) => {
      turnedOn = on && !switches[site];
      if (turnedOn) await this.saveState(site, { pausedUntil: 0, pauses: 0 });
      const offReason = { ...switches.offReason };
      delete offReason[site];
      return { ...switches, [site]: on, offReason };
    });
    // Only now: a check made before the switch was saved still found the site off.
    if (turnedOn) for (const run of this.runs) if (run.site === site) run.restUntil = 0;
  }

  /** The book's saved critic pages. Saved data only; never throws. */
  async forBook({ title, author }: OpinionBook): Promise<GuardianOpinion[]> {
    const key = workKey({ title, authors: [author] });
    return (await this.savedOpinions([key])).get(key) ?? [];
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

  /**
   * Adds the books without an answer to each site's waiting list, in the order given, and starts a background fill per
   * site; a running fill takes them too. `onSaved` runs for own books whose page has text. Never throws.
   */
  warm(books: QueuedFeelBook[], onSaved: OnSaved): void {
    this.onSaved = onSaved;
    if (books.length) for (const run of this.runs) this.add(run, books);
  }

  /** Puts a book a reader opened first in line at each site that is on. Never throws. */
  open(book: OpinionBook): void {
    const { title, author, audibleId = null } = book;
    for (const run of this.runs) this.add(run, [{ title, authors: [author], description: null, genres: [], audibleId }], true);
  }

  /** Goes on with each site's waiting list when a fill is due. Cheap when none is; never throws. */
  resume(onSaved: OnSaved): void {
    this.onSaved = onSaved;
    for (const run of this.runs) this.start(run);
  }

  private start(run: SiteRun): void {
    if (run.filling || Date.now() < Math.max(run.restUntil, run.waitUntil)) return;
    run.filling = true;
    void this.fill(run);
  }

  private add(run: SiteRun, books: QueuedFeelBook[], onlyWhenOn = false): void {
    run.adding = run.adding.then(async () => {
      const startedAt = Date.now();
      try {
        if (onlyWhenOn && !(await this.switches())[run.site]) return;
        if (!(await this.addWaiting(run, books))) return;
      } catch (error) {
        this.logger.warn(
          `[discover.critic_waiting] [fail] site=${run.site} books=${books.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="store failed" - could not add books to the critic waiting list`,
        );
        return;
      }
      run.joined();
      run.waitUntil = 0;
      this.start(run);
    });
  }

  private async addWaiting(run: SiteRun, books: QueuedFeelBook[]): Promise<boolean> {
    const byKey = new Map<string, QueuedFeelBook>();
    for (const book of books) {
      const key = workKey(book);
      if (book.title.trim() && book.authors[0]?.trim() && !byKey.has(key)) byKey.set(key, book);
    }
    const saved = await this.savedPages(run.site, [...byKey.keys()]);
    const now = Date.now();
    const lacking = [...byKey].filter(([key]) => !answered(saved.get(key), now)).slice(0, CRITIC_BOOKS_PER_WARM);
    if (!lacking.length) return false;
    // A book waiting as a reader's own stays one when somebody opens it or is offered it.
    const own = new Map((await run.waiting.list()).flatMap((book) => (book.own ? [[workKey(book), book] as const] : [])));
    await run.waiting.add(lacking.map(([key, book]) => (book.own ? book : (own.get(key) ?? book))));
    return true;
  }

  private async fill(run: SiteRun): Promise<void> {
    const startedAt = Date.now();
    const fill: Fill = {
      asked: 0,
      guessed: 0,
      guessHits: 0,
      found: 0,
      notReviewed: 0,
      unsure: 0,
      failed: 0,
      notQueued: 0,
      unreadable: 0,
      failures: 0,
      unanswered: 0,
      readPage: false,
    };
    let stop: Stop | undefined;
    let failure: { error: unknown } | undefined;
    try {
      do stop = await this.fillWaiting(run, fill);
      while (waitsForBooks(stop) && run.added);
    } catch (error) {
      failure = { error };
    }

    // From here to the end nothing waits, so no book can join the list unseen.
    if (failure || !stop) run.restUntil = Date.now() + HOUR_MS;
    else if (waitsForBooks(stop)) run.waitUntil = stop.until;
    else run.restUntil = stop.until;
    if (stop?.reason !== 'search') run.wantsSearch = false;
    run.filling = false;
    this.logEnd(run, fill, startedAt, stop, failure);
  }

  private async fillWaiting(run: SiteRun, fill: Fill): Promise<Stop> {
    for (;;) {
      run.added = false;
      const turn = await this.turn(run);
      if ('reason' in turn) return turn;
      const { step } = turn;
      if (step.kind === 'wait') {
        await run.sleepUntil(step.until);
        continue;
      }
      if (!fill.asked && !fill.guessed) this.logger.debug(`[discover.critic_pages] [start] site=${run.site} - critic pages fill started`);
      const stop = step.kind === 'guess' ? await this.guess(run, fill, turn, step) : await this.ask(run, fill, turn, step.ready);
      if (stop) return stop;
    }
  }

  /** The next thing to do, or why there is nothing now. */
  private async turn(run: SiteRun): Promise<Turn | Stop> {
    const { site } = run;
    const now = Date.now();
    if (!(await this.switches())[site]) return { reason: 'off', until: now + HOUR_MS };
    const { searchUrl } = normalizeWebSettings(await this.cache.get<Record<string, unknown>>(...WEB_SETTINGS_KEY));
    if (!searchUrl) return { reason: 'off', until: now + HOUR_MS };
    const state = await this.savedState(site);
    if (state.pausedUntil > now) return { reason: 'paused', until: state.pausedUntil };
    const { ready, due } = await this.readyBooks(run, now);
    if (!ready.length) return { reason: 'empty', until: due };
    const { pages, searches } = await this.day(site, now);
    if (pages >= CRITIC_PAGES_PER_DAY) return { reason: 'cap', until: nextUtcDay(now) };

    // From here on nothing waits, so the two sites cannot both take the next search.
    const spent = searches >= CRITIC_SEARCHES_PER_DAY;
    run.wantsSearch = !spent && ready.some(({ guess }) => !guess);
    const step = nextStep(ready, {
      now,
      pageAt: run.pageAt,
      searchAt: this.searchAt(run),
      searchesClosedUntil: Math.max(this.searchRestUntil, spent ? nextUtcDay(now) : 0),
      due,
    });
    if (step.kind === 'closed') return { reason: 'search', until: step.until };
    if (step.kind === 'search') {
      this.nextSearchAt = now + CRITIC_SEARCH_SPACING_MS;
      this.lastSearched = run;
    }
    return { step, searchUrl, state, now };
  }

  /** When this site may send a search. The one that searched last lets the other go first. */
  private searchAt(run: SiteRun): number {
    const givesWay = this.lastSearched === run && this.runs.some((other) => other !== run && other.wantsSearch);
    return Math.max(this.nextSearchAt, this.searchRestUntil) + (givesWay ? SEARCH_TURN_MS : 0);
  }

  /**
   * Drops the books that have an answer by now, and passes over those that failed within the day or were unsure within
   * the week with no likely address left. Books tried before come after those never tried, the oldest try first, or a
   * few that always fail would end each day's fill.
   */
  private async readyBooks(run: SiteRun, now: number): Promise<{ ready: ReadyBook[]; due: number }> {
    const { site, config, aside } = run;
    const books = (await run.waiting.list()).map((book) => ({ book, key: workKey(book) }));
    const keys = books.map(({ key }) => key);
    const saved = await this.savedPages(site, keys);
    const guesses = await this.savedByKey<SavedGuesses>(GUESSES, site, keys);
    const done = new Set<string>();
    const untried: ReadyBook[] = [];
    const tried: (ReadyBook & { savedAt: number })[] = [];
    let due = Infinity;
    for (const { book, key } of books) {
      const page = saved.get(key);
      if (answered(page, now)) {
        done.add(key);
        continue;
      }
      const guess = config.guesses(book.title, book.authors[0]).find((url) => guesses.get(key)?.[url] !== 'missed');
      const retryAt =
        page?.status === 'failed' ? page.savedAt + FAILED_RETRY_MS : page?.status === 'unsure' && !guess ? page.savedAt + UNSURE_RETRY_MS : null;
      if (!page || retryAt === null) untried.push({ book, key, guess });
      else if (retryAt > now) due = Math.min(due, retryAt);
      else tried.push({ book, key, guess, savedAt: page.savedAt });
    }
    await run.waiting.remove(done);
    const ready = [...untried, ...tried.sort((a, b) => a.savedAt - b.savedAt)];
    const order = [...aside];
    return { ready: ready.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)), due };
  }

  /** Reads a likely address. One that is not the book's page says nothing about the book or the site. */
  private async guess(run: SiteRun, fill: Fill, { state, now }: Turn, { ready, url }: Step & { kind: 'guess' }): Promise<Stop | undefined> {
    const { site, config } = run;
    const { book, key } = ready;
    fill.guessed++;
    await this.charge(site, 'pages', now);
    const startedAt = Date.now();
    const outcome = await this.read(run, url);
    if (outcome.kind === 'refused') {
      run.setAside(key);
      return this.pause(site, fill, outcome, startedAt);
    }
    if (outcome.kind === 'failed' ? !GONE.test(outcome.reason) : !siteAnswered(outcome)) {
      await this.saveGuess(site, key, url, 'failed');
      return this.failed(run, fill, key, outcome, startedAt);
    }
    fill.failures = fill.unanswered = 0;
    const finalUrl = outcome.kind === 'page' ? guessedReviewUrl(outcome.url, url, config) : null;
    const page = outcome.kind === 'page' && finalUrl ? parsed(config, outcome.html) : null;
    if (page) await this.readable(site, fill, state);
    if (!page || !finalUrl || !sameGuessedBook(page, book)) {
      await this.saveGuess(site, key, url, 'missed');
      return undefined;
    }
    fill.guessHits++;
    await this.found(run, fill, ready, finalUrl.href, page);
    return undefined;
  }

  private async ask(run: SiteRun, fill: Fill, turn: Turn, ready: ReadyBook): Promise<Stop | undefined> {
    const { site, config } = run;
    const { state, now } = turn;
    const { book, key } = ready;
    fill.asked++;

    const answer = await this.find(run, turn, book);
    if (!answer) {
      run.setAside(key);
      return undefined;
    }
    run.aside.delete(key);
    const result = reviewResultFor(answer.results, config, book);
    if (!result) {
      const searched = !answer.results.length || answer.results.some(({ url }) => isOnSite(url, config));
      await (searched ? this.saveNotReviewed(run, fill, key) : this.saveUnsure(run, fill, key));
      return undefined;
    }
    const wait = run.pageAt - Date.now();
    if (wait > 0) await SYSTEM_CLOCK.sleep(wait);
    // The search and the wait take time.
    if (!(await this.switches())[site]) return { reason: 'off', until: Date.now() + HOUR_MS };
    await this.charge(site, 'pages', now);
    const startedAt = Date.now();
    const outcome = await this.read(run, result.url);
    if (outcome.kind === 'refused') {
      run.setAside(key);
      return this.pause(site, fill, outcome, startedAt);
    }
    if (outcome.kind === 'failed' && GONE.test(outcome.reason)) {
      fill.failures = fill.unanswered = 0;
      await this.saveNotReviewed(run, fill, key);
      return undefined;
    }
    const finalUrl = outcome.kind === 'page' ? siteReviewUrl(outcome.url, config) : null;
    if (outcome.kind !== 'page' || !finalUrl) return this.failed(run, fill, key, outcome, startedAt);
    fill.failures = fill.unanswered = 0;
    const page = parsed(config, outcome.html);
    if (!page) {
      await this.saveFailed(run, fill, key);
      fill.unreadable++;
      if (fill.unreadable < FAILURES_IN_A_ROW) return undefined;
      await this.countBadDay(site, fill, startedAt);
      return { reason: 'unreadable', until: nextUtcDay(Date.now()) };
    }
    await this.readable(site, fill, state);
    if (sameCriticBook(page, book, result)) await this.found(run, fill, ready, finalUrl.href, page);
    else await this.saveNotReviewed(run, fill, key);
    return undefined;
  }

  private async readable(site: CriticSite, fill: Fill, state: SiteState): Promise<void> {
    fill.unreadable = 0;
    fill.readPage = true;
    if (state.pauses || state.badDays) await this.saveState(site, { pausedUntil: 0, pauses: 0 });
  }

  private async found({ site }: SiteRun, fill: Fill, { book, key }: ReadyBook, url: string, page: CriticPage): Promise<void> {
    await this.savePage(site, key, { savedAt: Date.now(), status: 'found', url, page });
    fill.found++;
    if (book.own && criticOpinion(site, url, page).excerpt) await this.tell(fill, book);
  }

  private async failed(run: SiteRun, fill: Fill, key: string, outcome: PageOutcome, startedAt: number): Promise<Stop | undefined> {
    await this.saveFailed(run, fill, key);
    fill.failures++;
    if (!siteAnswered(outcome)) fill.unanswered++;
    return fill.failures < FAILURES_IN_A_ROW ? undefined : this.failing(run.site, fill, startedAt);
  }

  /**
   * Null when the search server or most engines failed, which says nothing about the book. A page of the site among the
   * results shows that some engine did search it, however many others failed.
   */
  private async find(run: SiteRun, { searchUrl, now }: Turn, book: QueuedFeelBook): Promise<WebSearchAnswer | null> {
    await this.charge(run.site, 'searches', now);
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
    }
    const restMs = Math.min(SEARCH_REST_MS * 2 ** this.searchOutages, HOUR_MS);
    this.searchOutages++;
    this.searchRestUntil = Date.now() + restMs;
    // Another error's message can repeat the search words.
    const detail = failure instanceof WebSearchError ? sanitizeLogValue(failure.message) : 'search failed';
    this.logger.warn(
      `[discover.critic_search] [fail] site=${run.site} durationMs=${Date.now() - startedAt} errorClass=${errorClass(failure)} error="${detail}" - critic searches rest for ${restMs / 60_000} minutes`,
    );
    return null;
  }

  private async read(run: SiteRun, url: string): Promise<PageOutcome> {
    try {
      return await this.pages.page(url);
    } catch (error) {
      return { kind: 'failed', reason: errorClass(error) };
    } finally {
      run.pageAt = Date.now() + CRITIC_SPACING_MS;
    }
  }

  /** A site that could not be reached or was down is paused too, but only a refusal counts towards a block. */
  private async pause(site: CriticSite, fill: Fill, outcome: PageOutcome & { kind: 'refused' }, startedAt: number): Promise<Stop> {
    const { reason, status, unread } = outcome;
    const refused = !unread && status !== 503;
    // Read again: an admin may have turned the site off and on while the page was asked for.
    const state = await this.savedState(site);
    const pauses = state.pauses + (refused ? 1 : 0);
    const pausedUntil = Date.now() + CRITIC_PAUSE_MS;
    await this.saveState(site, { ...state, pausedUntil, pauses });
    const off = refused && pauses >= CRITIC_PAUSES_BEFORE_OFF;
    if (off) await this.turnOff(site, 'blocked');
    const detail = status ? `${reason} ${status}` : unread ? 'robots.txt not read' : reason;
    this.logger.warn(
      `[discover.critic_block] [fail] site=${site} durationMs=${Date.now() - startedAt} pauses=${pauses} off=${off} errorClass=${refused ? 'SiteRefused' : 'SiteUnavailable'} error="${detail}" - ${refused ? 'the site refused BookOrbit' : 'the site could not be read'}, so it is ${off ? 'turned off' : 'paused for a day'}`,
    );
    if (!off && (!unread || status)) await this.countBadDay(site, fill, startedAt);
    return { reason: 'refused', until: pausedUntil };
  }

  private async failing(site: CriticSite, fill: Fill, startedAt: number): Promise<Stop> {
    if (!fill.unanswered) await this.countBadDay(site, fill, startedAt);
    const now = Date.now();
    const day = await this.day(site, now);
    const failingFills = (day.failingFills ?? 0) + 1;
    await this.cache.set('feel', DAYS, `${site}:${utcDay(now)}`, { ...day, failingFills });
    return { reason: 'failing', until: failingFills < FAILING_FILLS_PER_DAY ? now + HOUR_MS : nextUtcDay(now) };
  }

  /** Once a UTC day, for a fill that ends on the site's own answers and read no page. */
  private async countBadDay(site: CriticSite, fill: Fill, startedAt: number): Promise<void> {
    if (fill.readPage) return;
    const state = await this.savedState(site);
    const today = utcDay(Date.now());
    if (state.lastBadDay === today) return;
    const badDays = (state.badDays ?? 0) + 1;
    await this.saveState(site, { ...state, badDays, lastBadDay: today });
    if (badDays < CRITIC_BAD_DAYS_BEFORE_OFF) return;
    await this.turnOff(site, 'failing');
    this.logger.warn(
      `[discover.critic_block] [fail] site=${site} durationMs=${Date.now() - startedAt} badDays=${badDays} off=true errorClass=SiteFailing error="no readable page" - the site gave no readable page for days, so it is turned off`,
    );
  }

  private turnOff(site: CriticSite, reason: DiscoverCriticOffReason): Promise<void> {
    return this.changeSettings((switches) =>
      // An admin who turned it off meanwhile keeps their choice.
      Promise.resolve(switches[site] ? { ...switches, [site]: false, offReason: { ...switches.offReason, [site]: reason } } : switches),
    );
  }

  private async tell(fill: Fill, book: QueuedFeelBook): Promise<void> {
    try {
      await this.onSaved?.(book);
    } catch {
      fill.notQueued++;
    }
  }

  private async saveNotReviewed(run: SiteRun, fill: Fill, key: string): Promise<void> {
    await this.savePage(run.site, key, { savedAt: Date.now(), status: 'not reviewed' });
    fill.notReviewed++;
  }

  private async saveUnsure(run: SiteRun, fill: Fill, key: string): Promise<void> {
    await this.savePage(run.site, key, { savedAt: Date.now(), status: 'unsure' });
    fill.unsure++;
  }

  private async saveFailed(run: SiteRun, fill: Fill, key: string): Promise<void> {
    await this.savePage(run.site, key, { savedAt: Date.now(), status: 'failed' });
    fill.failed++;
  }

  private async saveGuess(site: CriticSite, key: string, url: string, result: 'missed' | 'failed'): Promise<void> {
    const saved = (await this.cache.get<SavedGuesses>('feel', GUESSES, `${site}:${key}`)) ?? {};
    await this.cache.set('feel', GUESSES, `${site}:${key}`, { ...saved, [url]: saved[url] ? 'missed' : result });
  }

  private savePage(site: CriticSite, key: string, page: SavedPage): Promise<void> {
    return this.cache.set('feel', PAGES, `${site}:${key}`, page);
  }

  private async savedState(site: CriticSite): Promise<SiteState> {
    return (await this.cache.get<SiteState>('feel', STATE, site)) ?? { pausedUntil: 0, pauses: 0 };
  }

  private saveState(site: CriticSite, state: SiteState): Promise<void> {
    return this.cache.set('feel', STATE, site, state);
  }

  private savedPages(site: CriticSite, keys: string[]): Promise<Map<string, SavedPage>> {
    return this.savedByKey<SavedPage>(PAGES, site, keys);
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

  private async day(site: CriticSite, now: number): Promise<SiteDay> {
    return (await this.cache.get<SiteDay>('feel', DAYS, `${site}:${utcDay(now)}`)) ?? { pages: 0, searches: 0 };
  }

  /** Counted before the request, so one that fails counts too. */
  private async charge(site: CriticSite, kind: 'pages' | 'searches', now: number): Promise<void> {
    const day = await this.day(site, now);
    await this.cache.set('feel', DAYS, `${site}:${utcDay(now)}`, { ...day, [kind]: day[kind] + 1 });
  }

  private logEnd({ site }: SiteRun, fill: Fill, startedAt: number, stop: Stop | undefined, failure: { error: unknown } | undefined): void {
    if (!failure && !fill.asked && !fill.guessed) return;
    const outcome = `site=${site} durationMs=${Date.now() - startedAt} asked=${fill.asked} guessed=${fill.guessed} guessHits=${fill.guessHits} found=${fill.found} notReviewed=${fill.notReviewed} unsure=${fill.unsure} failed=${fill.failed} notQueued=${fill.notQueued}`;
    if (!failure && stop?.reason !== 'unreadable' && stop?.reason !== 'failing') {
      this.logger.debug(`[discover.critic_pages] [end] ${outcome} stopped=${stop?.reason} - critic pages fill ended`);
      return;
    }
    // A database error's message can repeat what was being saved.
    const [name, detail] = failure
      ? [errorClass(failure.error), 'fill failed']
      : stop?.reason === 'unreadable'
        ? ['UnreadablePages', 'three unreadable pages in a row']
        : ['FailedPages', 'three failed pages in a row'];
    this.logger.warn(`[discover.critic_pages] [fail] ${outcome} errorClass=${name} error="${detail}" - critic pages fill stopped early`);
  }
}

/** A stop that books joining the list can end. */
function waitsForBooks({ reason }: Stop): boolean {
  return reason === 'empty' || reason === 'search';
}

/** Found for good, or not reviewed when last looked for within 90 days. */
function answered(page: SavedPage | undefined, now: number): boolean {
  return page?.status === 'found' || (page?.status === 'not reviewed' && page.savedAt + CRITIC_NOT_REVIEWED_MS > now);
}

function parsed(config: CriticSiteConfig, html: string): CriticPage | null {
  try {
    return config.parse(html);
  } catch {
    return null;
  }
}

/** False for a timeout, a failed lookup or a lost connection, which can be our own network. */
function siteAnswered(outcome: PageOutcome): boolean {
  if (outcome.kind === 'failed') return outcome.reason.startsWith('status ');
  return outcome.kind !== 'skipped' || (outcome.reason !== 'address' && outcome.reason !== 'goodreads_budget');
}

function nextUtcDay(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
