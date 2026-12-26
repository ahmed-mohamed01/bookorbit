import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { buildRequestSignal } from '../../metadata-fetch/providers/provider-utils';
import { asRecord, DiscoverSourceError, fetchSourceJson } from '../providers/discover-source';
import { parseGuardianLists } from './guardian.parser';
import type { ParsedList } from './list-book';
import { requestLists, requestSearch } from './list-request';
import { RequestSpacer } from './request-spacer';
import {
  discoverListsConfig,
  GUARDIAN_API_ORIGIN,
  GUARDIAN_PAGE_SIZE,
  GUARDIAN_QUERY,
  GUARDIAN_YEARS,
  GUARDIAN_RESPONSE_MAX_BYTES,
  LIST_TIMEOUT_MS,
  LIST_USER_AGENT,
} from './list.config';

const SOURCE = 'The Guardian';
const GUARDIAN_MAX_PAGES = 10;
/** How long book pages stop asking after the Guardian refuses the key or asks for fewer requests. */
const REVIEWS_PAUSE_MS = 60 * 60_000;
const REFUSED = new Set([401, 403, 429]);
/** The developer key allows one call a second; list pages and book reviews share it. */
const GUARDIAN_SPACING_MS = 1_000;

@Injectable()
export class GuardianClient {
  private readonly logger = new Logger(GuardianClient.name);
  private reviewsPausedUntil = 0;
  private readonly spacer = new RequestSpacer(GUARDIAN_SPACING_MS);

  constructor(@Inject(discoverListsConfig.KEY) private readonly config: ConfigType<typeof discoverListsConfig>) {}

  /** False without a key: the Guardian is then not asked at all. */
  get enabled(): boolean {
    return this.config.guardianApiKey !== null;
  }

  async lists(): Promise<ParsedList[]> {
    if (!this.enabled) throw new DiscoverSourceError('The Guardian is off without an API key', 'source');
    const fromDate = `${new Date().getUTCFullYear() - GUARDIAN_YEARS + 1}-01-01`;

    return requestLists(this.logger, { event: 'discover.guardian', source: SOURCE, fields: 'operation=search' }, async () => {
      const roundups = new Map<string, ParsedList>();
      for (let page = 1; page <= GUARDIAN_MAX_PAGES; page++) {
        const body = await this.search({
          q: GUARDIAN_QUERY,
          'query-fields': 'headline',
          section: 'books',
          'order-by': 'newest',
          'from-date': fromDate,
          page: String(page),
          'page-size': String(GUARDIAN_PAGE_SIZE),
          'show-fields': 'body',
        });
        const lists = parseGuardianLists(body);
        if (!lists) return null;
        // Yearly lists are not round-ups; the page's own endpoint reads only the round-ups.
        for (const list of lists) if (list.year === null) roundups.set(list.listId, list);
        const results = asRecord(asRecord(body)?.response)?.results;
        if (!Array.isArray(results) || results.length < GUARDIAN_PAGE_SIZE) break;
      }
      return roundups.size ? [...roundups.values()] : null;
    });
  }

  /** Book reviews found by a search in the Guardian's own query syntax. */
  async reviews(query: string): Promise<unknown[]> {
    if (!this.enabled) return [];
    if (Date.now() < this.reviewsPausedUntil) throw new DiscoverSourceError('The Guardian is paused after a refused request', 'source', true);
    return requestSearch(this.logger, { event: 'discover.guardian', source: SOURCE, fields: 'operation=reviews' }, async () => {
      const body = await this.search(
        {
          q: query,
          section: 'books',
          tag: 'tone/reviews',
          'show-fields': 'starRating,trailText,bodyText',
          'page-size': '5',
        },
        // A review queued behind others is not sent once a refusal has paused reviews.
        () => {
          if (Date.now() < this.reviewsPausedUntil) throw new DiscoverSourceError('The Guardian is paused after a refused request', 'source', true);
        },
      );
      const value = asRecord(body?.response)?.results;
      if (!Array.isArray(value)) throw new DiscoverSourceError('The Guardian response is missing search results', 'lookup');
      return { value: (value as unknown[]).slice(0, 5), outcome: `entries=${value.length}` };
    }).catch((error: unknown) => {
      // A revoked key or a quota stays refused, so each book page asking again would only add to it.
      if (error instanceof DiscoverSourceError && (error.throttled || REFUSED.has(error.status ?? 0))) {
        this.reviewsPausedUntil = Date.now() + REVIEWS_PAUSE_MS;
      }
      throw error;
    });
  }

  private search(params: Record<string, string>, guard?: () => void) {
    const key = this.config.guardianApiKey;
    if (key === null) throw new DiscoverSourceError('The Guardian is off without an API key', 'source');

    const url = new URL('/search', GUARDIAN_API_ORIGIN);
    url.search = new URLSearchParams(params).toString();
    return this.spacer.run(
      () =>
        fetchSourceJson(SOURCE, url, GUARDIAN_RESPONSE_MAX_BYTES, {
          headers: { 'User-Agent': LIST_USER_AGENT, 'api-key': key },
          redirect: 'error',
          signal: buildRequestSignal(LIST_TIMEOUT_MS),
        }),
      guard,
    );
  }
}
