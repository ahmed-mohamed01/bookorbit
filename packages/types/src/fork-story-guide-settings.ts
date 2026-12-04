export type ForkStoryGuidePipeline = "plus" | "upstream";

export interface ForkStoryGuideSettings {
  pipeline: ForkStoryGuidePipeline;
  cards: boolean;
}
