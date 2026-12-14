import { Injectable, Logger } from '@nestjs/common';

import { readBoundedText } from '../../../common/utils/bounded-response';
import { fetchWithThrottle } from '../../metadata-fetch/fetch-with-throttle';
import { buildRequestSignal } from '../../metadata-fetch/providers/provider-utils';
import { DiscoverSourceError } from '../providers/discover-source';
import type { ParsedList } from './list-book';
import { requestLists } from './list-request';
import {
  LIST_TIMEOUT_MS,
  LIST_USER_AGENT,
  NPR_FIRST_YEAR,
  NPR_ORIGIN,
  NPR_DETAIL_MAX_BYTES,
  NPR_REQUEST_SPACING_MS,
  NPR_RESPONSE_MAX_BYTES,
} from './list.config';
import { parseNprYear } from './npr.parser';
import { RequestSpacer } from './request-spacer';

const SOURCE = 'NPR';

@Injectable()
export class NprClient {
  private readonly logger = new Logger(NprClient.name);
  private readonly spacer = new RequestSpacer(NPR_REQUEST_SPACING_MS);

  async year(year: number): Promise<ParsedList[]> {
    if (!Number.isInteger(year) || year < NPR_FIRST_YEAR || year > 9999) throw new DiscoverSourceError('Invalid NPR year', 'lookup');
    return this.spacer.run(() =>
      requestLists(this.logger, { event: 'discover.npr', source: SOURCE, fields: `year=${year}` }, async () =>
        parseNprYear(await this.fetchYear(year), year),
      ),
    );
  }

  /** The year's staff write-ups, or null before NPR has published that year. */
  async detail(year: number): Promise<unknown> {
    if (!Number.isInteger(year) || year < NPR_FIRST_YEAR || year > 9999) throw new DiscoverSourceError('Invalid NPR year', 'lookup');
    return this.spacer.run(() => this.fetchYear(year, '-detail', NPR_DETAIL_MAX_BYTES, true));
  }

  private async fetchYear(year: number, suffix = '', maxBytes = NPR_RESPONSE_MAX_BYTES, missingIsEmpty = false): Promise<unknown> {
    const response = await fetchWithThrottle(new URL(`/best-books/${year}${suffix}.json`, NPR_ORIGIN), {
      headers: { 'User-Agent': LIST_USER_AGENT },
      redirect: 'error',
      signal: buildRequestSignal(LIST_TIMEOUT_MS),
    });
    if (missingIsEmpty && response.status === 404) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new DiscoverSourceError(`${SOURCE} returned HTTP ${response.status}`, response.status >= 500 ? 'source' : 'lookup');
    }
    const text = await readBoundedText(response, maxBytes);
    try {
      return JSON.parse(text);
    } catch {
      throw new DiscoverSourceError(`${SOURCE} response contains invalid JSON`, 'lookup');
    }
  }
}
