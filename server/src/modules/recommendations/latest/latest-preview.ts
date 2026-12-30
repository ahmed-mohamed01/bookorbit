import { createHash } from 'node:crypto';

import {
  isSettledBookRequestStatus,
  type DiscoverItem,
  type DiscoverLatestCard,
  type DiscoverLatestGroup,
  type DiscoverLatestResponse,
} from '@bookorbit/types';

import { discoverDay } from '../discover-day';
import { isColliderUrl } from '../web/collider';

export const LATEST_PREVIEW_SIZE = 20;

export function latestGroup({
  source,
  id: cardId,
  articleUrl,
}: Pick<DiscoverLatestCard, 'source' | 'id' | 'articleUrl'>): DiscoverLatestGroup | undefined {
  if (articleUrl && isColliderUrl(articleUrl)) return 'critics';
  if (cardId.startsWith('list:reddit:')) return 'readers';
  switch (source) {
    case 'made_for_you':
      return undefined;
    case 'award':
      return 'awards';
    case 'book_clubs':
      return 'clubs';
    case 'guardian':
    case 'npr':
      return 'critics';
    case 'web':
      return 'web';
    default:
      return 'readers';
  }
}

export function withPreview<T extends DiscoverLatestCard>(card: T, books: DiscoverItem[]): T {
  const group = latestGroup(card);
  return { ...card, ...(group ? { group } : {}), books };
}

/** Owned or being fetched already, in either format. */
export function isTaken(item: DiscoverItem): boolean {
  return [item.ebook, item.audiobook].some(
    ({ ownedBookId, requestId, requestStatus }) =>
      ownedBookId !== null || (requestId !== null && (!requestStatus || !isSettledBookRequestStatus(requestStatus))),
  );
}

export function latestPick(
  cards: DiscoverLatestCard[],
  userId: number,
  now: Date,
  skip: ReadonlySet<string> = new Set(),
): DiscoverLatestResponse['pick'] {
  const seed = `${userId}:${discoverDay(now)}`;
  let pick: DiscoverLatestResponse['pick'];
  let first = '';
  for (const card of cards) {
    if (card.kind === 'made') continue;
    for (const item of card.books ?? []) {
      if (isTaken(item) || skip.has(item.workKey)) continue;
      const key = createHash('sha256').update(`${seed}:${item.workKey}:${card.id}`).digest('hex');
      if (!pick || key < first) {
        pick = { item, cardId: card.id };
        first = key;
      }
    }
  }
  return pick;
}
