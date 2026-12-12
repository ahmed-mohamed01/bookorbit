import { normalizeAudibleDomain } from '../../common/utils/metadata-provider-hosts.utils';

import type { DiscoverCache, DiscoverCacheKind } from './discover-cache';
import { EXCLUDED_PICK_TITLE_PATTERN, FIRST_SERIES_INDEX } from './discover.constants';
import type { Seed } from './pipeline/seed-selection';
import { sameWork, stripBracketedParts, workHash } from './pipeline/work-identity';
import { normalizeDiscoverAsin, type AudibleSimilarClient, type DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

export class DiscoverTitlesService {
  constructor(
    private readonly client: Pick<AudibleSimilarClient, 'products' | 'search' | 'similar' | 'seriesBooks'>,
    private readonly cache: DiscoverCache,
  ) {}

  async matchSeed(seed: Seed, domain: string): Promise<DiscoverTitle | null> {
    return this.lookup('match', domain, workHash(seed), async (region) => {
      const asin = normalizeDiscoverAsin(seed.audibleId);
      const matchesSeed = (title: DiscoverTitle) => !EXCLUDED_PICK_TITLE_PATTERN.test(title.title) && sameWork(seed, title);
      if (asin) {
        const stored = (await this.client.products([asin], region)).find(matchesSeed);
        if (stored) return stored;
      }

      const results = await this.client.search(stripBracketedParts(seed.title), seed.authors[0] ?? '', region);
      let best: DiscoverTitle | null = null;
      for (const title of results) {
        if (matchesSeed(title) && (!best || title.ratingCount > best.ratingCount)) best = title;
      }
      return best;
    });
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
      const first = entries.filter(({ sequence }) => sequence === FIRST_SERIES_INDEX).map(({ asin }) => asin);
      return first.length ? this.client.products(first, region) : [];
    });
  }

  private async lookup<T>(kind: DiscoverCacheKind, domain: string, key: string, fetch: (region: string) => Promise<T>): Promise<T> {
    const region = normalizeAudibleDomain(domain);
    const cached = await this.cache.get<T>(kind, region, key);
    if (cached !== undefined) return cached;

    const result = await fetch(region);
    await this.cache.set(kind, region, key, result);
    return result;
  }
}
