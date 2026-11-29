import type { StoryGuideAnchor, StoryGuideLine, StoryGuideTie } from "./story-guide-payload";

export interface ForkStoryGuideStrand {
  id: string;
  label?: string;
  labelFrom?: StoryGuideAnchor;
  earlier: { from: StoryGuideAnchor; until?: StoryGuideAnchor }[];
}

export interface ForkStoryGuideGuise {
  type: "persona" | "role" | "invented";
  from: StoryGuideAnchor;
  of: { key: string; from: StoryGuideAnchor }[];
}

export interface ForkStoryGuideCardSection {
  id:
    | "intro"
    | "role"
    | "lately"
    | "looks"
    | "nature"
    | "bonds"
    | "skills"
    | "where"
    | "rule"
    | "members"
    | "related"
    | "ways"
    | "holder"
    | "does"
    | "inStory"
    | "works"
    | "outcome"
    | "when"
    | "part"
    | "story";
  label: string;
  type: "text" | "facts";
  /** A role versions the timeline clause shown immediately after the opening description. */
  versions?: (StoryGuideLine & { until?: StoryGuideAnchor })[];
  /** Earlier character facts use their visible stage or strand label within the section. */
  facts?: { from: StoryGuideAnchor; until?: StoryGuideAnchor; text: string; earlier?: true; strand?: string }[];
}

export interface ForkStoryGuideCard {
  v: 1;
  tier: "full" | "brief";
  sections: ForkStoryGuideCardSection[];
  stages?: { strand: string; from: StoryGuideAnchor; text: string }[];
  /**
   * Full fiction characters join the latest visible line and intro with a space in one unheaded
   * opening paragraph. Now (lately) also lists up to three newest matching visible events whose through
   * anchor equals one of this card's last four visible appearance units. Apply the same participant,
   * dated name, join and replacement checks as for Key events. Exclude events shown in Now from
   * Key events, then take the first three and last three weight-3 matches in story order (earlier
   * era first by strand rank, then ascending id). Keep events from earlier units out of Now. Show
   * any overlap once and keep story order. If any matches fall
   * between the two groups, show "N more in the timeline" after the list.
   */
  appearanceUnits?: StoryGuideAnchor[];
  /** Dated appearances used with the strand ranges for card visibility and Now. */
  strandAppearances?: { through: StoryGuideAnchor; strand: string }[];
}

export interface ForkStoryGuideEvent {
  id: number;
  /** Unit end anchors determine visibility and recent-event membership. */
  through: StoryGuideAnchor;
  at?: StoryGuideAnchor;
  text: string;
  who: string[];
  where?: string;
  weight: 2 | 3;
  claim?: true;
  earlier?: true;
  strand?: string;
  replaces?: number;
}

export interface ForkStoryGuideTie extends StoryGuideTie {
  /** Every supporting passage is in an earlier strand. */
  earlier?: true;
  /** The evidence anchor for the relationship that supersedes this one. */
  until?: StoryGuideAnchor;
}
