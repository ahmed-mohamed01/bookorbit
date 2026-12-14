import type { DiscoverAwardId, DiscoverBrowseHeader, DiscoverBrowseSource } from '@bookorbit/types';

import type { BuiltItem } from '../pipeline/pick-scoring';

/** A browse header before the books are annotated for a reader; `total` is items.length. */
export interface BrowseHeaderDraft {
  id: string;
  kind: DiscoverBrowseHeader['kind'];
  source: DiscoverBrowseSource;
  awardId?: DiscoverAwardId;
  title: string;
  subtitle?: string;
  sourceUrl?: string;
  year: number | null;
  lane?: DiscoverBrowseHeader['lane'];
  about?: string;
  items: BuiltItem[];
}
