import type { DiscoverAwardId, DiscoverBrowseHeader, DiscoverBrowseSource, DiscoverSection } from '@bookorbit/types';

import type { StoredList } from '../lists/list-store.repository';
import type { BuiltItem, SeedWork } from '../pipeline/pick-scoring';

/** A browse header before the books are annotated for a reader; `total` is items.length. */
export interface BrowseHeaderDraft {
  id: string;
  kind: DiscoverBrowseHeader['kind'];
  /** web: a list a web search found. Only Latest shows those, so no reader setting names them. */
  source: DiscoverBrowseSource | 'web';
  awardId?: DiscoverAwardId;
  title: string;
  subtitle?: string;
  seed?: DiscoverSection['seed'];
  sourceUrl?: string;
  publishedAt?: Date | null;
  year: number | null;
  lane?: DiscoverBrowseHeader['lane'];
  about?: string;
  items: BuiltItem[];
  /** The saved list, for one Latest does not carry. Never sent. */
  stored?: StoredList;
  /** The reader's own books that the row's words name. Never sent. */
  names?: SeedWork[];
}
