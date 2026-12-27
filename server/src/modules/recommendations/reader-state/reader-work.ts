import { createHash } from 'node:crypto';

import { discoveryWorkKey } from '../../../common/text-match/discovery-work';
import { normalizeTitleText } from '../../../common/text-match/title-match';
import type { DismissedWork } from '../pipeline/dismissed-work';
import type { WorkRef } from '../pipeline/work-identity';

export const AUDIBLE_ID = /^[A-Z0-9]{10}$/;

export type ReaderWork = DismissedWork & { seriesIndex?: string | null; coverUrl?: string | null; audibleId?: string | null };

export function upstreamWorkKey({ title, authors }: WorkRef): string {
  return discoveryWorkKey(title, authors[0] ?? '');
}

export function upstreamHash(work: WorkRef): string {
  return createHash('sha256').update(upstreamWorkKey(work)).digest('hex');
}

export function muteKey(name: string): string {
  return normalizeTitleText(name).slice(0, 500);
}
