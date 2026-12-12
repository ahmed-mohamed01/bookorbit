import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { PROVIDER_TIMEOUT_MS } from '../../metadata-fetch/providers/provider-constants';
import { buildRequestSignal } from '../../metadata-fetch/providers/provider-utils';
import { WIKIPEDIA_RESPONSE_MAX_BYTES } from '../discover.constants';
import { asRecord, DiscoverSourceError, fetchSourceJson, toSourceError } from '../providers/discover-source';

const SOURCE = 'Wikipedia';
const API_URL = 'https://en.wikipedia.org/w/api.php';

@Injectable()
export class WikipediaClient {
  private readonly logger = new Logger(WikipediaClient.name);

  async wikitext(page: string): Promise<string> {
    const url = new URL(API_URL);
    url.search = new URLSearchParams({
      action: 'parse',
      page,
      prop: 'wikitext',
      redirects: '1',
      maxlag: '5',
      format: 'json',
      formatversion: '2',
    }).toString();

    const started = Date.now();
    const fields = `page="${sanitizeLogValue(page)}"`;
    this.logger.debug(`[discover.wikipedia] [start] ${fields} - Wikipedia request started`);
    try {
      const body = await fetchSourceJson(SOURCE, url, WIKIPEDIA_RESPONSE_MAX_BYTES, {
        headers: { 'User-Agent': 'BookOrbit' },
        redirect: 'error',
        signal: buildRequestSignal(PROVIDER_TIMEOUT_MS.SCRAPE),
      });
      // Wikipedia reports its own errors, such as a missing page or replica lag, in a 200.
      if (body?.error) throw new DiscoverSourceError('Wikipedia returned an error', 'lookup');
      const wikitext = asRecord(body?.parse)?.wikitext;
      if (typeof wikitext !== 'string') throw new DiscoverSourceError('Wikipedia response is missing the page text', 'lookup');

      this.logger.debug(
        `[discover.wikipedia] [end] ${fields} durationMs=${Date.now() - started} characters=${wikitext.length} - Wikipedia request completed`,
      );
      return wikitext;
    } catch (error) {
      const failure = toSourceError(SOURCE, error);
      this.logger.warn(
        `[discover.wikipedia] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${failure.name} error="${sanitizeLogValue(failure.message)}" - Wikipedia request failed`,
      );
      throw failure;
    }
  }
}
