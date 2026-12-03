import type { StoryGuideAnchor } from "./story-guide-payload";

export interface ForkStoryGuideOrigin {
  book: number;
  chapter: string;
  at: StoryGuideAnchor;
}

export interface ForkStoryGuideEventReference {
  book?: number;
  id: number;
  text: string;
  origin?: ForkStoryGuideOrigin;
}

export interface ForkStoryGuideSeen {
  count: number;
  first: ForkStoryGuideOrigin;
  latest: ForkStoryGuideOrigin[];
  current?: ForkStoryGuideOrigin[];
}

export interface ForkStoryGuideSeries {
  v: 1;
  position: number;
  index: string;
  role: "main" | "side";
  prev: string | null;
  gaps?: number[];
  gapThrough?: number;
}

declare module "./story-guide-payload" {
  interface StoryGuidePayloadV1 {
    series?: ForkStoryGuideSeries;
  }

  interface StoryGuideLine {
    origin?: ForkStoryGuideOrigin;
  }

  interface StoryGuideEntity {
    since?: number;
  }

  interface StoryGuideJoin {
    since?: number;
  }
}

declare module "./fork-story-guide-card" {
  interface ForkStoryGuideCardFact {
    eraLabel?: string;
    origin?: ForkStoryGuideOrigin;
    cause?: ForkStoryGuideEventReference;
    seen?: ForkStoryGuideSeen;
  }

  interface ForkStoryGuideEvent {
    origin?: ForkStoryGuideOrigin;
    follows?: ForkStoryGuideEventReference;
  }
}
