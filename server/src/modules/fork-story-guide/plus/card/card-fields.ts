import type { ForkStoryGuideCardSection, StoryGuideEntityKind } from '@bookorbit/types';

import type { GuiseType } from '../guises';

export type CardTier = 'full' | 'brief' | 'line';
export type CardEra = 'earlier' | 'present';

export const MIN_FULL_PASSAGES = 3;
export const MAX_FULL_PASSAGES = 6;
export const PASSAGES_PER_TIER_INCREMENT = 25;
export const PEOPLE_ROWS_PER_REQUEST = 30;
export const LINE_WORDS = 12;
export const PLACE_LINE_WORDS = 22;
export const BRIEF_INTRO_WORDS = 40;
export const PERSON_LINE_WORDS = 25;
const IDENTITY_FACT_CAP = 3;
const IDENTITY_FACT_WORDS = 12;
export const PORTRAIT_WORDS = 110;
export const PROFILE_WORD_LIMIT = 170;
export const PROFILE_FACT_OVERLAP = 0.6;
export const RETENTION_APPEARANCES = 3;
export const RETAINED_WORD_SHARE = 0.6;
export const SIMILAR_TEXT_SHARE = 0.9;
export const LATELY_STALE_UNITS = 4;
export const DUPLICATE_FACT_SHARE = 0.5;
/** Two facts can share one named thing and still tell different events, so the longer one must be covered this far too. */
export const DUPLICATE_LONGER_FACT_SHARE = 1 / 3;
export const SHOWN_FACT_SHARE = 0.7;
export const DUPLICATE_EVENT_SHARE = 0.6;
export const CONTENT_WORD_LENGTH = 5;
export const MAX_EVENTS_PER_UNIT = 3;
export const MAX_EVENT_PEOPLE = 4;
export const EVENT_WORDS = 18;
export const EVENT_QUOTE_WORDS = 12;
export const TIMELINE_NOTE_WORDS = 25;
export const TIMELINE_NOTE_MAX_WORDS = 35;
export const RECORDED_EVENTS_LIMIT = 15;
export const RECORDED_MAJOR_EVENTS_LIMIT = 8;
export const VISIBLE_MAJOR_EVENTS_LIMIT = 4;
export const PERSON_KEY_EVENTS_PER_END = 3;
export const EVENT_VIEW_LIMIT: Partial<Record<StoryGuideEntityKind, number>> = { place: 5, group: 5, object: 4 };

export interface TextField {
  id: ForkStoryGuideCardSection['id'] | 'line';
  label: string;
  words: number;
  rule: 'slow' | 'churn';
}

export interface FactField {
  id: ForkStoryGuideCardSection['id'];
  label: string;
  words: number;
  rule: 'additive' | 'keyed';
  cap: number;
  tag: string;
}

const line: TextField = { id: 'line', label: '', words: LINE_WORDS, rule: 'slow' };
const role: TextField = { id: 'role', label: '', words: 16, rule: 'churn' };
const intro = (words: number): TextField => ({ id: 'intro', label: '', words, rule: 'slow' });
const fact = (id: FactField['id'], label: string, cap: number, words: number, tag: string, rule: FactField['rule'] = 'additive'): FactField => ({
  id,
  label,
  cap,
  words,
  tag,
  rule,
});
export const CARD_FIELDS: Record<StoryGuideEntityKind, { texts: TextField[]; lists: FactField[] }> = {
  character: {
    texts: [{ ...line, words: PERSON_LINE_WORDS }, intro(PORTRAIT_WORDS), { id: 'lately', label: 'Now', words: 25, rule: 'churn' }],
    lists: [
      fact('identity', 'Identity', IDENTITY_FACT_CAP, IDENTITY_FACT_WORDS, 'I'),
      fact('looks', 'Appearance', 5, 10, 'L'),
      fact('nature', 'Personality', 5, 10, 'N'),
      fact('bonds', 'Bonds', 6, 12, 'B', 'keyed'),
      fact('skills', 'Abilities', 12, 12, 'S', 'keyed'),
    ],
  },
  place: {
    texts: [{ ...line, words: PLACE_LINE_WORDS }, intro(45), role],
    lists: [fact('where', 'Location', 3, 12, 'W'), fact('looks', 'Appearance', 4, 12, 'L'), fact('rule', 'Who holds it', 3, 14, 'R')],
  },
  group: {
    texts: [line, intro(45), role],
    lists: [fact('members', 'Known members', 8, 8, 'M', 'keyed'), fact('ways', 'Ways', 5, 12, 'W')],
  },
  object: {
    texts: [line, intro(40), { id: 'holder', label: 'Held by', words: 15, rule: 'churn' }],
    lists: [fact('looks', 'Appearance', 3, 12, 'L'), fact('does', 'What it does', 4, 12, 'D')],
  },
  idea: {
    texts: [line, intro(45), { id: 'inStory', label: 'In the story', words: 30, rule: 'slow' }],
    lists: [fact('works', 'How it works', 5, 14, 'W')],
  },
  event: {
    texts: [line, intro(45), { id: 'outcome', label: 'Outcome', words: 30, rule: 'slow' }],
    lists: [fact('when', 'When and where', 2, 12, 'W')],
  },
};

export function cardTier(kind: StoryGuideEntityKind, count: number, total: number): CardTier {
  const full =
    kind === 'object' || kind === 'event'
      ? MIN_FULL_PASSAGES
      : Math.max(MIN_FULL_PASSAGES, Math.min(MAX_FULL_PASSAGES, Math.ceil(total / PASSAGES_PER_TIER_INCREMENT)));
  return count >= full ? 'full' : count >= MIN_FULL_PASSAGES ? 'brief' : 'line';
}

const part: TextField = { id: 'part', label: 'As this identity', words: 35, rule: 'slow' };
const story = fact('story', 'Cover story', 4, 12, 'C');

export function cardFields(kind: StoryGuideEntityKind, tier: CardTier, guise?: GuiseType) {
  if (guise === 'invented') return { texts: tier === 'line' ? [line] : [line, intro(BRIEF_INTRO_WORDS)], lists: [] };
  if (guise === 'persona' && tier !== 'line') {
    const person = CARD_FIELDS.character;
    return tier === 'brief'
      ? { texts: [person.texts[0], intro(BRIEF_INTRO_WORDS), part], lists: [] }
      : {
          texts: [...person.texts, part],
          lists: [
            ...person.lists.map((field) => (field.id === 'looks' ? { ...field, cap: 3 } : field.id === 'bonds' ? { ...field, cap: 8 } : field)),
            story,
          ],
        };
  }
  if (tier === 'full') return CARD_FIELDS[kind];
  const identity = kind === 'place' ? CARD_FIELDS.place.texts[0] : line;
  if (tier === 'line') return { texts: [identity], lists: [] };
  return {
    texts: [identity, intro(Math.min(CARD_FIELDS[kind].texts[1].words, BRIEF_INTRO_WORDS)), ...(kind === 'place' || kind === 'group' ? [role] : [])],
    lists: kind === 'group' ? CARD_FIELDS.group.lists.filter(({ id }) => id === 'members') : [],
  };
}

export function hasPortrait({ kind, tier, guise }: { kind: StoryGuideEntityKind; tier: CardTier; guise?: { type: GuiseType } }): boolean {
  return kind === 'character' && tier === 'full' && guise?.type !== 'invented';
}
