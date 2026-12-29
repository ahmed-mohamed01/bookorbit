import { isAboutNarration } from '../pipeline/book-record-text';

const MAX_REDDIT_SENTENCES = 3;
const MAX_REDDIT_CHARACTERS = 600;
/** The one topic name the apps look for, to show it apart from the rest. */
const NARRATION = 'Narration';
/** The start of a point about the narration that was given no topic. */
const NARRATION_START = /^[^\p{L}\p{N}]*(?:narrations?|narrators?|narrated)\b/iu;

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
/** An initial or a short form whose full stop does not end the sentence. */
const ABBREVIATION = /(?:^|[^\p{L}])(?:\p{Lu}|Dr|Mrs?|Ms|Mt|St|Prof|Jr|Sr|No|Vol|vs|etc|e\.g|i\.e)\.\s*$/u;
const END_MARK = /[.!?…]["'”’)\]]*$/u;

/**
 * The points with narration last. Only Audible's reviews are about a recording, so without them the model had nothing to base a
 * narration point on and it is dropped.
 */
export function orderedPoints(points: string[], hasListeners: boolean): string[] {
  const others: string[] = [];
  const narration: string[] = [];
  for (const point of points) {
    const colon = point.indexOf(':');
    if (colon > 0 && isAboutNarration(point.slice(0, colon))) narration.push(`${NARRATION}${point.slice(colon)}`);
    else if (hasListeners || colon > 0 || !NARRATION_START.test(point)) others.push(point);
  }
  return hasListeners ? [...others, ...narration] : others;
}

/** At most three whole sentences of the model's words on what Reddit says, or null when it gave none. */
export function redditSummary(value: unknown): string | null {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return null;
  const whole = splitSentences(text);
  // A last sentence without an end mark was cut off, unless it is all there is.
  if (whole.length > 1 && !END_MARK.test(whole[whole.length - 1])) whole.pop();
  let kept = '';
  if (whole[0].length > MAX_REDDIT_CHARACTERS) return cutAtWord(whole[0]);
  for (const sentence of whole.slice(0, MAX_REDDIT_SENTENCES)) {
    const longer = kept ? `${kept} ${sentence}` : sentence;
    if (longer.length > MAX_REDDIT_CHARACTERS) break;
    kept = longer;
  }
  return END_MARK.test(kept) ? kept : `${kept}.`;
}

function cutAtWord(sentence: string): string {
  const start = sentence.slice(0, MAX_REDDIT_CHARACTERS);
  const space = start.lastIndexOf(' ');
  const words = space > 0 ? start.slice(0, space) : start.slice(0, -1).replace(/[\uD800-\uDBFF]$/, '');
  return `${words.replace(/[\s,;:-]+$/, '')}…`;
}

function splitSentences(text: string): string[] {
  const found: string[] = [];
  for (const { segment } of sentences.segment(text)) {
    const previous = found.at(-1);
    if (previous !== undefined && (ABBREVIATION.test(previous) || /^\p{Ll}/u.test(segment))) found[found.length - 1] = previous + segment;
    else found.push(segment);
  }
  return found.map((sentence) => sentence.trim()).filter(Boolean);
}
