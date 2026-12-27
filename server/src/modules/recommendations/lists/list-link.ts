import type { RecommendationLink, DiscoverListId, DiscoverSignal } from '@bookorbit/types';

import { CHOICE_CATEGORIES } from './list.config';
import type { StoredList } from './list-store.repository';
import { NPR_CATEGORIES } from './npr.parser';

interface ListIdentity {
  id: DiscoverListId;
  key: string;
  category?: string;
}

export function listIdentity(id: string): ListIdentity | undefined {
  const [source, , category] = id.split(':');
  if (source === 'guardian') return { id: 'guardian', key: 'guardian' };
  if (source === 'hardcover') return { id: 'hardcover', key: id };
  if (source === 'npr') {
    const match = NPR_CATEGORIES.find(({ id }) => id === category);
    if (match) return { id: 'npr', key: `npr:${match.id}`, category: match.title };
  }
  if (source === 'goodreads-choice') {
    const match = CHOICE_CATEGORIES.find(({ id }) => id === category);
    if (match) return { id: 'goodreads_choice', key: `goodreads_choice:${match.id}`, category: match.name };
  }
  return undefined;
}

export function guardianYear(list: Pick<StoredList, 'publishedAt'>): number {
  return new Date(list.publishedAt ?? 0).getUTCFullYear();
}

export function listYear(list: Pick<StoredList, 'source' | 'publishedAt' | 'year'>): number | null {
  return list.source === 'guardian' ? guardianYear(list) : list.year;
}

export function listLink(id: string, year: number | null): Extract<RecommendationLink, { kind: 'list' }> | undefined {
  const identity = listIdentity(id);
  return identity && { kind: 'list', list: identity.id, key: identity.key, year: Number.isFinite(year) ? year : null };
}

export function linkedListSignal(
  id: string,
  listTitle: string,
  year: number | null,
  result: 'winner' | 'nominee' | null,
  otherListCount: number,
): Extract<DiscoverSignal, { kind: 'list' }> {
  const link = listLink(id, year);
  return { kind: 'list', listTitle, year, result, otherListCount, ...(link ? { link } : {}) };
}

export function withoutLegacyListLink(signal: DiscoverSignal): DiscoverSignal {
  if (signal.kind !== 'list' || signal.link?.kind !== 'list' || signal.link.key) return signal;
  const label = { ...signal };
  delete label.link;
  return label;
}
