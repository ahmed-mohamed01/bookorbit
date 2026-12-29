import { FEEL_VERSION, type FeelAxis, type FeelAxes, type FeelProfile } from '../pipeline/feel';
import { withoutOpposites } from '../pipeline/book-record-tags';

/** A tag counts only when at least this many readers gave it... */
const MIN_TAG_COUNT = 3;
/**
 * ...and at least this share of the category's most-given tag. Readers pick several moods each, so a share of all votes
 * would drop the second and third moods most readers agreed on.
 */
const MIN_TAG_SHARE = 0.2;
/** Readers on an axis at which its confidence reaches about 63%. */
const CONFIDENCE_READERS = 15;
const MAX_CONFIDENCE = 0.95;

type Pull = [axis: FeelAxis, value: number];

/** Hardcover's reader moods, the StoryGraph set, mapped onto the axes they speak to. */
const MOODS: Record<string, Pull[]> = {
  lighthearted: [
    ['tone', 1],
    ['stakes', 0.25],
  ],
  funny: [
    ['humour', 1],
    ['tone', 0.8],
  ],
  hopeful: [['tone', 0.75]],
  inspiring: [['tone', 0.7]],
  relaxing: [
    ['stakes', 0],
    ['pace', 0.2],
  ],
  dark: [['tone', 0]],
  sad: [
    ['emotion', 1],
    ['tone', 0.2],
  ],
  emotional: [['emotion', 1]],
  tense: [
    ['stakes', 1],
    ['pace', 0.7],
  ],
  adventurous: [
    ['wonder', 0.8],
    ['pace', 0.7],
  ],
  mysterious: [['wonder', 0.75]],
  challenging: [['density', 1]],
  reflective: [
    ['density', 0.75],
    ['pace', 0.2],
  ],
  informative: [['density', 0.7]],
  'fast-paced': [['pace', 1]],
  'medium-paced': [['pace', 0.5]],
  'slow-paced': [['pace', 0]],
};

/** Imported StoryGraph answers arrive as plain tags. */
const TAGS: Record<string, Pull[]> = {
  'plot driven': [['drive', 0]],
  'character driven': [['drive', 1]],
  'a mix driven': [['drive', 0.5]],
  'fast-paced': [['pace', 1]],
  'medium-paced': [['pace', 0.5]],
  'slow-paced': [['pace', 0]],
  humorous: [['humour', 0.9]],
  romance: [['romance', 0.8]],
  litrpg: [['progression', 1]],
  progression: [['progression', 1]],
  'progression fantasy': [['progression', 1]],
  gamelit: [['progression', 0.9]],
  cozy: [['stakes', 0]],
  'cozy fantasy': [['stakes', 0]],
};

/** Warnings say a book is violent; their absence says nothing, so they only ever pull toward violent. */
const VIOLENT_WARNINGS = new Set([
  'gore',
  'torture',
  'body horror',
  'violence',
  'genocide',
  'murder',
  'blood',
  'war',
  'graphic violence',
  'mass murder',
]);

interface Tally {
  sum: number;
  count: number;
}

interface CachedTag {
  tag: string;
  count: number;
}

function readTags(value: unknown): CachedTag[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const { tag, count } = (entry ?? {}) as { tag?: unknown; count?: unknown };
    return typeof tag === 'string' && typeof count === 'number' && count > 0 ? [{ tag: tag.trim().toLowerCase(), count }] : [];
  });
}

/** Reader tags from the Genre, Mood and Tag groups with at least 3 readers and no contradictions, most used first, then by name. */
export function hardcoverTags(cachedTags: unknown): string[] {
  const groups = (cachedTags ?? {}) as Record<string, unknown>;
  const counts = new Map<string, number>();

  for (const group of ['Genre', 'Mood', 'Tag']) {
    for (const { tag, count } of readTags(groups[group])) {
      if (tag && count > (counts.get(tag) ?? 0)) counts.set(tag, count);
    }
  }

  const kept = new Set(withoutOpposites([...counts.keys()], counts));
  return [...counts]
    .filter(([tag, count]) => count >= MIN_TAG_COUNT && kept.has(tag))
    .sort(([leftTag, leftCount], [rightTag, rightCount]) => rightCount - leftCount || leftTag.localeCompare(rightTag))
    .map(([tag]) => tag);
}

/** Tags readers broadly agree on, among those that answer the same question. */
function agreed(tags: CachedTag[], known: (tag: string) => boolean): CachedTag[] {
  const asked = tags.filter(({ tag }) => known(tag));
  const top = Math.max(0, ...asked.map(({ count }) => count));
  return asked.filter(({ count }) => count >= MIN_TAG_COUNT && count >= MIN_TAG_SHARE * top);
}

function add(tallies: Map<FeelAxis, Tally>, pulls: Pull[], count: number): void {
  for (const [axis, value] of pulls) {
    const tally = tallies.get(axis) ?? { sum: 0, count: 0 };
    tally.sum += value * count;
    tally.count += count;
    tallies.set(axis, tally);
  }
}

const DRIVE_TAGS = new Set(['plot driven', 'character driven', 'a mix driven']);

/** The feel Hardcover's readers tagged, or undefined when they agreed on nothing. Needs no AI. */
export function hardcoverFeel(cachedTags: unknown): FeelProfile | undefined {
  const groups = (cachedTags ?? {}) as Record<string, unknown>;
  const tallies = new Map<FeelAxis, Tally>();

  for (const { tag, count } of agreed(readTags(groups.Mood), (tag) => tag in MOODS)) add(tallies, MOODS[tag], count);

  const tags = readTags(groups.Tag);
  for (const { tag, count } of agreed(tags, (tag) => DRIVE_TAGS.has(tag))) add(tallies, TAGS[tag], count);
  for (const { tag, count } of tags) {
    if (DRIVE_TAGS.has(tag) || !(tag in TAGS) || count < MIN_TAG_COUNT) continue;
    add(tallies, TAGS[tag], count);
  }

  const warnings = readTags(groups['Content Warning']);
  const violent = warnings.filter(({ tag }) => VIOLENT_WARNINGS.has(tag)).reduce((sum, { count }) => sum + count, 0);
  if (violent >= MIN_TAG_COUNT) add(tallies, [['violence', 1]], violent);

  if (!tallies.size) return undefined;
  const axes: FeelAxes = {};
  const sources: FeelProfile['sources'] = {};
  for (const [axis, { sum, count }] of tallies) {
    axes[axis] = { value: sum / count, confidence: Math.min(MAX_CONFIDENCE, 1 - Math.exp(-count / CONFIDENCE_READERS)) };
    sources[axis] = 'hardcover';
  }
  return { version: FEEL_VERSION, axes, themes: [], sources };
}
