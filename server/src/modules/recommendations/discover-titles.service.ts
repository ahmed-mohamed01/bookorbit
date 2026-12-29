import { normalizeAudibleDomain } from '../../common/utils/metadata-provider-hosts.utils';

import type { DiscoverCache, DiscoverCacheKind } from './discover-cache';
import {
  AUDIBLE_PRODUCTS_BATCH_SIZE,
  AUDIBLE_TASTE_SEARCH_LIMIT,
  DISCOVER_CACHE_VERSION,
  FIRST_SERIES_INDEX,
  READER_TITLE_DOMAINS,
} from './discover.constants';
import { isOtherEdition } from './pipeline/pick-filter';
import type { Seed } from './pipeline/seed-selection';
import { sameWork, seriesToken, stripBracketedParts, workHash, workTitleParts, type WorkRef } from './pipeline/work-identity';
import { normalizeDiscoverAsin, opensASeries, type AudibleSimilarClient, type DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

function versioned(key: string): string {
  return `${key}@${DISCOVER_CACHE_VERSION}`;
}

export class DiscoverTitlesService {
  constructor(
    private readonly client: Pick<AudibleSimilarClient, 'products' | 'search' | 'similar' | 'seriesBooks'>,
    private readonly cache: DiscoverCache,
    private readonly wideSearch: () => Promise<boolean> = () => Promise.resolve(false),
  ) {}

  matchSeed(seed: Seed, domain: string): Promise<DiscoverTitle | null> {
    return this.matchTitle(seed, domain);
  }

  async matchTitle(seed: Pick<Seed, 'title' | 'authors' | 'audibleId'>, domain: string): Promise<DiscoverTitle | null> {
    const asin = normalizeDiscoverAsin(seed.audibleId);
    // With the ID in the key, a book that gets one or has it corrected is looked up again.
    const key = asin ? `${workHash(seed)}:${asin}` : workHash(seed);
    return this.lookup('match', domain, key, async (region) => {
      const matchesSeed = (title: DiscoverTitle) => !title.placeholder && !isOtherEdition(title) && sameWork(seed, title);
      if (asin) {
        const stored = (await this.client.products([asin], region)).find(matchesSeed);
        if (stored) return stored;
      }

      return (await this.searchEditions(seed, region, matchesSeed))[0] ?? null;
    });
  }

  async matchSeries(work: WorkRef, domain: string): Promise<DiscoverTitle | null> {
    return this.lookup('match', domain, `series:${workHash(work)}`, async (region) => {
      const name = seriesToken(work.title);
      const matches = (title: DiscoverTitle) =>
        !title.placeholder &&
        !isOtherEdition(title) &&
        (sameWork(work, title) ||
          title.series.some((series) => name === seriesToken(series.name) && sameWork({ ...work, title: name }, { ...title, title: name })));
      return (await this.searchEditions(work, region, matches))[0] ?? null;
    });
  }

  private async searchEditions(work: WorkRef, region: string, accepts: (title: DiscoverTitle) => boolean): Promise<DiscoverTitle[]> {
    const [title, author] = [stripBracketedParts(work.title), work.authors[0] ?? ''];
    const results = (await this.wideSearch())
      ? await this.client.search(title, author, region, undefined, AUDIBLE_TASTE_SEARCH_LIMIT)
      : await this.client.search(title, author, region);
    const wanted = workTitleParts(work.title);
    const isExact = ({ title }: DiscoverTitle) => {
      const { full, volume } = workTitleParts(title);
      return full === wanted.full && volume === wanted.volume;
    };
    // "Title: Another Story" also passes as "Title", so it counts only when no exact title is found.
    const matches = results.filter(accepts).sort((a, b) => b.ratingCount - a.ratingCount);
    const exact = matches.filter(isExact);
    return exact.length ? exact : matches;
  }

  async similarTo(asin: string, domain: string): Promise<DiscoverTitle[]> {
    const key = normalizeDiscoverAsin(asin);
    if (!key) throw new DiscoverSourceError('Invalid Audible ASIN', 'lookup');
    return this.lookup('similar', domain, key, (region) => this.client.similar(key, region));
  }

  async firstInSeries(seriesAsin: string, domain: string): Promise<DiscoverTitle[]> {
    const key = normalizeDiscoverAsin(seriesAsin);
    if (!key) throw new DiscoverSourceError('Invalid Audible ASIN', 'lookup');
    return this.lookup('series', domain, key, async (region) => {
      const entries = await this.client.seriesBooks(key, region);
      const single = entries.filter(({ sequence }) => sequence === FIRST_SERIES_INDEX);
      const first = (single.length ? single : entries.filter(({ sequence }) => opensASeries(sequence))).map(({ asin }) => asin);
      const titles = first.length ? await this.client.products(first, region) : [];
      const sold = titles.filter(({ placeholder }) => !placeholder);
      const [missing] = titles;
      if (sold.length || !missing) return sold;
      // Only Audible's stand-in is listed, so the book may be sold under another ID.
      return this.searchEditions(missing, region, (title) => !title.placeholder && !isOtherEdition(title) && sameWork(missing, title));
    });
  }

  /**
   * The reader's own books by Audible ID, as far as Audible answers. Each store knows only its own IDs, and a library can
   * hold another store's, so what the first one lacks is asked of the others. A failed batch is left out, since only genre
   * weights use it.
   */
  async readerTitles(asins: string[], domain: string): Promise<Map<string, DiscoverTitle>> {
    const regions = [...new Set([normalizeAudibleDomain(domain), ...READER_TITLE_DOMAINS])];
    const titles = new Map<string, DiscoverTitle>();
    let wanted = [...new Set(asins.flatMap((asin) => normalizeDiscoverAsin(asin) ?? []))];
    for (const region of regions) {
      if (!wanted.length) break;
      const { found, unavailable } = await this.storeTitles(wanted, region);
      for (const [asin, title] of found) titles.set(asin, title);
      if (unavailable) break;
      wanted = wanted.filter((asin) => !titles.has(asin));
    }
    return titles;
  }

  private async storeTitles(wanted: string[], region: string): Promise<{ found: Map<string, DiscoverTitle>; unavailable: boolean }> {
    const cached = await this.cache.getMany<DiscoverTitle | null>('titles', region, wanted.map(versioned));
    const found = new Map<string, DiscoverTitle>();
    const missing: string[] = [];
    for (const asin of wanted) {
      const title = cached.get(versioned(asin));
      if (title) found.set(asin, title);
      else if (title === undefined) missing.push(asin);
    }

    for (let start = 0; start < missing.length; start += AUDIBLE_PRODUCTS_BATCH_SIZE) {
      const batch = missing.slice(start, start + AUDIBLE_PRODUCTS_BATCH_SIZE);
      try {
        const listings = await this.client.products(batch, region);
        const answers = new Map(listings.flatMap((title) => (title.placeholder ? [] : [[title.asin, title] as const])));
        // A whole batch of nothing can be a fault at Audible, so it is asked for again next time.
        if (!listings.length) continue;
        for (const [asin, title] of answers) found.set(asin, title);
        await this.cache.setMany('titles', region, new Map(batch.map((asin) => [versioned(asin), answers.get(asin) ?? null])));
      } catch (error) {
        if (!(error instanceof DiscoverSourceError)) throw error;
        if (error.scope === 'source') return { found, unavailable: true };
      }
    }
    return { found, unavailable: false };
  }

  private async lookup<T>(kind: DiscoverCacheKind, domain: string, unversionedKey: string, fetch: (region: string) => Promise<T>): Promise<T> {
    const key = versioned(unversionedKey);
    const region = normalizeAudibleDomain(domain);
    const cached = await this.cache.get<T>(kind, region, key);
    if (cached !== undefined) return cached;

    const result = await fetch(region);
    await this.cache.set(kind, region, key, result);
    return result;
  }
}
