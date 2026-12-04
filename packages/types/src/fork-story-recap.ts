import type { BookKnowledgeXrayEntity, BookKnowledgeXrayLink, BookKnowledgeXrayMode, StoryGuideChronicle } from "./book-knowledge";
import type { StoryGuideEntity, StoryGuideJoin, StoryGuidePayloadV1 } from "./story-guide-payload";

import type { ForkStoryGuideCard, ForkStoryGuideEvent, ForkStoryGuideGuise, ForkStoryGuideStrand, ForkStoryGuideTie } from "./fork-story-guide-card";

export * from "./fork-story-guide-card";
export * from "./fork-story-guide-build";
export * from "./fork-story-guide-series";
export * from "./fork-story-guide-peek";
export * from "./fork-story-guide-settings";

export type ForkStoryGuidePayload = Omit<StoryGuidePayloadV1, "entities" | "ties"> & {
  entities: (Omit<StoryGuideEntity, "joins"> &
    Partial<Pick<BookKnowledgeXrayEntity, "importance" | "count">> & {
      card?: ForkStoryGuideCard;
      narratorStandIn?: true;
      guise?: ForkStoryGuideGuise;
      joins: (StoryGuideJoin & { card?: ForkStoryGuideCard; narratorStandIn?: true })[];
    })[];
  ties: ForkStoryGuideTie[];
  events?: ForkStoryGuideEvent[];
  /** In story order. Each range becomes visible at its opening unit. */
  strands?: ForkStoryGuideStrand[];
  links?: BookKnowledgeXrayLink[];
  chronicle?: StoryGuideChronicle;
  /** Absent on guides built before the mode was recorded; those read as fiction. */
  mode?: BookKnowledgeXrayMode;
};

export interface ForkStoryGuideCut {
  s: number;
  placedQuotes: string[];
}

export interface ForkStoryRecap {
  state: "ok" | "no-position";
  position?: { chapterIndex: number; percentage: number; cfi: string; chapterTitle: string | null };
  cut: ForkStoryGuideCut | null;
  previously: { s: number; title: string | null; text: string }[];
  stop: { state: "ok"; text: string; cached: boolean } | { state: "unplaced" | "skipped" | "off" | "budget" | "cap" | "failed"; code?: string };
}
