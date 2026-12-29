import { parseSeriesIndex } from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { audibleApiOrigin, normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { parsePublishedDateKey, publishedYearFromDateKey } from '../../../common/utils/published-date.utils';
import { PROVIDER_TIMEOUT_MS } from '../../metadata-fetch/providers/provider-constants';
import { buildRequestSignal } from '../../metadata-fetch/providers/provider-utils';
import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import {
  AUDIBLE_ASIN_PATTERN,
  AUDIBLE_PRODUCTS_BATCH_SIZE,
  AUDIBLE_REQUEST_SPACING_MS,
  AUDIBLE_RESPONSE_MAX_BYTES,
  AUDIBLE_SEARCH_LIMIT,
  AUDIBLE_SIMILAR_LIMIT,
  AUDIBLE_TITLE_RESPONSE_GROUPS,
} from '../discover.constants';
import { isStandIn, knownYear } from '../pipeline/listed-year';
import { asRecord, DiscoverSourceError, fetchSourceJson, toSourceError } from './discover-source';

const SOURCE = 'Audible catalog';
const FIRST_SEQUENCE_RANGE = /^\s*1(?:\.0+)?\s*[-\u2013\u2014]\s*\d/;
const SEQUENCE_RANGE = /^\s*\d+(?:\.\d+)?\s*[-\u2013\u2014]\s*\d/;

export interface DiscoverTitle {
  asin: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  language: string | null;
  /** `opens` marks a collection that starts with the first book, the only way some series are sold. */
  series: { asin: string | null; name: string; index: string | null; opens?: true }[];
  coverUrl: string | null;
  year: number | null;
  description: string | null;
  adult: boolean;
  deliveryType: string | null;
  ratingCount: number;
  rating: number | null;
  /** Each path from a top category down, such as Science Fiction & Fantasy, Fantasy, Epic. */
  genres: string[][];
  /** Several books in one, by its number in a series. */
  collection?: boolean;
  /** See `isStandIn`. */
  placeholder?: true;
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

function asList(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

export function opensASeries(sequence: string): boolean {
  return FIRST_SEQUENCE_RANGE.test(sequence);
}

function mapGenres(value: unknown): string[][] {
  return (asList(value) ?? []).flatMap((entry) => {
    const path = (asList(asRecord(entry)?.ladder) ?? []).flatMap((step) => nonEmptyString(asRecord(step)?.name) ?? []);
    return path.length ? [path] : [];
  });
}

function mapTitle(value: unknown): DiscoverTitle[] {
  const product = asRecord(value);
  if (!product) return [];
  const asin = normalizeDiscoverAsin(product.asin);
  const title = nonEmptyString(product.title);
  if (!asin || !title) return [];

  const memberships = asList(product.series) ?? [];
  const series = memberships.flatMap((entry) => {
    const membership = asRecord(entry);
    const name = nonEmptyString(membership?.title);
    const opens = opensASeries(nonEmptyString(membership?.sequence) ?? '');
    const index = parseSeriesIndex(membership?.sequence);
    return name ? [{ asin: normalizeDiscoverAsin(membership?.asin), name, index, ...(opens ? { opens } : {}) }] : [];
  });
  const collection = memberships.some((entry) => SEQUENCE_RANGE.test(nonEmptyString(asRecord(entry)?.sequence) ?? ''));
  const authors = (asList(product.authors) ?? []).flatMap((entry) => nonEmptyString(asRecord(entry)?.name) ?? []);
  const images = asRecord(product.product_images);
  const date = parsePublishedDateKey(product.release_date);
  const listedYear = date ? publishedYearFromDateKey(date) : null;
  const coverUrl = nonEmptyString(images?.[1024]) ?? nonEmptyString(images?.[500]);
  const description = nonEmptyString(product.publisher_summary) ?? nonEmptyString(product.merchandising_summary);
  const ratings = asRecord(asRecord(product.rating)?.overall_distribution);
  const count = ratings?.num_ratings;
  const average = ratings?.average_rating;

  return [
    {
      asin,
      title,
      subtitle: nonEmptyString(product.subtitle),
      authors,
      language: nonEmptyString(product.language),
      series,
      coverUrl,
      year: knownYear(listedYear),
      description: description ? htmlToPlainText(description, { preserveLineBreaks: true }) || null : null,
      adult: product.is_adult_product === true,
      deliveryType: nonEmptyString(product.content_delivery_type),
      rating: typeof average === 'number' && average > 0 && average <= 5 ? average : null,
      genres: mapGenres(product.category_ladders),
      ratingCount: typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : 0,
      ...(collection ? { collection } : {}),
      ...(isStandIn({ year: listedYear, coverUrl }) ? { placeholder: true as const } : {}),
    },
  ];
}

function mapSeriesBook(value: unknown): { asin: string; sequence: string }[] {
  const entry = asRecord(value);
  if (entry?.relationship_to_product !== 'child' || entry.relationship_type !== 'series') return [];
  const asin = normalizeDiscoverAsin(entry.asin);
  return asin && typeof entry.sequence === 'string' ? [{ asin, sequence: entry.sequence }] : [];
}

/** A list with entries that all fail to map means the response changed, which is not an empty answer. */
function mapEntries<T>(entries: unknown[], map: (entry: unknown) => T[]): T[] {
  const mapped = entries.flatMap(map);
  if (entries.length && !mapped.length) throw new DiscoverSourceError('Audible catalog list holds no readable entry', 'lookup');
  return mapped;
}

/** Asked for by ID, a product the catalog no longer sells comes back with nothing but that ID. */
function isWithdrawn(value: unknown): boolean {
  const product = asRecord(value);
  return !!product && product.title === undefined && normalizeDiscoverAsin(product.asin) !== null;
}

@Injectable()
export class AudibleSimilarClient {
  private readonly logger = new Logger(AudibleSimilarClient.name);
  private queue = Promise.resolve();
  private nextRequestAt = 0;

  async search(title: string, author: string, domain: string, signal?: AbortSignal, limit = AUDIBLE_SEARCH_LIMIT): Promise<DiscoverTitle[]> {
    const entries = await this.requestList('search', domain, '', { title, author, num_results: String(limit) }, signal);
    return mapEntries(entries, mapTitle);
  }

  async products(asins: string[], domain: string, signal?: AbortSignal): Promise<DiscoverTitle[]> {
    const ids = asins.map(requireAsin);
    const titles: DiscoverTitle[] = [];
    for (let i = 0; i < ids.length; i += AUDIBLE_PRODUCTS_BATCH_SIZE) {
      const asins = ids.slice(i, i + AUDIBLE_PRODUCTS_BATCH_SIZE).join(',');
      const entries = await this.requestList('products', domain, '', { asins }, signal);
      titles.push(
        ...mapEntries(
          entries.filter((entry) => !isWithdrawn(entry)),
          mapTitle,
        ),
      );
    }
    return titles;
  }

  async similar(asin: string, domain: string, signal?: AbortSignal): Promise<DiscoverTitle[]> {
    const entries = await this.requestList(
      'similar',
      domain,
      `/${requireAsin(asin)}/sims`,
      { similarity_type: 'RawSimilarities', num_results: String(AUDIBLE_SIMILAR_LIMIT) },
      signal,
    );
    return mapEntries(entries, mapTitle);
  }

  async seriesBooks(seriesAsin: string, domain: string, signal?: AbortSignal): Promise<{ asin: string; sequence: string }[]> {
    const entries = await this.requestList('series', domain, `/${requireAsin(seriesAsin)}`, {}, signal);
    return mapEntries(entries, mapSeriesBook);
  }

  /** `count` is how many reviews to ask for; Audible's catalog serves at most 50 a page. */
  reviews(asin: string, domain: string, sort: 'MostHelpful' | 'MostCritical', count = 10): Promise<Record<string, unknown>> {
    return this.request(
      'reviews',
      domain,
      `/${requireAsin(asin)}/reviews`,
      { num_results: String(Math.min(Math.max(Math.trunc(count), 1), 50)), response_groups: 'review_attrs,rating', sort_by: sort },
      undefined,
      (body) => {
        if (!body || (!Array.isArray(body.customer_reviews) && !asRecord(body.rating))) {
          throw new DiscoverSourceError('Audible response is missing reviews and ratings', 'lookup');
        }
        return { value: body, entries: asList(body.customer_reviews)?.length ?? 0 };
      },
    );
  }

  private requestList(
    operation: 'search' | 'products' | 'similar' | 'series',
    domain: string,
    pathSuffix: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    return this.request(
      operation,
      domain,
      pathSuffix,
      { ...params, response_groups: operation === 'series' ? 'relationships' : AUDIBLE_TITLE_RESPONSE_GROUPS },
      signal,
      (body) => {
        const list = asList(
          operation === 'series' ? asRecord(body?.product)?.relationships : body?.[operation === 'similar' ? 'similar_products' : 'products'],
        );
        if (!list) throw new DiscoverSourceError('Audible catalog response is missing the expected list', 'lookup');
        return { value: list, entries: list.length };
      },
    );
  }

  private request<T>(
    operation: string,
    domain: string,
    pathSuffix: string,
    params: Record<string, string>,
    signal: AbortSignal | undefined,
    parse: (body: Record<string, unknown> | undefined) => { value: T; entries: number },
  ): Promise<T> {
    const region = normalizeAudibleDomain(domain);
    const url = new URL(`/1.0/catalog/products${pathSuffix}`, audibleApiOrigin(region));
    url.search = new URLSearchParams(params).toString();

    const request = this.queue.then(async () => {
      const wait = this.nextRequestAt - Date.now();
      if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
      try {
        return await this.fetchCatalog(url, operation, region, signal, parse);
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

  private async fetchCatalog<T>(
    url: URL,
    operation: string,
    domain: string,
    signal: AbortSignal | undefined,
    parse: (body: Record<string, unknown> | undefined) => { value: T; entries: number },
  ): Promise<T> {
    const started = Date.now();
    const fields = `domain=${domain} operation=${operation}`;
    this.logger.debug(`[discover.audible] [start] ${fields} - Audible request started`);
    try {
      const body = await fetchSourceJson(SOURCE, url, AUDIBLE_RESPONSE_MAX_BYTES, {
        signal: buildRequestSignal(PROVIDER_TIMEOUT_MS.SCRAPE, signal),
      });
      const { value, entries } = parse(body);
      this.logger.debug(`[discover.audible] [end] ${fields} durationMs=${Date.now() - started} entries=${entries} - Audible request completed`);
      return value;
    } catch (error) {
      const failure = toSourceError(SOURCE, error);
      this.logger.warn(
        `[discover.audible] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${failure.name} error="${sanitizeLogValue(failure.message)}" - Audible request failed`,
      );
      throw failure;
    }
  }
}
