import { setTimeout as pause } from 'node:timers/promises';

import { Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';

import { chunk } from '../../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { LOOKUP_SPACING_MS } from '../awards/award-refresh.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DiscoverTitlesService } from '../discover-titles.service';
import { DAY_MS, DISCOVER_RETRY_MS, PASS_GAP_MS } from '../discover.constants';
import { FeelService, lacksAnswers, type FeelProgress, type QueuedFeelBook } from '../feel/feel.service';
import { isOfferedTitle, opensItsSeries, primarySeries } from '../pipeline/pick-filter';
import type { BookRecord } from '../pipeline/book-record';
import { workKey } from '../pipeline/work-identity';
import { normalizeDiscoverAsin, type DiscoverTitle } from '../providers/audible-similar.client';
import { DiscoverSourceError } from '../providers/discover-source';
import { BookVectorsService, type VectorBook } from '../tastes/book-vectors.service';
import { TasteSettingsService } from '../tastes/taste-settings.service';
import type { Candidate } from './candidate-order';
import { LibraryListsService, type DueList, type FillPlan } from './library-lists.service';
import { ReadyBuildsService } from './ready-builds.service';
import { CANDIDATE_PAGE, CandidateTitles, vectorBook, type SavedCandidate, type TitledCandidate } from './candidate-titles.service';

export const TITLES_PER_PASS = 40;
export const LISTS_PER_PASS = 40;
/** How many of these may wait for a record at once, and as many of the readers' own books. */
export const QUEUED_PER_PASS = 100;
export const VECTORS_PER_PASS = 100;
/** With this many failed lookups in a row it is not the books that are wrong. */
const MAX_FAILED_IN_ROW = 5;
const NOT_FOUND_RETRY_MS = 30 * DAY_MS;
const MINUTE_MS = 60_000;
const PASS_LEASE_MS = 20 * MINUTE_MS;
/** For all of a pass's lookups, and for each kind of them. */
const LOOKUPS_BUDGET_MS = 10 * MINUTE_MS;
const LOOKUP_STEP_BUDGET_MS = 5 * MINUTE_MS;
const NO_PLAN: FillPlan = { readers: [], own: [], lists: [] };
/** In whose lease the hour after a refusal is kept. */
const LOOKUPS_LEASE = 'candidate-lookups';
/** With nothing left to do, new award years and lists are looked for this often. */
export const IDLE_GAP_MS = 60 * MINUTE_MS;

type Named = Pick<TitledCandidate, 'work' | 'title'>;

interface PassCounts {
  titlesDue: number;
  titles: number;
  titlesMissing: number;
  listsDue: number;
  lists: number;
  listsEmpty: number;
  failed: number;
  queuedOwn: number;
  queued: number;
  recordsLeft: number;
  answersLeft: number;
  vectors: number;
  vectorsLeft: number;
  builds: number;
}

/** A book that lacks vectors, and whose own it is. */
interface LackingBook {
  book: VectorBook;
  readers: number[];
}

/** What a look through the books found, so that none is counted or queued twice. */
interface BookScan {
  seen: Set<string>;
  lacking: LackingBook[];
}

/**
 * Gets books ready to be compared with a reader's tastes, some at a time: the readers' own first, then those beside them
 * on the library's lists, then award and list books. Each needs its record, by way of the feel queue, and its vectors. The
 * lookups at Audible, for "also bought" lists and store titles, come last in a pass, so a slow Audible holds nothing back.
 * What is saved says what is left, so a restart goes on from there. The feel warm-up starts it each minute; a lease spaces
 * the passes.
 */
@Injectable()
export class CandidateFillService implements OnModuleDestroy {
  private readonly logger = new Logger(CandidateFillService.name);
  /** Books whose own lookup failed, until they may be tried again, so they do not take every pass's turns. */
  private readonly failedUntil = new Map<string, number>();
  private running = false;
  private stopping = false;
  private heldUntil: Date | null = null;
  private nextLookupAt = 0;

  constructor(
    private readonly candidates: CandidateTitles,
    private readonly titles: DiscoverTitlesService,
    private readonly feel: FeelService,
    private readonly vectors: BookVectorsService,
    private readonly tastes: TasteSettingsService,
    private readonly providers: ProviderConfigService,
    private readonly cache: DiscoverStoreRepository,
    @Optional() private readonly library?: LibraryListsService,
    @Optional() private readonly readyBuilds?: ReadyBuildsService,
  ) {}

  /** Gives the lease back, or no pass could start until it ran out. The pass in hand ends after its current step. */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    const startedAt = Date.now();
    await this.release(new Date()).catch((error: unknown) => {
      this.logFailure('operation=shutdown', startedAt, error, 'Could not give back the candidate pass');
    });
  }

  /** Starts a pass without waiting for it, if none runs and the last one is long enough ago. */
  resume(): void {
    void this.turn();
  }

  async turn(): Promise<void> {
    if (this.running || this.stopping) return;
    this.running = true;
    const startedAt = Date.now();
    try {
      const until = new Date(startedAt + PASS_LEASE_MS);
      if (!(await this.cache.claimLease('feel', 'lease', 'candidates', new Date(startedAt), until))) return;
      this.heldUntil = until;
      let gap = PASS_GAP_MS;
      try {
        gap = await this.pass(startedAt);
      } finally {
        await this.release(new Date(Date.now() + gap));
      }
    } catch (error) {
      this.logFailure('operation=pass', startedAt, error, 'Could not finish a candidate pass');
    } finally {
      this.running = false;
    }
  }

  /** Returns how long to wait for the next pass. */
  private async pass(startedAt: number): Promise<number> {
    const { audible } = await this.providers.getConfig();
    // Looked again at the next tick, so that reading starts as soon as the engine is switched on.
    if (!(await this.tastes.matchModel())) return 0;
    if (!audible.enabled || !(await this.feel.aiOn())) return PASS_GAP_MS;
    this.logger.debug(`[discover.candidates] [start] titles=${TITLES_PER_PASS} lists=${LISTS_PER_PASS} - candidate pass started`);
    const now = new Date(startedAt);
    const candidates = await this.candidates.catalog(now);
    const saved = await this.candidates.saved(candidates);
    const plan = (await this.library?.plan(now)) ?? NO_PLAN;
    const region = normalizeAudibleDomain(audible.domain);
    for (const [key, until] of this.failedUntil) if (until <= startedAt) this.failedUntil.delete(key);
    const counts: PassCounts = {
      titlesDue: 0,
      titles: 0,
      titlesMissing: 0,
      listsDue: 0,
      lists: 0,
      listsEmpty: 0,
      failed: 0,
      queuedOwn: 0,
      queued: 0,
      recordsLeft: 0,
      answersLeft: 0,
      vectors: 0,
      vectorsLeft: 0,
      builds: 0,
    };

    await this.fillBooks(candidates, saved, plan, counts);
    const store = this.stopping ? 'stopping' : await this.lookUps(candidates, saved, plan.lists, region, counts);
    const ai = (await this.feel.aiReady()) ? 'ready' : (await this.feel.budgetLeft()) ? 'waiting' : 'budget_spent';
    this.logEnd(startedAt, plan, candidates.length, counts, this.feel.takeProgress(), ai, store);
    const busy = counts.titlesDue || counts.listsDue || counts.queuedOwn || counts.queued || counts.vectors || ai !== 'ready';
    return busy ? PASS_GAP_MS : IDLE_GAP_MS;
  }

  private logEnd(startedAt: number, plan: FillPlan, candidates: number, counts: PassCounts, done: FeelProgress, ai: string, store: string): void {
    const fields = [
      `durationMs=${Date.now() - startedAt} readers=${plan.readers.length} own=${plan.own.length} candidates=${candidates}`,
      `lists=${counts.lists} listsEmpty=${counts.listsEmpty} listsLeft=${counts.listsDue - counts.lists - counts.listsEmpty}`,
      `titles=${counts.titles} titlesMissing=${counts.titlesMissing} titlesLeft=${counts.titlesDue - counts.titles - counts.titlesMissing}`,
      `failed=${counts.failed} hardcover=${done.hardcover} queuedOwn=${counts.queuedOwn} queued=${counts.queued}`,
      `records=${done.records} recordsLeft=${counts.recordsLeft} answers=${done.answers} answersLeft=${counts.answersLeft}`,
      `vectors=${counts.vectors} vectorsLeft=${counts.vectorsLeft} builds=${counts.builds} ai=${ai} audible=${store}`,
    ];
    this.logger.log(`[discover.candidates] [end] ${fields.join(' ')} - candidate pass finished`);
  }

  /** The lists of liked books, then titles, then the other lists. After a refusal Audible is left alone for an hour, a restart included. */
  private async lookUps(
    candidates: Candidate[],
    saved: Map<string, SavedCandidate>,
    wanted: DueList[],
    region: string,
    counts: PassCounts,
  ): Promise<'ok' | 'refused' | 'resting'> {
    const now = Date.now();
    const titles = candidates.filter(({ key }) => !this.failedUntil.has(key) && isDue(saved.get(key), region, now));
    const lists = ((await this.library?.due(wanted, region, now)) ?? []).filter(({ id }) => !this.failedUntil.has(id));
    counts.titlesDue = titles.length;
    counts.listsDue = lists.length;
    if (!titles.length && !lists.length) return 'ok';
    if (!(await this.cache.claimLease('feel', 'lease', LOOKUPS_LEASE, new Date(now), new Date(now)))) return 'resting';

    const deadline = now + LOOKUPS_BUDGET_MS;
    const liked = lists.filter(({ likedBy }) => likedBy.length).slice(0, LISTS_PER_PASS);
    const others = lists.filter(({ likedBy }) => !likedBy.length).slice(0, LISTS_PER_PASS - liked.length);
    const available =
      (await this.fillLists(liked, region, counts, deadline)) &&
      (await this.resolveTitles(titles.slice(0, TITLES_PER_PASS), saved, region, counts, deadline)) &&
      (await this.fillLists(others, region, counts, deadline));
    if (available) return 'ok';
    const refusedAt = Date.now();
    await this.cache.claimLease('feel', 'lease', LOOKUPS_LEASE, new Date(refusedAt), new Date(refusedAt + DISCOVER_RETRY_MS));
    return 'refused';
  }

  private resolveTitles(
    due: Candidate[],
    saved: Map<string, SavedCandidate>,
    region: string,
    counts: PassCounts,
    deadline: number,
  ): Promise<boolean> {
    return this.lookUpEach(
      due,
      ({ key }) => `workKey=${key}`,
      ({ key }) => key,
      counts,
      deadline,
      async (candidate) => {
        const row: SavedCandidate = { title: await this.offered(candidate, region), region, checkedAt: Date.now() };
        await this.candidates.save(candidate.key, row);
        saved.set(candidate.key, row);
        if (row.title) counts.titles++;
        else counts.titlesMissing++;
      },
    );
  }

  private fillLists(due: DueList[], region: string, counts: PassCounts, deadline: number): Promise<boolean> {
    return this.lookUpEach(
      due,
      ({ id }) => `listId=${id}`,
      ({ id }) => id,
      counts,
      deadline,
      async (list) => {
        if (await this.library!.lookUp(list, region, () => this.takeTurn())) counts.lists++;
        else counts.listsEmpty++;
      },
    );
  }

  /** False once lookups fail one after another or Audible asks for fewer. */
  private async lookUpEach<T>(
    due: readonly T[],
    fieldsOf: (one: T) => string,
    keyOf: (one: T) => string,
    counts: PassCounts,
    passDeadline: number,
    lookUp: (one: T) => Promise<void>,
  ): Promise<boolean> {
    const deadline = Math.min(passDeadline, Date.now() + LOOKUP_STEP_BUDGET_MS);
    let failedInRow = 0;
    for (const one of due) {
      await this.takeTurn();
      if ((await this.halted()) || Date.now() >= deadline) break;
      const startedAt = Date.now();
      try {
        await lookUp(one);
        failedInRow = 0;
      } catch (error) {
        counts.failed++;
        const source = error instanceof DiscoverSourceError ? error : null;
        this.logFailure(`${fieldsOf(one)} scope=${source?.scope ?? 'other'}`, startedAt, error, 'Could not look up a candidate');
        if (source?.throttled) return false;
        this.failedUntil.set(keyOf(one), Date.now() + DAY_MS);
        if (++failedInRow === MAX_FAILED_IN_ROW) return false;
      }
    }
    return true;
  }

  /** The edition to offer: the book itself, or the first of its series. Null when Audible sells neither. */
  private async offered({ work, audibleId }: Candidate, region: string): Promise<DiscoverTitle | null> {
    const title = await this.titles.matchTitle({ ...work, audibleId }, region);
    if (!title || !isOfferedTitle(title)) return null;
    const series = primarySeries(title);
    if (opensItsSeries(title)) return title;
    if (!series?.asin) return null;
    const first = (await this.titles.firstInSeries(series.asin, region)).filter(isOfferedTitle);
    return first.sort((a, b) => b.ratingCount - a.ratingCount)[0] ?? null;
  }

  /** The books of the library's lists, then the award and list books, those with saved reader reviews first in each page. */
  private async *pages(candidates: Candidate[], saved: Map<string, SavedCandidate>, wanted: DueList[]): AsyncGenerator<Named[]> {
    if (this.library) yield* this.library.worthARecord(wanted);
    for await (const page of this.candidates.pages(candidates, saved)) {
      const byKey = new Map(page.map((candidate) => [workKey(candidate.work), candidate]));
      const keys = [...byKey.keys()];
      yield ((await this.library?.reviewedFirst(keys)) ?? keys).map((key) => byKey.get(key)!);
    }
  }

  /** Queues books for what their records lack and saves missing vectors, best books first, and counts what is left of either. */
  private async fillBooks(candidates: Candidate[], saved: Map<string, SavedCandidate>, plan: FillPlan, counts: PassCounts): Promise<void> {
    const scan: BookScan = { seen: new Set(), lacking: [] };
    for (const page of chunk(plan.own, CANDIDATE_PAGE)) {
      const records = await this.feel.records(page.map(({ book }) => book));
      const unfinished: QueuedFeelBook[] = [];
      const known: LackingBook[] = [];
      for (const { book, seriesName, readers } of page) {
        const record = records.get(workKey(book));
        this.tally(scan, workKey(book), record, counts);
        if (!record || record.known === 'blurb' || lacksAnswers(record)) unfinished.push(book);
        if (record) known.push({ book: { work: book, seriesName, record }, readers });
      }
      counts.queuedOwn += await this.queueSome(unfinished, counts.queuedOwn, { behindOwn: true });
      await this.addLacking(scan, known, counts);
      if (await this.halted()) return;
    }
    for await (const found of this.pages(candidates, saved, plan.lists)) {
      const page = found.filter(({ work }) => !scan.seen.has(workKey(work)));
      const works = page.map(({ work }) => work);
      const [records, due] = [await this.feel.records(works), await this.feel.candidatesDue(works)];
      const known: LackingBook[] = [];
      for (const candidate of page) {
        const record = records.get(workKey(candidate.work));
        this.tally(scan, workKey(candidate.work), record, counts);
        if (record) known.push({ book: vectorBook(candidate, record), readers: [] });
      }
      const waiting = page.filter(({ work }) => due.has(workKey(work))).map(queuedBook);
      counts.queued += await this.queueSome(waiting, counts.queued, { last: true });
      await this.addLacking(scan, known, counts);
      if (await this.halted()) return;
    }
    // Vectors are not among the day's counted calls, so only the month's budget stops them.
    if (scan.lacking.length && (await this.feel.budgetLeft())) await this.fillVectors(scan.lacking, plan.readers, counts);
  }

  private tally({ seen }: BookScan, key: string, record: BookRecord | undefined, counts: PassCounts): void {
    seen.add(key);
    if (!record) counts.recordsLeft++;
    else if (lacksAnswers(record)) counts.answersLeft++;
  }

  /** Goes on past books the queue does not take, until as many as a pass may queue are. */
  private async queueSome(books: QueuedFeelBook[], before: number, options: { last?: boolean; behindOwn?: boolean }): Promise<number> {
    let queued = 0;
    for (const part of chunk(books, QUEUED_PER_PASS)) {
      const room = QUEUED_PER_PASS - before - queued;
      if (room <= 0) break;
      queued += await this.feel.queue(part.slice(0, room), options);
    }
    return queued;
  }

  private async addLacking({ lacking }: BookScan, known: LackingBook[], counts: PassCounts): Promise<void> {
    const missing = new Set((await this.vectors.missing(known.map(({ book }) => book))).map(({ work }) => workKey(work)));
    counts.vectorsLeft += missing.size;
    const room = VECTORS_PER_PASS - lacking.length;
    if (room > 0) lacking.push(...known.filter(({ book }) => missing.has(workKey(book.work))).slice(0, room));
  }

  private async fillVectors(lacking: LackingBook[], readers: number[], counts: PassCounts): Promise<void> {
    const books = lacking.map(({ book }) => book);
    counts.vectors = (await this.vectors.fill(books)).saved;
    if (!counts.vectors) return;
    counts.vectorsLeft -= counts.vectors;
    const missing = new Set((await this.vectors.missing(books)).map(({ work }) => workKey(work)));
    const own = new Map<number, number>();
    let others = 0;
    for (const { book, readers: whose } of lacking) {
      if (missing.has(workKey(book.work))) continue;
      if (!whose.length) others++;
      for (const reader of whose) own.set(reader, (own.get(reader) ?? 0) + 1);
    }
    counts.builds = (await this.readyBuilds?.add(readers, own, others, Date.now())) ?? 0;
  }

  /** Shut down, or switched off since the pass began. */
  private async halted(): Promise<boolean> {
    return this.stopping || !(await this.tastes.matchModel().catch(() => null));
  }

  private async takeTurn(): Promise<void> {
    const turn = Math.max(Date.now(), this.nextLookupAt);
    this.nextLookupAt = turn + LOOKUP_SPACING_MS;
    if (turn > Date.now()) await pause(turn - Date.now(), undefined, { ref: false });
  }

  private async release(next: Date): Promise<void> {
    const held = this.heldUntil;
    this.heldUntil = null;
    if (held) await this.cache.releaseLease('feel', 'lease', 'candidates', held, next);
  }

  private logFailure(fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[discover.candidates] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`,
    );
  }
}

function isDue(saved: SavedCandidate | undefined, region: string, now: number): boolean {
  return !saved || saved.region !== region || (saved.title === null && now - saved.checkedAt >= NOT_FOUND_RETRY_MS);
}

/** Under the title its record is looked up by later. */
export function queuedBook({ work, title }: Named): QueuedFeelBook {
  return {
    ...work,
    description: title.description,
    genres: [...new Set(title.genres.flat())],
    audibleId: normalizeDiscoverAsin(title.asin),
    candidate: true,
    // Built only by the pass, which runs while on: queued just as the switch goes off, it is not read.
    queuedWhileOn: true,
  };
}
