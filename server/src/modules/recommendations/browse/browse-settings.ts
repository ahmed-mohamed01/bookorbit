import type { DiscoverAwardId, DiscoverBrowseSettings, DiscoverBrowseSource } from '@bookorbit/types';

import { AWARDS } from '../awards/award.config';

export type RawBrowseSettings = Partial<{
  sourcesOff: string[];
  awardsOff: string[];
  pageSize: number;
  libraryId: number | null;
}>;

const sources: ReadonlySet<string> = new Set<DiscoverBrowseSource>([
  'for_you',
  'top_picks',
  'npr',
  'goodreads',
  'guardian',
  'collider',
  'hardcover',
  'book_clubs',
  'awards',
]);
const awards: ReadonlySet<string> = new Set(AWARDS.map(({ id }) => id));

export function normalizeSettings(raw: Partial<DiscoverBrowseSettings> | null): DiscoverBrowseSettings;
export function normalizeSettings(raw: RawBrowseSettings | null): DiscoverBrowseSettings;
export function normalizeSettings(raw: RawBrowseSettings | null): DiscoverBrowseSettings {
  const pageSize = raw?.pageSize;
  return {
    sourcesOff: [...new Set(raw?.sourcesOff)].filter((id): id is DiscoverBrowseSource => sources.has(id)),
    awardsOff: [...new Set(raw?.awardsOff)].filter((id): id is DiscoverAwardId => awards.has(id)),
    pageSize: pageSize === 10 || pageSize === 50 ? pageSize : 20,
    libraryId: raw?.libraryId ?? null,
  };
}
