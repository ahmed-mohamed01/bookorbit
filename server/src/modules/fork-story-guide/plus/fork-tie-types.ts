import { storyGuideTieType, type StoryGuideEntityKind } from '@bookorbit/types';

/** A tie type Plus checks itself. Upstream's registry is never asked about these. */
export interface PlusTieType {
  type: string;
  symmetric: boolean;
  /** English fallback, read as "a <label> b". */
  label: string;
  /** English fallback, read as "b <reverseLabel> a". Absent on a symmetric type. */
  reverseLabel?: string;
  from: readonly StoryGuideEntityKind[];
  to: readonly StoryGuideEntityKind[];
}

const CONCEPT: readonly StoryGuideEntityKind[] = ['idea', 'object', 'group', 'event'];
const PERSON_SIDE: readonly StoryGuideEntityKind[] = ['character', 'group'];
const CREATION_FROM: readonly StoryGuideEntityKind[] = ['object', 'idea', 'group', 'event', 'place'];
const NOT_A_PERSON: readonly StoryGuideEntityKind[] = ['place', 'group', 'event', 'object', 'idea'];

const directed = (type: string, label: string, reverseLabel: string, from: readonly StoryGuideEntityKind[], to: readonly StoryGuideEntityKind[]) => ({
  type,
  symmetric: false,
  label,
  reverseLabel,
  from,
  to,
});

const creation = (from: readonly StoryGuideEntityKind[]): PlusTieType[] =>
  (
    [
      ['written_by', 'written by', 'wrote'],
      ['designed_by', 'designed by', 'designed'],
      ['built_by', 'built by', 'built'],
      ['founded_by', 'founded by', 'founded'],
      ['led_by', 'led by', 'led'],
      ['discovered_by', 'discovered by', 'discovered'],
    ] as const
  ).map(([type, label, reverse]) => directed(type, label, reverse, from, PERSON_SIDE));

export const NONFICTION_LINK_TYPES: readonly PlusTieType[] = [
  directed('part_of', 'part of', 'has part', CONCEPT, CONCEPT),
  directed('kind_of', 'a kind of', 'kinds', CONCEPT, CONCEPT),
  directed('example_of', 'an example of', 'examples', CONCEPT, CONCEPT),
  directed('method_for', 'a way to reach or achieve', 'ways to reach it', CONCEPT, CONCEPT),
  directed('leads_to', 'leads to', 'follows from', CONCEPT, CONCEPT),
  directed('requires', 'requires', 'required by', CONCEPT, CONCEPT),
  { type: 'contrasts_with', symmetric: true, label: 'contrasts with', from: CONCEPT, to: CONCEPT },
  directed('risk_of', 'a risk of', 'risks', CONCEPT, CONCEPT),
  directed('objection_to', 'an objection to', 'objections', CONCEPT, CONCEPT),
  directed('evidence_for', 'evidence for', 'evidence', CONCEPT, CONCEPT),
  directed('proposed_by', 'proposed by', 'proposed', CONCEPT, PERSON_SIDE),
  directed('criticized_by', 'criticised by', 'criticises', CONCEPT, PERSON_SIDE),
  directed('works_at', 'works at', 'people here', ['character'], ['group', 'place']),
  { type: 'worked_with', symmetric: true, label: 'worked with', from: PERSON_SIDE, to: PERSON_SIDE },
  ...creation(CONCEPT),
];

export const FICTION_PLUS_TIE_TYPES: readonly PlusTieType[] = [
  directed('protects', 'protects', 'protected by', PERSON_SIDE, ['character', 'group', 'place', 'object']),
  directed('distrusts', 'distrusts', 'distrusted by', PERSON_SIDE, PERSON_SIDE),
  { type: 'opposes', symmetric: true, label: 'opposes', from: PERSON_SIDE, to: PERSON_SIDE },
  directed('likes', 'likes', 'liked by', ['character'], NOT_A_PERSON),
  directed('dislikes', 'dislikes', 'disliked by', ['character'], NOT_A_PERSON),
  ...creation(CREATION_FROM),
];

/** Nonfiction types between two concepts; people and creation links have a person side. */
export const CONCEPT_LINK_TYPES: ReadonlySet<string> = new Set(
  NONFICTION_LINK_TYPES.filter(({ from, to }) => from === CONCEPT && to === CONCEPT).map(({ type }) => type),
);

/** Fiction types that ship only when two or more passages support them. */
export const TWO_PASSAGE_TYPES: ReadonlySet<string> = new Set(['opposes', 'protects', 'distrusts', 'likes', 'dislikes']);

const NONFICTION_BY_NAME = new Map(NONFICTION_LINK_TYPES.map((info) => [info.type, info]));
const FICTION_BY_NAME = new Map(FICTION_PLUS_TIE_TYPES.map((info) => [info.type, info]));

export function nonfictionLinkType(type: string): PlusTieType | undefined {
  return NONFICTION_BY_NAME.get(type);
}

export function fictionPlusTieType(type: string): PlusTieType | undefined {
  return FICTION_BY_NAME.get(type);
}

/** Plus's registry first, then upstream's: what dating and sorting ask of any shipped tie. */
export function anyPlusTieType(type: string): Pick<PlusTieType, 'type' | 'symmetric' | 'label' | 'reverseLabel'> | undefined {
  return FICTION_BY_NAME.get(type) ?? NONFICTION_BY_NAME.get(type) ?? storyGuideTieType(type);
}

/** The answer's type as upstream reads it: the part after any "group:" prefix, trimmed and lowercased. */
export function readTieType(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.split(':').at(-1)!.trim().toLowerCase();
}
