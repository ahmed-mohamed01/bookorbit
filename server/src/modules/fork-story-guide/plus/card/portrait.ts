import type { ChapterStrand } from '../strands';
import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import { escapeRegExp, WORD_CHAR } from '../../../story-guides/pipeline/name-text';
import { hasPortrait, PORTRAIT_WORDS, SIMILAR_TEXT_SHARE } from './card-fields';
import {
  cardFactWindow,
  earlierFactGroups,
  distinctBonds,
  contentWords,
  countDrop,
  guardedText,
  wordShare,
  type CardNames,
  type CardRow,
  type CardState,
  type DropCounts,
} from './card-state';

const REFRESH_FACT_COUNT = 3;
const NARRATION_SHARE = 0.5;
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

export const PORTRAIT_SYSTEM = `Write a portrait that continues the given identity sentence, as a skilled editor of a reader's companion would. Return only the continuation, in two to four sentences totalling at most ${PORTRAIT_WORDS} words. Start with a pronoun for the person, never with the name. Never repeat the person's name, role, rank or any other information in the identity sentence.
Use the facts and bonds to give an overall impression of how the person comes across, what drives them and who matters to them. Choose the few details that say the most and belong together; leave the rest out. The reader sees the lists below the portrait, so do not walk through them item by item.
Write plain, flowing sentences that read well aloud. Give each sentence one main idea. Never stack adjectives or traits into a list, and never open a sentence with a descriptive phrase followed by a comma. The scenes field holds lines from the current chapter that show the person; use them to judge how the person speaks and acts, never to retell what happens.
Use present tense for the person unless time is set to earlier or deceased, in which case use past tense. Build a main-story portrait from the main-story facts. The past field holds facts from earlier times, each with its heading. Use at most one clause from it, in the past tense, placed in its time, or leave it out.
Never narrate actions, say what happened, or mention chapters or events. Use only the given facts and scenes, in their language. If there is too little to describe the person, send an empty summary.
Return only JSON as {"summary":"..."}.

Invented identity: Maren Voss is a Saltmere harbour pilot. Facts: patient with apprentices, values self-reliance. Bond: Tobin Voss: younger brother she raised.
{"summary":"She gives people room to find their own footing, the same patience she showed raising her younger brother Tobin. Self-reliance matters to her above almost anything. She expects it even from the people she is closest to."}`;

const SCENE_LIMIT = 6;
const SCENE_WORDS = 240;

export function portraitScenes(passages: readonly { text: string }[], names: readonly string[]): string[] {
  const forms = [...new Set(names.map((name) => name.trim()).filter((name) => name.length > 1))];
  if (!forms.length) return [];
  const pattern = new RegExp(`(?<!${WORD_CHAR})(?:${forms.map(escapeRegExp).join('|')})(?!${WORD_CHAR})`, 'u');
  const scenes: string[] = [];
  let words = 0;
  for (const { text } of passages) {
    const parts = [...sentences.segment(text)].map(({ segment }) => segment.replace(/\s+/gu, ' ').trim()).filter(Boolean);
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

export const CARRIED_PORTRAIT_RULE = `Rewrite within ${PORTRAIT_WORDS} words and two to four sentences. Use previousIntro as context. Choose the most telling details that remain true and incorporate what the given facts have changed. You may shorten or omit details from the old portrait to make room.`;

export function portraitRequest(
  row: CardRow,
  card: CardState,
  force = false,
  chapter?: ChapterStrand,
  bondKey?: (name: string) => string,
  series = false,
  scenes: readonly string[] = [],
): AiStepRequest | undefined {
  const line = card.texts.line;
  if (!hasPortrait(row) || !line) return undefined;
  const all = distinctBonds(cardFactWindow(row, card, true, series, false), bondKey);
  const facts = all.filter(({ era }) => !card.seenPresent || era === 'present');
  const earlier = all.filter(({ era }) => card.seenPresent && era === 'earlier');
  const past = series
    ? earlierFactGroups(
        earlier,
        new Set(earlier.map(({ strand }) => strand)),
        (strand) => (strand && (card.stages?.[strand]?.text ?? chapter?.labels?.[strand])) || 'Earlier',
      ).map(([when, ...lines]) => ({ when, facts: lines.map((line) => line.slice(2)) }))
    : [...(chapter?.earlier ?? []), ''].flatMap((strand) => {
        const items = earlier.filter((fact) => (fact.strand ?? '') === strand).map(({ text }) => text);
        return items.length ? [{ when: card.stages?.[strand]?.text ?? chapter?.labels?.[strand] ?? 'Earlier', facts: items }] : [];
      });
  const summary = card.texts.intro;
  if (!force && !row.joined?.length) {
    if (!summary && all.length < REFRESH_FACT_COUNT) return undefined;
    if (summary && line.from <= summary.from) {
      const changes = Object.values(card.lists)
        .flat()
        .reduce((count, { from, until }) => count + Number(from > summary.from) + Number(until !== undefined && until > summary.from), 0);
      if (changes < REFRESH_FACT_COUNT) return undefined;
    }
  }
  const texts = (field: string) => facts.filter((fact) => fact.field === field).map(({ text }) => text);
  const identity = texts('identity');
  const persona = row.guise?.type === 'persona';
  const previousIntro = series && summary?.origin ? summary.text : undefined;
  const system = persona ? PERSONA_PORTRAIT_SYSTEM : PORTRAIT_SYSTEM;
  return {
    system: previousIntro ? `${system}\n\n${CARRIED_PORTRAIT_RULE}` : system,
    user: JSON.stringify({
      name: row.name,
      line: line.text,
      ...(previousIntro && { previousIntro }),
      time: card.death && (!card.death.strand || !card.seenPresent) ? 'deceased' : card.seenPresent ? 'main story' : 'earlier',
      ...(identity.length && { identity }),
      looks: texts('looks'),
      nature: texts('nature'),
      bonds: texts('bonds'),
      ...(persona
        ? { of: row.guise?.of.map(({ name }) => name), part: card.texts.part?.text, story: texts('story') }
        : { skills: texts('skills'), past, ...(scenes.length && { scenes }) }),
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
  const before = contentWords(previous ?? '');
  const after = contentWords(text);
  if (text === previous || (wordShare(before, after) >= SIMILAR_TEXT_SHARE && wordShare(after, before) >= SIMILAR_TEXT_SHARE)) {
    countDrop(dropped, 'similar');
    return undefined;
  }
  return text;
}
