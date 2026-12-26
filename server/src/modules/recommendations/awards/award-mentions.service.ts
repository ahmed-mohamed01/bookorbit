import type { DiscoverAwardMention } from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { authorToken, sameWork, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import { AwardStoreRepository, type AwardItem } from './award-store.repository';
import { type AwardCatalogBook, type AwardCatalogYear } from './award-year';
import { AWARDS } from './award.config';

const CACHE_MS = 60_000;
const awardNames = new Map(AWARDS.map(({ id, title, category }) => [id, { title, category }]));

export type MentionLookup = ((work: WorkRef) => DiscoverAwardMention[]) & {
  readonly books: readonly AwardCatalogBook[];
};
type IndexedMention = { work: WorkRef; mention: DiscoverAwardMention };

function lookupKeys(work: WorkRef): string[] {
  const { full, main } = workTitleParts(work.title);
  const titles = new Set([full, main].filter(Boolean));
  const authors = new Set(work.authors.map(authorToken).filter(Boolean));
  return [...authors].flatMap((author) => [...titles].map((title) => `${author}\0${title}`));
}

export function sortMentions(mentions: DiscoverAwardMention[]): DiscoverAwardMention[] {
  const seen = new Set<string>();
  return mentions
    .sort((a, b) => Number(b.result === 'winner') - Number(a.result === 'winner') || b.year - a.year)
    .filter(({ awardId, year }) => {
      const key = `${awardId}:${year}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function indexAwardMentions(years: AwardCatalogYear[]): MentionLookup {
  const index = new Map<string, IndexedMention[]>();
  const catalogBooks: AwardCatalogBook[] = [];
  for (const { awardId, year, books } of years) {
    const award = awardNames.get(awardId);
    if (!award) continue;
    for (const work of books) {
      catalogBooks.push(work);
      const entry = { work, mention: { ...award, awardId, year, result: work.result } };
      for (const key of lookupKeys(work)) {
        const entries = index.get(key);
        if (entries) entries.push(entry);
        else index.set(key, [entry]);
      }
    }
  }
  const lookup = (work: WorkRef) => {
    const candidates = new Set(lookupKeys(work).flatMap((key) => index.get(key) ?? []));
    return sortMentions([...candidates].filter((entry) => sameWork(work, entry.work)).map(({ mention }) => mention));
  };
  return Object.assign(lookup, { books: catalogBooks });
}

@Injectable()
export class AwardMentionsService {
  private readonly logger = new Logger(AwardMentionsService.name);
  private cache?: { expiresAt: number; lookup: Promise<MentionLookup> };

  constructor(private readonly store: AwardStoreRepository) {}

  lookup(): Promise<MentionLookup> {
    const now = Date.now();
    if (this.cache && this.cache.expiresAt > now) return this.cache.lookup;
    const lookup = this.load(now);
    this.cache = { expiresAt: now + CACHE_MS, lookup };
    return lookup;
  }

  /** The saved details of the award books with these titles. Without them the books still show, with less about each. */
  async details(titles: string[]): Promise<AwardItem[]> {
    const startedAt = Date.now();
    try {
      return await this.store.matchedItems(titles);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_details] [fail] titles=${titles.length} durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="Could not read saved award details" - showing recommended books without them`,
      );
      return [];
    }
  }

  private async load(startedAt: number): Promise<MentionLookup> {
    const parts = await Promise.allSettled([this.store.latestCatalog(), this.store.historyCatalog()]);
    const years = parts.flatMap((part, index) => {
      if (part.status === 'fulfilled') return part.value;
      const errorClass = part.reason instanceof Error ? part.reason.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_mentions] [fail] source=${index === 0 ? 'latest' : 'history'} durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="Could not read award mentions" - award mentions unavailable for this source`,
      );
      return [];
    });
    return indexAwardMentions(years);
  }
}
