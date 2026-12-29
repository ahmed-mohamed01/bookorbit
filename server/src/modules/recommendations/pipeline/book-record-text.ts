import { normalizeTitleText } from '../../../common/text-match/title-match';
import { hasLink } from './reply-checks';

export const MAX_ABOUT_CHARACTERS = 400;
export const MAX_SUBGENRES = 3;
const MAX_SENTENCE_CHARACTERS = 800;
const MAX_SUBGENRE_CHARACTERS = 40;

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
/** An initial or a short form whose full stop does not end the sentence. */
const ABBREVIATION = /(?:^|[^\p{L}])(?:\p{Lu}|Dr|Mrs?|Ms|Mt|St|Prof|Jr|Sr|Lt|Col|Gen|Capt|Sgt|Rev|No|Vol|vs|etc|e\.g|i\.e)\.$/u;
const END_MARK = /[.!?…。！？]["'”’»)\]]*$/u;

const PLAIN_GENRES = new Set([
  'fiction',
  'nonfiction',
  'non fiction',
  'fantasy',
  'science fiction',
  'sci fi',
  'scifi',
  'science fiction fantasy',
  'romance',
  'thriller',
  'suspense',
  'mystery',
  'crime',
  'horror',
  'action',
  'adventure',
  'action adventure',
  'history',
  'biography',
  'memoir',
  'science',
  'business',
  'philosophy',
  'psychology',
  'politics',
  'self help',
  'humor',
  'humour',
  'poetry',
  'drama',
  'classics',
  'literature',
  'young adult',
]);

const EMPTY_SAYINGS = /\b(?:hard to put down|(?:couldn ?t|could not|can ?t|cannot) put (?:it|this) down|page turner)\b/g;
export const EMPTY_WORDS = new Set(
  [
    'a an and the of in to it is this but very really real so too overall',
    'great good nice fine fun amazing awesome excellent fantastic wonderful brilliant enjoyable entertaining',
    'engaging interesting compelling captivating gripping addictive exciting well',
    'bad poor terrible awful boring dull disappointing mediocre average repetitive predictable',
    'story stories book books novel read reads reading plot plots writing written character characters part parts section sections',
  ].flatMap((words) => words.split(' ')),
);

const NARRATOR = /\b(?:narrators?|narrations?|narrated)\b/;
const STORYTELLER = /\b(?:unreliable|omniscient|(?:first|second|third) person|(?:multiple|dual|child) narrat(?:ors?|ions?))\b/;
/** Beside a narrator, these say that the phrase is about the reading after all. */
const READING = /\b(?:perform\w*|voic\w*|production)\b/;
const READ_ALOUD =
  /\b(?:audio(?: ?books?)?|voice act(?:ing|ors?)|performances?|voices for (?:\w+ ){0,3}characters?|sound effects?|full cast(?! of)|(?<!\bbe )read by|reader ?s voice)\b/;

/** The text up to its last whole sentence within the limit, or its first one when that alone is longer; null when neither fits. */
export function readAbout(value: unknown): string | null {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return null;
  if (text.length <= MAX_ABOUT_CHARACTERS) return ended(text);
  const ends = sentenceEnds(text);
  const end = ends.findLast((at) => at <= MAX_ABOUT_CHARACTERS) ?? ends[0];
  return end <= MAX_SENTENCE_CHARACTERS ? ended(text.slice(0, end)) : null;
}

function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  for (const { segment, index } of sentences.segment(text)) {
    const goesOn = /^\p{Ll}/u.test(segment) || ABBREVIATION.test(text.slice(0, ends.at(-1) ?? 0));
    if (goesOn) ends.pop();
    ends.push(index + segment.trimEnd().length);
  }
  return ends;
}

function ended(text: string): string {
  return END_MARK.test(text) ? text : `${text.replace(/[\s,;:–—-]+$/, '')}.`;
}

/** True for praise or blame that would fit almost any book: one word of its own keeps a phrase. */
export function isEmptyPhrase(text: string): boolean {
  const rest = normalizeTitleText(text).replace(EMPTY_SAYINGS, ' ');
  return rest.split(' ').every((word) => !word || EMPTY_WORDS.has(word));
}

function hasMeaning(support: string): boolean {
  const words = support.split(' ');
  return words.length > 1 && words.some((word) => !EMPTY_WORDS.has(word));
}

/** True for talk of how the book is read aloud. "Narrative" and "unreliable narrator" are about the story. */
export function isAboutNarration(text: string): boolean {
  const words = normalizeTitleText(text);
  return READ_ALOUD.test(words) || (NARRATOR.test(words) && (READING.test(words) || !STORYTELLER.test(words)));
}

/** The subgenres whose support is a whole tag the AI was sent, or words with a meaning from one of its texts or tags. */
export function readSubgenres(value: unknown, texts: string[], tags: string[]): string[] {
  if (!Array.isArray(value)) return [];
  const wholeTags = new Set(tags.map(normalizeTitleText));
  const sent = [...texts, ...tags].map((text) => ` ${normalizeTitleText(text)} `);
  const kept = new Set<string>();
  for (const entry of value as unknown[]) {
    const { name, support } = (entry ?? {}) as { name?: unknown; support?: unknown };
    if (typeof name !== 'string' || typeof support !== 'string') continue;
    const subgenre = name.trim().toLowerCase().replace(/\s+/g, ' ');
    const plain = normalizeTitleText(subgenre);
    const words = normalizeTitleText(support);
    if (!plain || !words || hasLink(subgenre) || subgenre.length > MAX_SUBGENRE_CHARACTERS || PLAIN_GENRES.has(plain)) continue;
    if (PLAIN_GENRES.has(words)) continue;
    if (wholeTags.has(words) || (hasMeaning(words) && sent.some((text) => text.includes(` ${words} `)))) kept.add(subgenre);
    if (kept.size === MAX_SUBGENRES) break;
  }
  return [...kept];
}
