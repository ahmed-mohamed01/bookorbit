import { Injectable, Logger } from '@nestjs/common';

import { SystemCron } from '../../../common/decorators/system-cron.decorator';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { BookRequestDownloadRow } from '../../../db/schema';
import { BOOK_REQUEST_DOWNLOAD_QUEUED, BookRequestEventsService } from '../book-request-events.service';
import { BookRequestGateway } from '../book-request.gateway';
import { DownloadClientConfigService } from '../download-clients/download-client-config.service';
import { DownloadClientRegistry } from '../download-clients/download-client-registry';
import { BookRequestDownloadRepository } from './book-request-download.repository';

/** How long after its grab an attempt is still worth asking the client about. */
const LATE_COMPLETION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Bounds one sweep: a client is asked about all of these in one status call. */
const LATE_COMPLETION_BATCH = 100;

type ClientHeld = BookRequestDownloadRow & { downloadClientId: number; clientKey: string };

/**
 * Picks up a torrent the poll gave up on that the client went on to finish.
 *
 * Failing an attempt does not remove it from the client, and the poll only asks about live
 * attempts, so a transfer that stalled for twelve hours, or sat in an error state for one poll, and
 * then resumed was never seen again. Its request stayed failed, and the release was marked as
 * already tried, so no retry would grab it either. This asks the client about recently failed
 * attempts whose request is still failed and, for each one the client now reports finished, puts
 * the attempt back in flight: the poll then sees it completed and imports it the usual way.
 */
@Injectable()
export class LateCompletionSweepService {
  private readonly logger = new Logger(LateCompletionSweepService.name);
  private running = false;

  constructor(
    private readonly downloads: BookRequestDownloadRepository,
    private readonly clients: DownloadClientConfigService,
    private readonly registry: DownloadClientRegistry,
    private readonly gateway: BookRequestGateway,
    private readonly events: BookRequestEventsService,
  ) {}

  @SystemCron('0 */10 * * * *')
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const started = Date.now();
    try {
      await this.sweep();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[book_request.late_completion] [fail] durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : typeof error} error="${sanitizeLogValue(message)}" - late completion sweep failed`,
      );
    } finally {
      this.running = false;
    }
  }

  async sweep(): Promise<number> {
    const candidates = await this.downloads.findLateCompletionCandidates(new Date(Date.now() - LATE_COMPLETION_WINDOW_MS), LATE_COMPLETION_BATCH);
    if (candidates.length === 0) return 0;

    const started = Date.now();
    const byClient = new Map<number, ClientHeld[]>();
    for (const row of candidates) {
      if (row.downloadClientId === null || row.clientKey === null) continue;
      const bucket = byClient.get(row.downloadClientId) ?? [];
      bucket.push(row as ClientHeld);
      byClient.set(row.downloadClientId, bucket);
    }

    let revived = 0;
    for (const [clientId, rows] of byClient) {
      revived += await this.sweepClient(clientId, rows);
    }

    if (revived > 0) {
      this.gateway.emitChanged();
      this.events.emit(BOOK_REQUEST_DOWNLOAD_QUEUED);
    }
    // Failed attempts stay candidates for the whole window, so a sweep that found nothing finished is routine.
    const log = revived > 0 ? this.logger.log.bind(this.logger) : this.logger.debug.bind(this.logger);
    log(
      `[book_request.late_completion] [end] candidates=${candidates.length} clients=${byClient.size} revived=${revived} durationMs=${Date.now() - started} - checked failed downloads for late completion`,
    );
    return revived;
  }

  private async sweepClient(clientId: number, rows: ClientHeld[]): Promise<number> {
    const started = Date.now();
    let finished: Set<string>;
    try {
      const config = await this.clients.resolveConfig(clientId);
      const adapter = this.registry.require(config.adapterType);
      // A cloud client reports a download finished before BookOrbit has fetched it, and keeps
      // reporting it after a fetch failed, so "completed" there is no sign the attempt can succeed now.
      if (typeof adapter.stage === 'function') return 0;
      const statuses = await adapter.status(
        rows.map((row) => row.clientKey),
        config,
      );
      finished = new Set(statuses.filter((status) => status.state === 'completed').map((status) => status.clientKey.toLowerCase()));
    } catch (error) {
      // A client that is down or was deleted says nothing about whether these finished.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[book_request.late_completion] [fail] clientId=${clientId} candidates=${rows.length} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : typeof error} error="${sanitizeLogValue(message)}" - could not read download status`,
      );
      return 0;
    }

    let revived = 0;
    const revivedRequests = new Set<number>();
    for (const row of rows) {
      if (!finished.has(row.clientKey.toLowerCase())) continue;
      // Two failed attempts of one request can both finish; one back in flight is enough.
      if (revivedRequests.has(row.requestId)) continue;
      if (!(await this.downloads.reviveFailedAttempt(row.id, row.requestId))) continue;
      revivedRequests.add(row.requestId);
      revived++;
      this.logger.log(
        `[book_request.late_completion] [end] requestId=${row.requestId} downloadId=${row.id} clientId=${clientId} durationMs=${Date.now() - started} - the client finished a download marked failed, so it was put back for import`,
      );
    }
    return revived;
  }
}
