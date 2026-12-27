import { Injectable, Logger } from '@nestjs/common';

import { ProviderCallRecord, runWithProviderCallRecord } from '../../../common/provider-cache/provider-call-context';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { GoodreadsProvider } from '../../metadata-fetch/providers/goodreads/goodreads.provider';
import { buildRequestSignal } from '../../metadata-fetch/providers/provider-utils';
import type { SearchDeadline } from '../../metadata-fetch/providers/provider-utils';
import { DiscoverSourceError } from '../providers/discover-source';
import { GoodreadsBudget } from './goodreads-budget';
import { choiceUrl, parseChoicePage, parseGroupPage, parseShelfPage, parseSimilarPage, shelfUrl, similarUrl } from './goodreads-pages.parser';
import type { ParsedList } from './list-book';
import { GoodreadsRobots } from './goodreads-robots';
import { requestLists } from './list-request';
import { GOODREADS_ORIGIN, GOODREADS_PAGE_MAX_CHARACTERS, LIST_TIMEOUT_MS } from './list.config';
import type { ChoiceCategory, GoodreadsShelf } from './list.config';

const SOURCE = 'Goodreads';
const WORK_ID = /^\d{1,12}$/;

/** The provider retries a 503 within seconds, which the budget forbids; a spent deadline keeps it to one attempt. */
function singleAttempt(signal?: AbortSignal): SearchDeadline {
  return {
    at: Date.now() + LIST_TIMEOUT_MS,
    signal: buildRequestSignal(LIST_TIMEOUT_MS, signal),
    expired: () => true,
    dispose: () => undefined,
  };
}

@Injectable()
export class GoodreadsPagesClient {
  private readonly logger = new Logger(GoodreadsPagesClient.name);

  constructor(
    private readonly goodreads: GoodreadsProvider,
    private readonly budget: GoodreadsBudget,
    private readonly robots?: GoodreadsRobots,
  ) {}

  async choice(category: ChoiceCategory, year: number, signal?: AbortSignal): Promise<ParsedList> {
    if (!Number.isInteger(year) || year < 2000 || year > 9999) throw new DiscoverSourceError('Invalid Goodreads Choice year', 'lookup');
    return this.page(`choice-${category.id}-${year}`, choiceUrl(category, year), (html) => parseChoicePage(html, category, year), signal);
  }

  async shelf(shelf: GoodreadsShelf, signal?: AbortSignal): Promise<ParsedList> {
    return this.page(`shelf-${shelf.tag}`, shelfUrl(shelf), (html) => parseShelfPage(html, shelf), signal);
  }

  async similar(workId: string, signal?: AbortSignal): Promise<ParsedList> {
    if (!WORK_ID.test(workId)) throw new DiscoverSourceError('Invalid Goodreads work ID', 'lookup');
    return this.page(`similar-${workId}`, similarUrl(workId), (html) => parseSimilarPage(html, workId), signal);
  }

  async group(id: string): Promise<{ name: string; current: ParsedList['books']; past: ParsedList['books'] }> {
    if (!WORK_ID.test(id)) throw new DiscoverSourceError('Invalid Goodreads group ID', 'lookup');
    if (!this.robots) throw new DiscoverSourceError('Goodreads robots.txt check unavailable', 'source');
    const group = parseGroupPage(await this.readPage(`group-${id}`, `${GOODREADS_ORIGIN}/group/show/${id}`));
    if (!group) throw new DiscoverSourceError('Invalid Goodreads group page', 'lookup');
    return group;
  }

  private async readPage(name: string, url: string, signal?: AbortSignal): Promise<string> {
    if (this.robots && !(await this.robots.allows(url))) throw new DiscoverSourceError('Goodreads robots.txt disallows this path', 'lookup');
    return this.budget.run(() => this.fetchPage(name, url, signal));
  }

  private async page(name: string, url: string, parse: (html: string) => ParsedList | null, signal?: AbortSignal): Promise<ParsedList> {
    const [list] = await requestLists(this.logger, { event: 'discover.goodreads', source: SOURCE, fields: `page=${name}` }, async () => {
      const parsed = parse(await this.readPage(name, url, signal));
      return parsed && [parsed];
    });
    return list;
  }

  private async fetchPage(name: string, url: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    try {
      const record = new ProviderCallRecord();
      const { html, outcome, retryable } = await runWithProviderCallRecord(record, () =>
        this.goodreads.fetchHtml(url, 'lookup', { providerId: name, deadline: singleAttempt(signal) }),
      );
      const refusedStatus = record.unsuccessfulRequests().some((request) => request.kind === 'status' && [403, 429, 503].includes(request.status));
      // A challenge returns a successful HTTP status and is reported separately by the provider.
      if (refusedStatus || (outcome === 'blocked' && !record.unsuccessfulRequests().length)) {
        this.budget.stop();
        throw new DiscoverSourceError('Goodreads refused the request', 'source', true);
      }
      if (html === null) throw new DiscoverSourceError('Goodreads page is unavailable', retryable === false ? 'lookup' : 'source');
      if (html.length > GOODREADS_PAGE_MAX_CHARACTERS) throw new DiscoverSourceError('Goodreads page exceeds the size limit', 'lookup');
      return html;
    } catch (error) {
      if (error instanceof ProviderThrottleError) this.budget.stop();
      throw error;
    }
  }
}
