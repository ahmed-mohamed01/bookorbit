import type { ForkStoryGuideEventReference, ForkStoryGuideOrigin, ForkStoryGuideSeries, StoryGuideEntityKind } from '@bookorbit/types';
import type { CardEvent } from '../card/card-events';
import type { CardState } from '../card/card-state';

export type MainVolume = Omit<ForkStoryGuideSeries, 'v' | 'role'> & { seriesId: number; role: 'main' };
export type SeriesVolume = MainVolume | (Omit<MainVolume, 'role'> & { role: 'side' });

export interface LedgerEntry {
  key: string;
  name: string;
  names: string[];
  kind: StoryGuideEntityKind;
  first: number;
  last: number;
  positions: number[];
  joins: { key: string; name: string; first: number }[];
  guise?: true;
  standIn?: true;
  title?: true;
  tier: CardState['tier'];
}

export interface SeriesEvent extends Pick<CardEvent, 'text' | 'weight' | 'claim' | 'era'> {
  id: number;
  origin: ForkStoryGuideOrigin;
  who: string[];
  where?: string;
  followed?: ForkStoryGuideEventReference;
  replaces?: number;
}

export interface ClosingState {
  v: 1;
  lineage: string[];
  volume: MainVolume;
  ledger: LedgerEntry[];
  cards: Record<string, CardState>;
  events: SeriesEvent[];
  narrator?: { key: string; title: string };
}

declare module '../../../story-guides/pipeline/story-guide-subject' {
  interface StoryGuideSubject {
    volume?: SeriesVolume;
    seed?: ClosingState;
  }
}
