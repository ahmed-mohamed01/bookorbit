import { parseSeriesIndex } from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';

import { readBoundedText, ResponseTooLargeError } from '../../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { audibleApiOrigin, normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { parsePublishedDateKey, publishedYearFromDateKey } from '../../../common/utils/published-date.utils';
import { fetchWithThrottle } from '../../metadata-fetch/fetch-with-throttle';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { PROVIDER_TIMEOUT_MS } from '../../metadata-fetch/providers/provider-constants';
import { buildRequestSignal, stripHtml } from '../../metadata-fetch/providers/provider-utils';
import {
  AUDIBLE_ASIN_PATTERN,
  AUDIBLE_PRODUCTS_BATCH_SIZE,
  AUDIBLE_REQUEST_SPACING_MS,
  AUDIBLE_RESPONSE_MAX_BYTES,
  AUDIBLE_SEARCH_LIMIT,
  AUDIBLE_SIMILAR_LIMIT,
  AUDIBLE_TITLE_RESPONSE_GROUPS,
} from '../discover.constants';

export interface DiscoverTitle {
  asin: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  language: string | null;
  series: { asin: string | null; name: string; index: string | null }[];
  coverUrl: string | null;
  year: number | null;
  description: string | null;
  adult: boolean;
  deliveryType: string | null;
  ratingCount: number;
}

export class DiscoverSourceError extends Error {
  override readonly name = 'DiscoverSourceError';

  constructor(
    message: string,
    readonly scope: 'source' | 'lookup',
  ) {
    super(message);
  }
}

export function normalizeDiscoverAsin(value: unknown): string | null {
  const asin = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return AUDIBLE_ASIN_PATTERN.test(asin) ? asin : null;
}

function requireAsin(value: string): string {
  const asin = normalizeDiscoverAsin(value);
  if (!asin) throw new DiscoverSourceError('Invalid Audible ASIN', 'lookup');
  return asin;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asList(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function parseResponseBody(text: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    throw new DiscoverSourceError('Audible catalog response contains invalid JSON', 'lookup');
  }
}

function classifyFailure(error: unknown): DiscoverSourceError {
  if (error instanceof DiscoverSourceError) return error;
  if (error instanceof ResponseTooLargeError) return new DiscoverSourceError('Audible catalog response exceeds the size limit', 'lookup');
  if (error instanceof ProviderThrottleError) return new DiscoverSourceError('Audible catalog returned HTTP 429', 'source');
  return new DiscoverSourceError('Audible catalog request failed', 'source');
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

function mapTitle(value: unknown): DiscoverTitle[] {
  const product = asRecord(value);
  if (!product) return [];
  const asin = normalizeDiscoverAsin(product.asin);
  const title = nonEmptyString(product.title);
  if (!asin || !title) return [];

  const series = (asList(product.series) ?? []).flatMap((entry) => {
    const membership = asRecord(entry);
    const name = nonEmptyString(membership?.title);
    return name ? [{ asin: normalizeDiscoverAsin(membership?.asin), name, index: parseSeriesIndex(membership?.sequence) }] : [];
  });
  const authors = (asList(product.authors) ?? []).flatMap((entry) => nonEmptyString(asRecord(entry)?.name) ?? []);
  const images = asRecord(product.product_images);
  const date = parsePublishedDateKey(product.release_date);
  const description = nonEmptyString(product.publisher_summary) ?? nonEmptyString(product.merchandising_summary);
  const count = asRecord(asRecord(product.rating)?.overall_distribution)?.num_ratings;

  return [
    {
      asin,
      title,
      subtitle: nonEmptyString(product.subtitle),
      authors,
      language: nonEmptyString(product.language),
      series,
      coverUrl: nonEmptyString(images?.[1024]) ?? nonEmptyString(images?.[500]),
      year: date ? publishedYearFromDateKey(date) : null,
      description: description ? stripHtml(description) || null : null,
      adult: product.is_adult_product === true,
      deliveryType: nonEmptyString(product.content_delivery_type),
      ratingCount: typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : 0,
    },
  ];
}

function mapSeriesBook(value: unknown): { asin: string; sequence: string }[] {
  const entry = asRecord(value);
  if (entry?.relationship_to_product !== 'child' || entry.relationship_type !== 'series') return [];
  const asin = normalizeDiscoverAsin(entry.asin);
  return asin && typeof entry.sequence === 'string' ? [{ asin, sequence: entry.sequence }] : [];
}

@Injectable()
export class AudibleSimilarClient {
  private readonly logger = new Logger(AudibleSimilarClient.name);
  private queue = Promise.resolve();
  private nextRequestAt = 0;

  async search(title: string, author: string, domain: string, signal?: AbortSignal): Promise<DiscoverTitle[]> {
    const entries = await this.request('search', domain, '', { title, author, num_results: String(AUDIBLE_SEARCH_LIMIT) }, signal);
    return entries.flatMap(mapTitle);
  }

  async products(asins: string[], domain: string, signal?: AbortSignal): Promise<DiscoverTitle[]> {
    const ids = asins.map(requireAsin);
    const titles: DiscoverTitle[] = [];
    for (let i = 0; i < ids.length; i += AUDIBLE_PRODUCTS_BATCH_SIZE) {
      const asins = ids.slice(i, i + AUDIBLE_PRODUCTS_BATCH_SIZE).join(',');
      const entries = await this.request('products', domain, '', { asins }, signal);
      titles.push(...entries.flatMap(mapTitle));
    }
    return titles;
  }

  async similar(asin: string, domain: string, signal?: AbortSignal): Promise<DiscoverTitle[]> {
    const entries = await this.request(
      'similar',
      domain,
      `/${requireAsin(asin)}/sims`,
      { similarity_type: 'RawSimilarities', num_results: String(AUDIBLE_SIMILAR_LIMIT) },
      signal,
    );
    return entries.flatMap(mapTitle);
  }

  async seriesBooks(seriesAsin: string, domain: string, signal?: AbortSignal): Promise<{ asin: string; sequence: string }[]> {
    const entries = await this.request('series', domain, `/${requireAsin(seriesAsin)}`, {}, signal);
    return entries.flatMap(mapSeriesBook);
  }

  private request(
    operation: 'search' | 'products' | 'similar' | 'series',
    domain: string,
    pathSuffix: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    const region = normalizeAudibleDomain(domain);
    const url = new URL(`/1.0/catalog/products${pathSuffix}`, audibleApiOrigin(region));
    url.search = new URLSearchParams({
      ...params,
      response_groups: operation === 'series' ? 'relationships' : AUDIBLE_TITLE_RESPONSE_GROUPS,
    }).toString();

    const request = this.queue.then(async () => {
      const wait = this.nextRequestAt - Date.now();
      if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
      try {
        return await this.fetchList(url, operation, region, signal);
      } finally {
        this.nextRequestAt = Date.now() + AUDIBLE_REQUEST_SPACING_MS;
      }
    });
    this.queue = request.then(
      () => undefined,
      () => undefined,
    );
    return request;
  }

  private async fetchList(url: URL, operation: string, domain: string, signal?: AbortSignal): Promise<unknown[]> {
    const started = Date.now();
    const fields = `domain=${domain} operation=${operation}`;
    this.logger.debug(`[discover.audible] [start] ${fields} - Audible request started`);
    try {
      const requestSignal = buildRequestSignal(PROVIDER_TIMEOUT_MS.SCRAPE, signal);
      requestSignal.throwIfAborted();
      const response = await fetchWithThrottle(url, { signal: requestSignal });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new DiscoverSourceError(`Audible catalog returned HTTP ${response.status}`, response.status >= 500 ? 'source' : 'lookup');
      }

      const body = parseResponseBody(await readBoundedText(response, AUDIBLE_RESPONSE_MAX_BYTES));
      const list = asList(
        operation === 'series' ? asRecord(body?.product)?.relationships : body?.[operation === 'similar' ? 'similar_products' : 'products'],
      );
      if (!list) throw new DiscoverSourceError('Audible catalog response is missing the expected list', 'lookup');

      this.logger.debug(`[discover.audible] [end] ${fields} durationMs=${Date.now() - started} entries=${list.length} - Audible request completed`);
      return list;
    } catch (error) {
      const failure = classifyFailure(error);
      this.logger.warn(
        `[discover.audible] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${failure.name} error="${sanitizeLogValue(failure.message)}" - Audible request failed`,
      );
      throw failure;
    }
  }
}
