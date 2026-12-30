import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import { firstSentence, sentencesWithHonorifics } from '../profile-length';
import { escapeRegExp, WORD_CHAR } from '../../../story-guides/pipeline/name-text';
import { ENGLISH_STORY_LEXICON } from '../../../story-guides/pipeline/story-lexicon';
import { DUPLICATE_EVENT_SHARE, hasPortrait, PORTRAIT_WORDS, PROFILE_FACT_OVERLAP, SIMILAR_TEXT_SHARE } from './card-fields';
import {
  cardFactWindow,
  distinctBonds,
  contentWords,
  countDrop,
  guardedText,
  wordShare,
  type CardNames,
  type CardPoint,
  type CardRow,
  type CardState,
  type DropCounts,
} from './card-state';
import { portraitFactEvidence, type PortraitDeed, type PortraitFact, type PortraitOther } from './portrait-evidence';

export type PortraitEvidence = PortraitDeed | PortraitFact;

const REFRESH_FACT_COUNT = 3;
const NARRATION_SHARE = 0.5;
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

const DEFINING_WORDS = 20;
const POINT_WORDS = 16;
const MAX_POINTS = 3;
/** More than are shown, so that the evidence check can take some out without leaving the opening thin. */
const OFFERED_POINTS = 5;
export const PORTRAIT_CHECK_BATCH = 40;

export const PORTRAIT_SYSTEM = `A reader opens this card to ask who a person is. Continue the given line so that both read as one paragraph. The reader has just read that line: never say again what it says, in any wording. What you are given is all you know. You may recognise the book, but the reader has only come this far, so add nothing from memory.
defining: the one piece of background that explains this person and that the line leaves out: something they did or that happened to them before this story, where they come from, or a secret they carry. State it outright in at most ${DEFINING_WORDS} words, staying close to the words of its evidence: add no "once", "since then" or reason that is not there. It must rest on a deed of kind identity or marked past. When several qualify, take the one that would most change how a reader sees this person. A nationality, an age, a job or a family tie is not enough. Use null when there is none. What they do in the course of the story is never defining.
points: up to ${OFFERED_POINTS} sentences of at most ${POINT_WORDS} words, the most telling first. The first ${MAX_POINTS} that hold up are shown. Each says what kind of person this is, or what they are to someone else, the way a friend who knows the story would put it. Start from what the person is like or whom they care about, and let a deed prove it. Say the point and stop, because the reader can open the evidence beside the sentence. A sentence that tells what happened is thrown away: for a deed where she kills an attacker to save a guard, never write "She kills an attacker to save a guard", but "Her own people come first, and she will fight for them." Use each deed for one point only. Say it directly: "She speaks her mind", not "She is the one who speaks her mind". A deed put in general words, such as that someone helps others in an emergency, is not a point. Nor is a trait or bond said over again: the card lists those, so for the trait "protective of his pupils" never write "He is protective of his pupils", but what it comes to in this person: "A pupil in trouble gets him out of his chair faster than any order." others lists what is known of the other characters. Use it only to choose what sets this person apart, and never compare them in the sentence: no "the only one", "before anyone else" or "where others would".
evidence: one or two ids for each sentence, from nature, bonds or deeds: the items the sentence really rests on. The reader opens them to learn more than the sentence says, so whenever a deed shows the trait or bond, cite that deed with it. Someone who saw only those items must agree with every part of the sentence: no cause, order, number or "only" that they do not show. If nothing supports a point, choose another point. Fewer good points beat more weak ones.
Leave out a sentence that would fit most of the people in others. No lists of traits, looks or skills, and no stock phrases. No current whereabouts, no endings, no empty praise, no invented feelings or motives. When items disagree, the later chapter is right.
Use the pronoun that the line, the evidence or the scenes use for this person, and do not begin every sentence the same way. A name does not tell you the pronoun: when nothing you are given shows it, write the name instead and never guess. Use the present tense, except for past deeds or when time is earlier or deceased. scenes only show the pronoun and the manner. A deed marked past may support defining only, in the past tense. Write in the language of the evidence.
Return JSON with defining and points. points may be empty.

Invented example, for the line "Maren Voss is a harbour pilot in Saltmere and Tobin's elder sister.":
{"defining":{"text":"She wrecked the Heron on purpose to stop a slaver, and let everyone think it was drink.","evidence":["d3"]},"points":[{"text":"Her own good name comes last with her, well behind other people's safety.","evidence":["d7"]},{"text":"Ilse gets the gentler side of her, as pupil and stowaway both.","evidence":["b1","d5"]},{"text":"Asking for help does not come to her, not even with Tobin.","evidence":["d9"]}]}`;

export const PORTRAIT_CHECK_SYSTEM = `Each numbered item makes a point about the named person and gives the evidence for it. You may recognise the book, but use nothing you remember of it: the evidence is all you know.
Flag an item when it tells the reader something the evidence does not: an event, cause, order or number that is not there, or a comparison with other people such as "the only one" or "before anyone else". Flag it too when it turns the evidence round or fits someone else.
Do not flag a fair judgement of character that follows from the evidence, or the same thing in other words: someone called blunt does say what she thinks, and someone who carries strangers out of a fire does put others first. Do not flag a small word that changes nothing.
Return only JSON as {"unsupported":[{"id":1,"claim":"the words of the point that the evidence does not show"}]}, or an empty array when every item is supported.`;

const evidenceSchema = {
  type: 'object',
  properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } },
  required: ['text', 'evidence'],
  additionalProperties: false,
};

interface PortraitSentence {
  text: string;
  evidence: string[];
}

interface PortraitAnswer {
  defining: PortraitSentence | null;
  points: PortraitSentence[];
}

export function readPortrait({ defining, points }: Record<string, unknown>): PortraitAnswer | null {
  const sentence = (value: unknown): value is PortraitSentence =>
    !!value &&
    typeof value === 'object' &&
    'text' in value &&
    typeof value.text === 'string' &&
    'evidence' in value &&
    Array.isArray(value.evidence) &&
    value.evidence.every((id: unknown) => typeof id === 'string');
  if ((defining !== null && !sentence(defining)) || !Array.isArray(points) || !points.every(sentence)) return null;
  return { defining, points };
}

/** The flagged ids, or null when the reply is not a list of items from this request. */
export function readPortraitCheck({ unsupported }: Record<string, unknown>, asked: ReadonlySet<number>): Set<number> | null {
  if (!Array.isArray(unsupported)) return null;
  const ids = unsupported.map((item: { id?: unknown } | null) => item?.id);
  return ids.every((id): id is number => typeof id === 'number' && asked.has(id)) ? new Set(ids) : null;
}

export function portraitCheckRequest(items: readonly { id: number; person: string; point: string; evidence: string[] }[]): AiStepRequest {
  return {
    system: PORTRAIT_CHECK_SYSTEM,
    user: JSON.stringify(items),
    schema: {
      type: 'object',
      properties: {
        unsupported: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'integer' }, claim: { type: 'string' } },
            required: ['id', 'claim'],
            additionalProperties: false,
          },
        },
      },
      required: ['unsupported'],
      additionalProperties: false,
    },
    maxOutputTokens: 1200,
    effort: 'minimal',
  };
}

const SCENE_LIMIT = 6;
const SCENE_WORDS = 240;

export function portraitScenes(passages: readonly { text: string }[], names: readonly string[], honorifics?: ReadonlySet<string>): string[] {
  const forms = [...new Set(names.map((name) => name.trim()).filter((name) => name.length > 1))];
  if (!forms.length) return [];
  const pattern = new RegExp(`(?<!${WORD_CHAR})(?:${forms.map(escapeRegExp).join('|')})(?!${WORD_CHAR})`, 'u');
  const scenes: string[] = [];
  let words = 0;
  for (const { text } of passages) {
    const parts = (honorifics ? [...sentencesWithHonorifics(text, honorifics)] : sentencesOf(text))
      .map((sentence) => sentence.replace(/\s+/gu, ' ').trim())
      .filter(Boolean);
    for (let index = 0; index < parts.length; index++) {
      if (!pattern.test(parts[index])) continue;
      const scene = [parts[index], parts[index + 1]].filter(Boolean).join(' ');
      const length = scene.split(' ').length;
      if (words + length > SCENE_WORDS) continue;
      scenes.push(scene);
      words += length;
      index++;
      if (scenes.length >= SCENE_LIMIT) return scenes;
    }
  }
  return scenes;
}

export const PERSONA_PORTRAIT_SYSTEM = `Write a portrait that continues the given identity sentence. The subject is not a person but an
identity that the named person puts on. Describe the part as it is played: how this identity
presents itself, how it comes across to the people who meet it, and what it claims to be. Do not
describe the person underneath or their real feelings. Two or three sentences, at most 50 words.
Start with a descriptive phrase. Never repeat anything in the identity sentence. Never narrate
actions or events. Use only the given facts, in their language. If there is too little, send an
empty summary.
Return only JSON as {"summary":"..."}.`;

const CARRIED_PORTRAIT_RULE = `Rewrite within ${PORTRAIT_WORDS} words and two to four sentences. Use previousIntro as context. Choose the most telling details that remain true and incorporate what the given facts have changed. You may shorten or omit details from the old portrait to make room.`;
const EARLIER_BOOK_PORTRAIT_RULE = 'An item marked earlierBook is older than every numbered chapter.';

export function portraitRequest(
  row: CardRow,
  card: CardState,
  force = false,
  bondKey?: (name: string) => string,
  series = false,
  grounding?: () => {
    unit: number;
    deeds: readonly PortraitDeed[];
    others: readonly PortraitOther[];
    scenes: () => readonly string[];
    newMajorEvent?: boolean;
  },
): (AiStepRequest & { evidence?: readonly PortraitEvidence[] }) | undefined {
  const line = card.texts.line;
  if (!hasPortrait(row) || !line) return undefined;
  const summary = card.texts.intro;
  const since = card.opened?.unit ?? summary?.from;
  const persona = row.guise?.type === 'persona';
  const input = persona ? undefined : grounding?.();
  const window = cardFactWindow(row, card, true, series, false);
  const all = distinctBonds(
    input ? window.filter((fact) => fact.from <= input.unit && portraitFactEvidence(fact).unit <= input.unit) : window,
    bondKey,
  );
  const facts = all.filter(({ era }) => !card.seenPresent || era === 'present');
  const texts = (field: string) => facts.filter((fact) => fact.field === field).map(({ text }) => text);
  // An identity fact is already counted among the card's facts.
  const told = input?.deeds.filter(({ kind }) => kind !== 'identity') ?? [];
  if (!persona && since === undefined && all.length + told.length < REFRESH_FACT_COUNT) return undefined;
  if (!force && !row.joined?.length) {
    if (persona && since === undefined && all.length < REFRESH_FACT_COUNT) return undefined;
    if (since !== undefined && line.from <= since && !input?.newMajorEvent) {
      const changes = Object.values(card.lists)
        .flat()
        .reduce((count, { from, until }) => count + Number(from > since) + Number(until !== undefined && until > since), 0);
      const newDeeds = told.filter(({ unit, origin }) => !origin && unit > since).length;
      // A first opening rests on a first meeting, and one that yielded nothing is not asked for again, so the second comes early.
      if (changes + newDeeds < (card.opened?.count === 1 ? 1 : REFRESH_FACT_COUNT)) return undefined;
    }
  }
  const time = card.death && (!card.death.strand || !card.seenPresent) ? 'deceased' : card.seenPresent ? 'main story' : 'earlier';
  if (!persona) {
    if (!input) return undefined;
    const citedFacts = (kind: PortraitFact['kind'], prefix: string): PortraitFact[] =>
      facts.filter(({ field }) => field === kind).map((fact, index) => ({ ...portraitFactEvidence(fact), id: `${prefix}${index + 1}`, kind }));
    const nature = citedFacts('nature', 'n');
    const bonds = citedFacts('bonds', 'b');
    const evidence = [...input.deeds, ...nature, ...bonds];
    if (!evidence.length) return undefined;
    const promptEvidence = ({ id, unit, text, origin }: PortraitEvidence) => ({
      id,
      ...(origin ? { earlierBook: true } : { chapter: unit + 1 }),
      text,
    });
    const scenes = input.scenes();
    return {
      evidence,
      system: evidence.some(({ origin }) => origin) ? `${PORTRAIT_SYSTEM}\n\n${EARLIER_BOOK_PORTRAIT_RULE}` : PORTRAIT_SYSTEM,
      user: JSON.stringify({
        name: row.name,
        line: line.text,
        time,
        nature: nature.map(promptEvidence),
        bonds: bonds.map(promptEvidence),
        deeds: input.deeds.map((deed) => ({ ...promptEvidence(deed), past: deed.past, kind: deed.kind })),
        others: input.others,
        ...(scenes.length && { scenes }),
      }),
      schema: {
        type: 'object',
        properties: { defining: { anyOf: [evidenceSchema, { type: 'null' }] }, points: { type: 'array', items: evidenceSchema } },
        required: ['defining', 'points'],
        additionalProperties: false,
      },
      maxOutputTokens: 600,
      effort: 'minimal',
    };
  }
  const identity = texts('identity');
  const previousIntro = series && !card.opened && summary?.origin ? summary.text : undefined;
  return {
    system: previousIntro ? `${PERSONA_PORTRAIT_SYSTEM}\n\n${CARRIED_PORTRAIT_RULE}` : PERSONA_PORTRAIT_SYSTEM,
    user: JSON.stringify({
      name: row.name,
      line: line.text,
      ...(previousIntro && { previousIntro }),
      time,
      ...(identity.length && { identity }),
      looks: texts('looks'),
      nature: texts('nature'),
      bonds: texts('bonds'),
      of: row.guise?.of.map(({ name }) => name),
      part: card.texts.part?.text,
      story: texts('story'),
    }),
    schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false },
    maxOutputTokens: 600,
    effort: 'minimal',
  };
}

export function sentencesOf(text: string): string[] {
  return [...sentences.segment(text)].map(({ segment }) => segment);
}

export function narratedSentences(parts: readonly string[], eventWords: readonly ReadonlySet<string>[], ignore?: ReadonlySet<string>): boolean[] {
  const kept = (words: ReadonlySet<string>) => (ignore ? new Set([...words].filter((word) => !ignore.has(word))) : words);
  const events = eventWords.map(kept);
  return parts.map((part) => {
    const words = kept(contentWords(part));
    return events.some((event) => wordShare(words, event) >= NARRATION_SHARE);
  });
}

/** With `cut`, a narrated sentence after the opening one is dropped instead of failing the whole answer. */
export function guardPortrait(
  summary: string,
  previous: string | undefined,
  eventWords: readonly ReadonlySet<string>[],
  names: CardNames,
  dropped: DropCounts,
  { words = PORTRAIT_WORDS, fewest = 2, ignore, cut = false }: { words?: number; fewest?: number; ignore?: ReadonlySet<string>; cut?: boolean } = {},
): string | undefined {
  const guarded = guardedText(summary.replace(/\s+/gu, ' '), words, names, dropped);
  if (!guarded) return undefined;
  const parts = sentencesOf(guarded);
  const narrated = narratedSentences(parts, eventWords, ignore);
  if (narrated.some(Boolean)) {
    if (!cut || narrated[0]) {
      countDrop(dropped, 'portrait-narration');
      return undefined;
    }
    countDrop(dropped, 'narration-cut');
  }
  const segments = parts.filter((_, index) => !narrated[index]);
  if (segments.length < fewest || segments.length > 4) {
    countDrop(dropped, 'portrait-sentences');
    return undefined;
  }
  const text = segments.join('').trim();
  return similarPortrait(text, previous, dropped) ? undefined : text;
}

function similarPortrait(text: string, previous: string | undefined, dropped: DropCounts): boolean {
  const before = contentWords(previous ?? '');
  const after = contentWords(text);
  const similar = text === previous || (wordShare(before, after) >= SIMILAR_TEXT_SHARE && wordShare(after, before) >= SIMILAR_TEXT_SHARE);
  if (similar) countDrop(dropped, 'similar');
  return similar;
}

export interface PortraitDraft {
  defining?: CardPoint;
  points: CardPoint[];
}

/** What of a draft is shown once the evidence check has rejected some of it. */
export function shownPoints({ defining, points }: PortraitDraft, rejected: ReadonlySet<CardPoint>): CardPoint[] {
  const kept = points.filter((point) => !rejected.has(point)).slice(0, MAX_POINTS);
  return defining && !rejected.has(defining) ? [defining, ...kept] : kept;
}

export function guardPortraitPoints(
  answer: PortraitAnswer,
  items: readonly PortraitEvidence[],
  names: CardNames,
  dropped: DropCounts,
  ignore: ReadonlySet<string>,
  line: string,
): PortraitDraft {
  const byId = new Map(items.map((item) => [item.id, item]));
  const used = new Set<string>();
  const honorifics = (names.lexicon ?? ENGLISH_STORY_LEXICON).honorifics;
  const lineWords = contentWords(line);
  const guard = (sentence: PortraitSentence, defining: boolean): CardPoint[] => {
    const text = guardedText(sentence.text.replace(/\s+/gu, ' '), defining ? DEFINING_WORDS : POINT_WORDS, names, dropped);
    if (!text) return [];
    if (firstSentence(text, honorifics).trimEnd() !== text) {
      countDrop(dropped, 'portrait-sentences');
      return [];
    }
    // The capital of an opening pronoun would count it as a content word.
    const words = new Set([...contentWords(text.charAt(0).toLowerCase() + text.slice(1))].filter((word) => !ignore.has(word)));
    if (wordShare(words, lineWords) >= PROFILE_FACT_OVERLAP) {
      countDrop(dropped, 'point-repeats-line');
      return [];
    }
    const citations: PortraitEvidence[] = [];
    const deedWords: ReadonlySet<string>[] = [];
    const listedWords = new Set<string>();
    for (const id of new Set(sentence.evidence)) {
      const item = byId.get(id);
      if (!item) continue;
      const past = 'past' in item && item.past;
      if (defining ? item.kind !== 'identity' && !past : past) continue;
      if (citations.some((prior) => similarEvidence(prior, item))) continue;
      citations.push(item);
      if (item.kind === 'nature' || item.kind === 'bonds') for (const word of contentWords(item.text)) listedWords.add(word);
      else if (!defining) deedWords.push(contentWords(item.text));
      if (citations.length === 2) break;
    }
    if (!citations.length) {
      countDrop(dropped, defining ? 'defining-not-background' : 'point-no-evidence');
      return [];
    }
    if (deedWords.length && narratedSentences([text], deedWords, ignore)[0]) {
      countDrop(dropped, 'portrait-narration');
      return [];
    }
    if (!defining && !deedWords.length && [...words].every((word) => listedWords.has(word))) {
      countDrop(dropped, 'point-restates-list');
      return [];
    }
    if (!defining && citations.every(({ id }) => used.has(id))) {
      countDrop(dropped, 'point-same-evidence');
      return [];
    }
    for (const { id } of citations) used.add(id);
    const evidence = citations.map(({ unit, text, origin }) => ({ unit, text, ...(origin && { origin }) }));
    return [{ text, evidence }];
  };
  const [defining] = answer.defining ? guard(answer.defining, true) : [];
  return { defining, points: answer.points.slice(0, OFFERED_POINTS).flatMap((point) => guard(point, false)) };
}

function similarEvidence(a: CardPoint['evidence'][number], b: PortraitEvidence): boolean {
  if (a.unit !== b.unit || a.origin?.book !== b.origin?.book || a.origin?.at.s !== b.origin?.at.s) return false;
  const left = contentWords(a.text);
  const right = contentWords(b.text);
  return a.text === b.text || Math.max(wordShare(left, right), wordShare(right, left)) >= DUPLICATE_EVENT_SHARE;
}
