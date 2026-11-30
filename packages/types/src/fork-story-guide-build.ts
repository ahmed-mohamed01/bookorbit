/** What the whole book took to build: model time and, for managers, dollars, including results reused from earlier builds. */
export interface ForkStoryGuideBuildStats {
  seconds: number;
  /** Some reused steps were timed from learned rates, not measured in this build. */
  estimated: boolean;
  /** Managers only. Null when no step had a price. */
  cost?: number | null;
}

declare module "./story-guide" {
  interface StoryGuideInfo {
    /** Absent on guides published before build stats were recorded. */
    build?: ForkStoryGuideBuildStats;
  }
}
