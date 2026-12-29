import { HttpException, HttpStatus, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  isWorkListed,
  type MonitoredAuthorConfig,
  type MonitoredAuthorPreview,
  type MonitoredFetchErrorKind,
  type MonitoredWork,
  type ProviderConfigurations,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AuthorsRepository } from '../authors/authors.repository';
import { MonitoredCatalogService } from './monitored-catalog.service';
import { CatalogFetchError, classifyCatalogFetchError } from './monitored-fetch-error';
import { MonitoredProviderConfigService } from './monitored-provider-config.service';
import { MonitoredStoreService } from './monitored-store.service';
import { normalizeMonitoredName } from './monitored-text.utils';
import { isHardcoverConfigured } from './providers/hardcover-bibliography.provider';

const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
/** An author no source knew is asked about again sooner: the answer is as likely a hiccup as a fact. */
const EMPTY_PREVIEW_TTL_MS = 10 * 60 * 1000;
/** A source beside Hardcover failed: good enough to show, not to keep all day. */
const PARTIAL_PREVIEW_TTL_MS = 60 * 60 * 1000;
/** Long enough for the caller polling a fetch to learn how it ended, short enough that a retry is a retry. */
const FAILED_PREVIEW_TTL_MS = 15 * 1000;
const PREVIEW_MAX_ENTRIES = 100;
/** One call waits this long for the list before it answers "still fetching". */
const PREVIEW_WAIT_MS = 8 * 1000;
const PREVIEW_FETCH_TIMEOUT_MS = 3 * 60 * 1000;
/** The followed authors' fetches share the same providers, so previews never crowd them out. */
const PREVIEW_CONCURRENCY = 2;
const PREVIEW_PENDING_MAX = 20;

type PreviewEntry = { expiresAt: number } & ({ works: MonitoredWork[]; fetchedAt: string } | { errorKind: MonitoredFetchErrorKind });

/**
 * Every book of an author without following them. The list comes from the same providers and the same
 * reconciliation as a followed author's, but nothing is written: no monitor, no releases, no requests.
 * What the providers said is kept in memory for a day and shared by every reader; which of the books the
 * library holds is worked out per read, from the books that reader may see. A failure is kept for the reader
 * whose keys it came from, never shown to another.
 */
@Injectable()
export class MonitoredAuthorPreviewService implements OnModuleDestroy {
  private readonly logger = new Logger(MonitoredAuthorPreviewService.name);
  private readonly entries = new Map<string, PreviewEntry>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly waiting: Array<() => void> = [];
  private readonly stop = new AbortController();
  private active = 0;

  constructor(
    private readonly catalog: MonitoredCatalogService,
    private readonly store: MonitoredStoreService,
    private readonly providerConfigs: MonitoredProviderConfigService,
    private readonly authorsRepository: AuthorsRepository,
  ) {}

  onModuleDestroy(): void {
    this.stop.abort(new Error('Server is stopping'));
    for (const start of this.waiting.splice(0)) start();
  }

  async preview(user: RequestUser, name: string, localAuthorId?: number): Promise<MonitoredAuthorPreview> {
    const authorName = name.trim().replace(/\s+/g, ' ');
    const key = normalizeMonitoredName(authorName);
    const answer = (patch: Partial<MonitoredAuthorPreview>): MonitoredAuthorPreview => ({
      authorName,
      fetchState: 'idle',
      errorKind: null,
      fetchedAt: null,
      works: [],
      ...patch,
    });
    if (!key) return answer({});

    let entry = this.read(key) ?? this.read(failureKey(key, user.id));
    if (!entry) {
      const config = await this.providerConfigs.forUser(user.id);
      if (!isHardcoverConfigured(config)) return answer({ fetchState: 'failed', errorKind: 'not_configured' });
      await this.waitFor(this.start(key, authorName, config, user.id));
      entry = this.read(key) ?? this.read(failureKey(key, user.id));
    }
    // Also when another reader's fetch failed: this reader's next ask runs on their own keys.
    if (!entry) return answer({ fetchState: 'fetching' });
    if ('errorKind' in entry) return answer({ fetchState: 'failed', errorKind: entry.errorKind });
    return answer({ fetchedAt: entry.fetchedAt, works: await this.worksFor(user, entry.works, authorName, localAuthorId) });
  }

  private read(key: string): PreviewEntry | undefined {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private async waitFor(fetch: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PREVIEW_WAIT_MS);
    });
    await Promise.race([fetch, waited]).finally(() => clearTimeout(timer));
  }

  /** The fetch running for this author, or a new one. It outlives the call that started it. */
  private start(key: string, authorName: string, config: ProviderConfigurations, userId: number): Promise<void> {
    const running = this.running.get(key);
    if (running) return running;
    if (this.running.size >= PREVIEW_PENDING_MAX) {
      throw new HttpException('Too many authors are being looked up; try again in a minute', HttpStatus.TOO_MANY_REQUESTS);
    }
    const fetch = this.fetch(key, authorName, config, userId).finally(() => this.running.delete(key));
    this.running.set(key, fetch);
    return fetch;
  }

  /** Never rejects: how the fetch ended is what it leaves in [entries]. */
  private async fetch(key: string, authorName: string, config: ProviderConfigurations, userId: number): Promise<void> {
    if (this.active >= PREVIEW_CONCURRENCY) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active += 1;
    const startedAt = Date.now();
    const fields = `userId=${userId} authorName="${sanitizeLogValue(authorName)}"`;
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(PREVIEW_FETCH_TIMEOUT_MS)]);
    try {
      if (this.stop.signal.aborted) return;
      this.logger.log(`[monitored.author.preview] [start] ${fields} - author preview started`);
      const { works, partial } = await this.catalog.previewCatalog(previewMonitor(key, authorName, userId), config, signal);
      const ttl = !works.length ? EMPTY_PREVIEW_TTL_MS : partial ? PARTIAL_PREVIEW_TTL_MS : PREVIEW_TTL_MS;
      this.keep(key, { works, fetchedAt: new Date().toISOString(), expiresAt: Date.now() + ttl });
      this.logger.log(
        `[monitored.author.preview] [end] ${fields} durationMs=${Date.now() - startedAt} works=${works.length} partial=${partial} - author preview completed`,
      );
    } catch (error) {
      if (this.stop.signal.aborted) return;
      const failure = error instanceof CatalogFetchError ? error : classifyCatalogFetchError(error, signal);
      const errorKind = failure === 'aborted' ? 'timeout' : failure.kind;
      this.keep(failureKey(key, userId), { errorKind, expiresAt: Date.now() + FAILED_PREVIEW_TTL_MS });
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[monitored.author.preview] [fail] ${fields} durationMs=${Date.now() - startedAt} errorKind=${errorKind} errorClass=${errorClass} error="${message}" - author preview failed`,
      );
    } finally {
      // The slot passes straight to the next in line, so the count only drops when nobody waits.
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }

  private keep(key: string, entry: PreviewEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    // Oldest first: a Map keeps the order entries were put in.
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= PREVIEW_MAX_ENTRIES) break;
      this.entries.delete(oldest);
    }
  }

  private async worksFor(user: RequestUser, shared: MonitoredWork[], authorName: string, localAuthorId?: number): Promise<MonitoredWork[]> {
    // Matching writes onto the works, and these are every reader's.
    const works = structuredClone(shared);
    const authorId = localAuthorId ?? (await this.authorsRepository.findIdByNormalizedName(authorName));
    await this.catalog.matchPreviewWorks(works, authorId, await this.store.visibleBooksCondition(user));
    for (const work of works) delete work.answeredFormats;
    return works.filter(isWorkListed);
  }
}

/** Normalized names hold only letters and digits, so this never meets an author's own key. */
function failureKey(key: string, userId: number): string {
  return `${key}|${userId}`;
}

/** What the catalog needs to know about an author, for one that has no monitor. */
function previewMonitor(key: string, authorName: string, userId: number): MonitoredAuthorConfig {
  const off = { mode: 'off', libraryId: null, folderId: null } as const;
  return {
    id: `preview-${key}`,
    ownerUserId: userId,
    authorName,
    localAuthorId: null,
    providerIds: {},
    formats: { ebook: { ...off }, audiobook: { ...off } },
    paused: false,
    addedAt: new Date().toISOString(),
    lastRefreshedAt: null,
    fetch: { state: 'idle', errorKind: null, errorAt: null, retryAt: null },
  };
}
