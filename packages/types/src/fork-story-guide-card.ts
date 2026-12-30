import type { StoryGuideAnchor, StoryGuideLine, StoryGuideTie } from "./story-guide-payload";
import type { ForkStoryGuideOrigin } from "./fork-story-guide-series";

export interface ForkStoryGuideStrand {
  id: string;
  label?: string;
  labelFrom?: StoryGuideAnchor;
  earlier: { from: StoryGuideAnchor; until?: StoryGuideAnchor }[];
}

export interface ForkStoryGuideGuise {
  type: "persona" | "role" | "invented";
  from: StoryGuideAnchor;
  /** strand is the strand of the passage that links the guise, for per-position earlier checks. */
  of: { key: string; from: StoryGuideAnchor; strand?: string }[];
}

export interface ForkStoryGuideCardFact {
  from: StoryGuideAnchor;
  until?: StoryGuideAnchor;
  text: string;
  earlier?: true;
  strand?: string;
}

export interface ForkStoryGuideEvidence {
  /** The unit in which the evidence was recorded. Never later than the version that uses it. */
  through: StoryGuideAnchor;
  text: string;
  /** Set when the evidence comes from an earlier book of the series. */
  origin?: ForkStoryGuideOrigin;
}

export interface ForkStoryGuidePoint {
  text: string;
  evidence: ForkStoryGuideEvidence[];
}

export interface ForkStoryGuideCardSection {
  id:
    | "intro"
    | "role"
    | "lately"
    | "identity"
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
  versions?: (StoryGuideLine & { until?: StoryGuideAnchor; points?: ForkStoryGuidePoint[] })[];
  /** Earlier character facts use their visible stage or strand label within the section. */
  facts?: ForkStoryGuideCardFact[];
}

export interface ForkStoryGuideCard {
  v: 1;
  narratorStandIn?: true;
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
  /** Any type: upstream's registry or one of Plus's, which a client that does not know it shows by label. */
  type: string;
  /** English fallback for a Plus type, read as "b <reverseLabel> a". */
  reverseLabel?: string;
  /** Every supporting passage is in an earlier strand at the end of the book. */
  earlier?: true;
  /**
   * The strands of the supporting passages. A reader at a position marks the tie earlier when every
   * listed strand has an earlier range covering that position, as for card facts.
   */
  strands?: string[];
  /** The evidence anchor for the relationship that supersedes this one. */
  until?: StoryGuideAnchor;
}
