import { isEligibleMonitoredUser } from './monitored-user.utils';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { isAutoDownload, isWorkVisible, MONITORED_FORMATS } from '@bookorbit/types';
import type { MonitoredAuthorConfig, MonitoredFormat, MonitoredWork } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookRequestCompanionLinkService } from '../book-request/book-request-companion-link.service';
import { BookRequestService } from '../book-request/book-request.service';
import { MonitoredStoreService } from './monitored-store.service';
import { releaseDateRange } from './release-window';

type AutoRequestOptions = { autoGrab?: boolean; deferAutomation?: boolean; sourceIds?: number[] | null };
type FormatOptions = (format: MonitoredFormat) => AutoRequestOptions | undefined;
type FanOutResult = { created: number; skipped: number; failed: number };
type Candidate = { work: MonitoredWork; format: MonitoredFormat; releaseStart: string };

export type ThrottledSubmitOutcome<C, T> =
  | { candidate: C; status: 'fulfilled'; value: T }
  | { candidate: C; status: 'rejected'; reason: unknown; destinationRefusal: boolean }
  | { candidate: C; status: 'stopped' };

const FAN_OUT_CONCURRENCY = 3;
const DESTINATION_ERROR_CODES = new Set(['SUBMIT_DESTINATION_REQUIRED', 'SUBMIT_DEFAULT_LIBRARY_UNREACHABLE']);

/** Whether a monitor files a request for this work and format on its own: the book's override, else the author's mode; never while paused or not watching the format. */
export function isAutoFormat(monitor: MonitoredAuthorConfig, work: MonitoredWork, format: MonitoredFormat): boolean {
  const mode = monitor.formats[format].mode;
  return !monitor.paused && mode !== 'off' && isAutoDownload(mode, work.autoDownload?.[format]);
}

/** Everything that makes a (work, format) requestable apart from its release date. */
export function isRequestable(work: MonitoredWork, format: MonitoredFormat): boolean {
  return (
    isWorkVisible(work) &&
    work.monitorState === 'monitoring' &&
    work.monitorFormats?.[format] !== false &&
    !work.ownedFormats.includes(format) &&
    work.matchedBookIds?.[format] == null &&
    // An unanswered possible match may be this very book, and grabbing it would file a duplicate.
    work.possibleMatches?.[format] == null &&
    work.requestIds[format] == null
  );
}

/**
 * A day-precise date is due from that day. A month or year date is due only once its whole range
 * has passed, the same rule as the watcher's `releaseDueSql`: a request filed on the first of a
 * month-dated book searches trackers for weeks for a book that is not out.
 */
export function releaseDue(range: { start: string; end: string }, today: string): boolean {
  return range.start === range.end ? range.start <= today : range.end < today;
}

export function isDestinationRefusal(error: unknown): boolean {
  if (!(error instanceof BadRequestException)) return false;
  const response = error.getResponse();
  if (typeof response !== 'object' || response === null || !('errorCode' in response)) return false;
  return DESTINATION_ERROR_CODES.has(String(response.errorCode));
}

/**
 * Runs `submit` over the candidates a few at a time, in order. Only the first chunk may start
 * automation straight away (`deferred` is true after it), so one pass cannot fire a burst of
 * searches. A destination refusal means every later candidate of that format would be refused the
 * same way, so they are stopped rather than submitted.
 */
export async function submitThrottled<C extends { format: MonitoredFormat }, T>(
  candidates: C[],
  submit: (candidate: C, deferred: boolean) => Promise<T>,
): Promise<ThrottledSubmitOutcome<C, T>[]> {
  const outcomes: ThrottledSubmitOutcome<C, T>[] = [];
  const stoppedFormats = new Set<MonitoredFormat>();
  for (let chunkStart = 0; chunkStart < candidates.length; chunkStart += FAN_OUT_CONCURRENCY) {
    const chunk = candidates.slice(chunkStart, chunkStart + FAN_OUT_CONCURRENCY).map((candidate, offset) => ({
      candidate,
      deferred: chunkStart + offset >= FAN_OUT_CONCURRENCY,
    }));
    const active = chunk.filter(({ candidate }) => !stoppedFormats.has(candidate.format));
    const results = await Promise.allSettled(active.map(({ candidate, deferred }) => submit(candidate, deferred)));
    const settled = new Map(active.map((entry, index) => [entry, results[index]]));
    for (const entry of chunk) {
      const { candidate } = entry;
      const result = settled.get(entry);
      if (!result) {
        outcomes.push({ candidate, status: 'stopped' });
      } else if (result.status === 'fulfilled') {
        outcomes.push({ candidate, status: 'fulfilled', value: result.value });
      } else {
        const destinationRefusal = isDestinationRefusal(result.reason);
        if (destinationRefusal) stoppedFormats.add(candidate.format);
        outcomes.push({ candidate, status: 'rejected', reason: result.reason, destinationRefusal });
      }
    }
  }
  return outcomes;
}

/**
 * `submitThrottled` with a work's due formats handed over together, so both formats of one work can
 * be filed as one pair rather than as two unrelated requests racing each other. `submit` settles
 * each member on its own, so one format refused still leaves the other filed. Outcomes come back
 * per format, in the shape the callers already count and report, and a destination refusal stops
 * that format for the rest of the pass as it does there.
 */
export async function submitThrottledByWork<C extends { format: MonitoredFormat; work: { id: string } }, T>(
  candidates: C[],
  submit: (members: C[], deferred: boolean) => Promise<PromiseSettledResult<T>[]>,
): Promise<ThrottledSubmitOutcome<C, T>[]> {
  const byWork = new Map<string, C[]>();
  for (const candidate of candidates) {
    const members = byWork.get(candidate.work.id);
    if (members) members.push(candidate);
    else byWork.set(candidate.work.id, [candidate]);
  }
  const stoppedFormats = new Set<MonitoredFormat>();
  let offset = 0;
  const groups = [...byWork.values()].map((members) => {
    const group = { format: members[0]!.format, members, offset };
    offset += members.length;
    return group;
  });
  const settled = await submitThrottled(groups, async ({ members, offset: start }): Promise<ThrottledSubmitOutcome<C, T>[]> => {
    const live = members.filter((member) => !stoppedFormats.has(member.format));
    // Counted per request rather than per work, so a pass of pairs starts no more searches at once than one of singles.
    const deferred = start + members.length > FAN_OUT_CONCURRENCY;
    const results: PromiseSettledResult<T>[] =
      live.length === 0 ? [] : await submit(live, deferred).catch((reason: unknown) => live.map(() => ({ status: 'rejected' as const, reason })));
    return members.map((candidate) => {
      const result = results[live.indexOf(candidate)];
      if (!result) return { candidate, status: 'stopped' };
      if (result.status === 'fulfilled') return { candidate, status: 'fulfilled', value: result.value };
      const destinationRefusal = isDestinationRefusal(result.reason);
      if (destinationRefusal) stoppedFormats.add(candidate.format);
      return { candidate, status: 'rejected', reason: result.reason, destinationRefusal };
    });
  });
  return settled.flatMap((outcome) => (outcome.status === 'fulfilled' ? outcome.value : []));
}

function otherFormat(format: MonitoredFormat): MonitoredFormat {
  return format === 'ebook' ? 'audiobook' : 'ebook';
}

function sameSources(left: AutoRequestOptions | undefined, right: AutoRequestOptions | undefined): boolean {
  const a = left?.sourceIds;
  const b = right?.sourceIds;
  // `undefined` leaves a joined request's sources alone and `null` clears them, so the two differ.
  if (a == null || b == null) return a === b;
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function isTargetBookRefusal(error: unknown): boolean {
  if (!(error instanceof BadRequestException)) return false;
  const response = error.getResponse();
  return typeof response === 'object' && response !== null && 'errorCode' in response && String(response.errorCode).startsWith('SUBMIT_TARGET_BOOK_');
}

@Injectable()
export class MonitoredAutoRequestService {
  private readonly logger = new Logger(MonitoredAutoRequestService.name);

  constructor(
    private readonly bookRequests: BookRequestService,
    private readonly store: MonitoredStoreService,
    private readonly companionLinks: BookRequestCompanionLinkService,
  ) {}

  /**
   * Files the formats of one work that are due together, settling each format on its own. Both at
   * once become one ebook and audiobook pair, the same as asking for "both" on the request form, so
   * they land as one book. A pair is refused as a whole, so a refused pair falls back to one format
   * at a time, each seeing the request the one before it filed; that keeps a format whose
   * destination is broken from holding back the other one.
   */
  async submitWork(
    user: RequestUser,
    monitor: MonitoredAuthorConfig,
    work: MonitoredWork,
    formats: readonly MonitoredFormat[],
    optionsFor: FormatOptions = () => undefined,
  ): Promise<PromiseSettledResult<MonitoredWork>[]> {
    if (new Set(formats).size === 2 && sameSources(optionsFor('ebook'), optionsFor('audiobook'))) {
      const startedAt = Date.now();
      let requestIds: Record<MonitoredFormat, number> | null = null;
      try {
        requestIds = await this.submitWorkPair(user, monitor, work, { ...optionsFor('ebook'), ...optionsFor('audiobook') });
      } catch (error) {
        const errorClass = error instanceof Error ? error.name : 'Error';
        const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        this.logger.warn(
          `[monitored.autorequest.pair] [fail] workId="${sanitizeLogValue(work.id)}" durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - pair refused, filing each format on its own`,
        );
      }
      if (requestIds !== null) {
        // Outside the fallback: the pair exists by now, so a failed write is reported, not refiled.
        const persisted = await this.persistRequestIds(work, requestIds, user).then(
          (value): PromiseSettledResult<MonitoredWork> => ({ status: 'fulfilled', value }),
          (reason: unknown): PromiseSettledResult<MonitoredWork> => ({ status: 'rejected', reason }),
        );
        return formats.map(() => persisted);
      }
    }
    const results: PromiseSettledResult<MonitoredWork>[] = [];
    let current = work;
    for (const format of formats) {
      try {
        current = await this.submitWorkRequest(user, monitor, current, format, optionsFor(format));
        results.push({ status: 'fulfilled', value: current });
      } catch (reason) {
        results.push({ status: 'rejected', reason });
      }
    }
    return results;
  }

  private async submitWorkPair(
    user: RequestUser,
    monitor: MonitoredAuthorConfig,
    work: MonitoredWork,
    opts: AutoRequestOptions,
  ): Promise<Record<MonitoredFormat, number>> {
    const half = (format: MonitoredFormat) => ({
      ...(monitor.formats[format].libraryId ? { targetLibraryId: monitor.formats[format].libraryId } : {}),
      ...(monitor.formats[format].folderId ? { targetFolderId: monitor.formats[format].folderId } : {}),
    });
    const result = await this.bookRequests.submitPair(
      { ...this.workFields(monitor, work, opts), ebook: half('ebook'), audiobook: half('audiobook') },
      user,
    );
    return { ebook: result.ebook.request.id, audiobook: result.audiobook.request.id };
  }

  private workFields(monitor: MonitoredAuthorConfig, work: MonitoredWork, opts: AutoRequestOptions) {
    const seriesIndexValue = work.seriesIndex == null ? Number.NaN : Number.parseFloat(work.seriesIndex);
    return {
      userId: monitor.ownerUserId,
      title: work.title,
      ...(work.subtitle ? { subtitle: work.subtitle } : {}),
      authors: [monitor.authorName],
      ...(work.seriesName ? { seriesName: work.seriesName } : {}),
      ...(Number.isInteger(seriesIndexValue) && seriesIndexValue >= 0 ? { seriesIndex: seriesIndexValue } : {}),
      ...(work.releaseYear ? { publishedYear: work.releaseYear } : {}),
      ...(work.coverUrl ? { coverUrl: work.coverUrl } : {}),
      providerKey: 'hardcover',
      providerId: work.providerWorkIds.hardcover,
      ...(opts.autoGrab !== undefined ? { autoGrab: opts.autoGrab } : {}),
      ...(opts.sourceIds !== undefined ? { sourceIds: opts.sourceIds } : {}),
      ...(opts.deferAutomation !== undefined ? { deferAutomation: opts.deferAutomation } : {}),
    };
  }

  /**
   * Files one format of a work. When the other format is already a library book in the library this
   * format is configured for, the request is pointed at that book, the same as requesting the
   * missing format from the book's page, so the files join it rather than landing as a second book.
   * When the other format is still on its way, the two requests are paired so whichever lands second
   * joins the first.
   */
  async submitWorkRequest(
    user: RequestUser,
    monitor: MonitoredAuthorConfig,
    work: MonitoredWork,
    format: MonitoredFormat,
    opts: AutoRequestOptions = {},
  ): Promise<MonitoredWork> {
    const formatConfig = monitor.formats[format];
    const other = otherFormat(format);
    const partnerId = work.requestIds[other] ?? null;
    const ownedBookId = await this.joinableBook(work, other, partnerId, formatConfig.libraryId ?? null);
    const dto = {
      ...this.workFields(monitor, work, opts),
      mediaKind: format,
      ...(formatConfig.libraryId ? { targetLibraryId: formatConfig.libraryId } : {}),
      ...(formatConfig.folderId ? { targetFolderId: formatConfig.folderId } : {}),
    };
    let result;
    try {
      result = await this.bookRequests.submit(ownedBookId === null ? dto : { ...dto, targetBookId: ownedBookId }, user);
    } catch (error) {
      // A book this person cannot reach, or that gained the format meanwhile, is not worth losing the request over.
      if (ownedBookId === null || !isTargetBookRefusal(error)) throw error;
      result = await this.bookRequests.submit(dto, user);
    }

    if (ownedBookId === null && partnerId !== null) await this.linkPartner(work, format, result.request.id, partnerId);
    return this.persistRequestIds(work, { [format]: result.request.id }, user);
  }

  /**
   * The library book holding the other format, if this format may join it. The work's match is
   * refreshed on its own schedule, so a partner request that has already landed is asked as well.
   */
  private async joinableBook(
    work: MonitoredWork,
    other: MonitoredFormat,
    partnerId: number | null,
    libraryId: number | null,
  ): Promise<number | null> {
    const bookId = work.matchedBookIds?.[other] ?? (partnerId === null ? null : await this.companionLinks.findLandedBook(partnerId));
    if (bookId == null) return null;
    return (await this.companionLinks.canJoin(bookId, libraryId)) ? bookId : null;
  }

  private async linkPartner(work: MonitoredWork, format: MonitoredFormat, requestId: number, partnerId: number): Promise<void> {
    const startedAt = Date.now();
    try {
      const linked = await this.companionLinks.linkToLivePartner(requestId, partnerId);
      if (!linked) {
        this.logger.log(
          `[monitored.autorequest.pair] [end] workId="${sanitizeLogValue(work.id)}" format=${format} requestId=${requestId} partnerId=${partnerId} linked=false - the other format's request is settled or paired elsewhere, so this one was left unpaired`,
        );
      }
    } catch (error) {
      // Unpaired, the request still downloads; it may just land as a book of its own.
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[monitored.autorequest.pair] [fail] workId="${sanitizeLogValue(work.id)}" format=${format} requestId=${requestId} partnerId=${partnerId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - could not pair the request with the other format`,
      );
    }
  }

  private async persistRequestIds(
    work: MonitoredWork,
    requestIds: Partial<Record<MonitoredFormat, number>>,
    user: RequestUser,
  ): Promise<MonitoredWork> {
    const patch = { requestIds };
    try {
      return await this.store.updateWorkUserState(work.id, patch, user);
    } catch {
      // The request row already exists, so losing this write drops the terminal-id block and a
      // cancelled request could be refiled by a later fan-out. Retry once, then log the request id
      // so the link is recoverable; while the request stays active, submit dedupe folds re-submits.
      try {
        return await this.store.updateWorkUserState(work.id, patch, user);
      } catch (error) {
        const errorClass = error instanceof Error ? error.name : 'Error';
        const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        const ids = Object.entries(requestIds)
          .map(([format, id]) => `${format}RequestId=${id}`)
          .join(' ');
        this.logger.warn(
          `[monitored.autorequest.persist] [fail] workId="${sanitizeLogValue(work.id)}" ${ids} errorClass=${errorClass} error="${message}" - request id not persisted to monitored work`,
        );
        throw error;
      }
    }
  }

  async fanOut(monitor: MonitoredAuthorConfig, works: MonitoredWork[], user: RequestUser): Promise<FanOutResult> {
    if (monitor.paused || !isEligibleMonitoredUser(user)) return { created: 0, skipped: 0, failed: 0 };

    let skipped = 0;
    const today = new Date().toISOString().slice(0, 10);
    const addedDay = monitor.addedAt.slice(0, 10);
    const candidates: Candidate[] = [];

    for (const work of works) {
      for (const format of MONITORED_FORMATS) {
        if (!isAutoFormat(monitor, work, format)) continue;
        const releaseDate = format === 'ebook' ? work.ebookReleaseDate : work.audioReleaseDate;
        const precision = format === 'ebook' ? work.ebookDatePrecision : work.audioDatePrecision;
        const range = releaseDate ? releaseDateRange(releaseDate, precision) : null;
        const windowed = monitor.formats[format].mode === 'auto-upcoming' && work.autoDownload?.[format] !== true;
        const qualifies = isRequestable(work, format) && range !== null && releaseDue(range, today) && (!windowed || range.end >= addedDay);
        if (qualifies && range) candidates.push({ work, format, releaseStart: range.start });
        else skipped++;
      }
    }

    candidates.sort((left, right) => right.releaseStart.localeCompare(left.releaseStart));
    if (candidates.length === 0) return { created: 0, skipped, failed: 0 };

    const startedAt = Date.now();
    this.logger.log(
      `[monitored.autorequest.fan_out] [start] monitorId="${sanitizeLogValue(monitor.id)}" userId=${user.id} candidates=${candidates.length} ebookMode=${monitor.formats.ebook.mode} audiobookMode=${monitor.formats.audiobook.mode} - auto-request fan-out started`,
    );

    let created = 0;
    let failed = 0;
    try {
      const outcomes = await submitThrottledByWork(candidates, (members, deferred) =>
        this.submitWork(
          user,
          monitor,
          members[0]!.work,
          members.map((member) => member.format),
          // The auto_grab override feeds findDueForResearch even when instance auto-search is off; operators disable monitoring to stop that spend.
          () => ({ autoGrab: true, ...(deferred ? { deferAutomation: true } : {}) }),
        ),
      );
      const refusalLogged = new Set<MonitoredFormat>();
      for (const outcome of outcomes) {
        if (outcome.status === 'fulfilled') {
          created++;
        } else if (outcome.status === 'stopped') {
          skipped++;
        } else {
          failed++;
          if (outcome.destinationRefusal && refusalLogged.has(outcome.candidate.format)) continue;
          if (outcome.destinationRefusal) refusalLogged.add(outcome.candidate.format);
          this.logSubmitFailure(monitor.id, outcome.candidate, outcome.reason);
        }
      }
    } catch (error) {
      failed++;
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[monitored.autorequest.fan_out] [fail] monitorId="${sanitizeLogValue(monitor.id)}" userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - auto-request fan-out failed`,
      );
    }

    this.logger.log(
      `[monitored.autorequest.fan_out] [end] monitorId="${sanitizeLogValue(monitor.id)}" userId=${user.id} durationMs=${Date.now() - startedAt} created=${created} skipped=${skipped} failed=${failed} - auto-request fan-out completed`,
    );
    return { created, skipped, failed };
  }

  private logSubmitFailure(monitorId: string, candidate: Candidate, error: unknown): void {
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[monitored.autorequest.submit] [fail] monitorId="${sanitizeLogValue(monitorId)}" workId="${sanitizeLogValue(candidate.work.id)}" format=${candidate.format} errorClass=${errorClass} error="${message}" - auto-request submit failed`,
    );
  }
}
