import type { Logger } from '@nestjs/common';
import type { XMLParser } from 'fast-xml-parser';

import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import { IndexerSearchException, type ResolvedIndexerConfig } from '../indexer-adapter';

const CATEGORY_NAMES_TTL_MS = 24 * 60 * 60 * 1000;
const CAPS_RETRY_DELAY_MS = 10 * 60 * 1000;

interface CapsCategory {
  '@_id'?: string | number;
  '@_name'?: string;
  subcat?: CapsCategory | CapsCategory[];
}

export interface TorznabCategoryFields {
  category?: string | number | { '#text'?: string | number } | Array<string | number | { '#text'?: string | number }>;
}

type CategoryItem = TorznabCategoryFields & {
  'torznab:attr'?: CategoryAttribute | CategoryAttribute[];
};

interface CategoryAttribute {
  '@_name'?: string;
  '@_value'?: string;
}

export class TorznabCategoryNames {
  private readonly categoryCache = new Map<string, { expiresAt: number; names: Map<string, string> }>();
  private readonly pendingCategories = new Map<string, Promise<Map<string, string>>>();

  constructor(
    private readonly callXml: (config: ResolvedIndexerConfig, params: URLSearchParams, signal: AbortSignal) => Promise<string>,
    private readonly parser: XMLParser,
    private readonly logger: Logger,
    private readonly requestTimeoutMs: number,
  ) {}

  get(config: ResolvedIndexerConfig): Promise<Map<string, string>> {
    const key = config.baseUrl;
    const cached = this.categoryCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.names);
    const pending = this.pendingCategories.get(key);
    if (pending) return pending;

    const startedAt = Date.now();
    const params = new URLSearchParams({ t: 'caps' });
    if (config.credential) params.set('apikey', config.credential);
    const request = this.callXml(config, params, AbortSignal.timeout(this.requestTimeoutMs))
      .then((xml) => {
        const names = parseCategoryNames(this.parser, xml);
        this.categoryCache.set(key, { names, expiresAt: Date.now() + CATEGORY_NAMES_TTL_MS });
        return names;
      })
      .catch((error: unknown) => {
        const names = cached?.names ?? new Map<string, string>();
        this.categoryCache.set(key, { names, expiresAt: Date.now() + CAPS_RETRY_DELAY_MS });
        const errorClass = error instanceof Error ? error.name : 'UnknownError';
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `[book_request.indexer_caps] [fail] indexerId=${config.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - indexer category names unavailable`,
        );
        return names;
      })
      .finally(() => this.pendingCategories.delete(key));
    this.pendingCategories.set(key, request);
    return request;
  }
}

function parseCategoryNames(parser: XMLParser, xml: string): Map<string, string> {
  const parsed = parser.parse(xml) as { caps?: { categories?: { category?: CapsCategory | CapsCategory[] } } };
  if (!parsed.caps) throw new IndexerSearchException('error', 'That URL did not return torznab capabilities');
  const names = new Map<string, string>();
  const visit = (categories: CapsCategory | CapsCategory[] | undefined): void => {
    for (const category of toArray(categories)) {
      if (category['@_id'] !== undefined && typeof category['@_name'] === 'string') {
        names.set(String(category['@_id']), category['@_name']);
      }
      visit(category.subcat);
    }
  };
  visit(parsed.caps.categories?.category);
  return names;
}

function languageFromCategoryNames(names: readonly string[]): string | undefined {
  return names.some((name) => /english[- ]translated/i.test(name)) && !names.some((name) => /non[- ]english/i.test(name)) ? 'en' : undefined;
}

export function torznabLanguage(item: CategoryItem, attrs: Map<string, string>, categoryNames: Map<string, string>): string | undefined {
  const names = [
    ...toArray(item.category).map((category) => String(typeof category === 'object' ? (category['#text'] ?? '') : category)),
    ...toArray(item['torznab:attr'])
      .filter((attr) => attr['@_name']?.toLowerCase() === 'category')
      .map((attr) => String(attr['@_value'] ?? '')),
  ].map((id) => categoryNames.get(id.trim()) ?? '');
  return attrs.get('language') || languageFromCategoryNames(names);
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}
