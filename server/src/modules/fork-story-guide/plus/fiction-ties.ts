import { storyGuideTieType } from '@bookorbit/types';
import { WORD_EDGE, escapeRegExp, nameKey, straight } from '../../story-guides/pipeline/name-text';
import { ENGLISH_STORY_LEXICON } from '../../story-guides/pipeline/story-lexicon';
import type { StoryDroppedTie, StoryTie, StoryTieDropReason, StoryTiesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';
import { checkTies, findQuote, nameTokens, TIE_WINDOW, type TiesCast } from '../../story-guides/pipeline/ties-step';
import { fictionPlusTieType, readTieType } from './fork-tie-types';
import { firstPersonMentions, insideRanges, mentionIsNarrator, nameMentions, speechRanges } from './narrator-mentions';

/** A kept tie of any type; "passage" evidence is Plus's: one side by the quote, the other elsewhere in the passage. */
export type PlusTie = Omit<StoryTie, 'type' | 'evidence'> & { type: string; evidence: StoryTie['evidence'] | 'passage' };

export type PlusTieDropReason = StoryDroppedTie['reason'] | 'first person only in quoted speech' | 'the narrator is named only as a class noun';

export type PlusDroppedTie = Omit<StoryDroppedTie, 'reason'> & { reason: PlusTieDropReason };

export type PlusTiesResult = Omit<StoryTiesResult, 'kept' | 'dropped'> & { kept: PlusTie[]; dropped: PlusDroppedTie[] };

function textWords(text: string): Set<string> {
  return new Set(
    (
      straight(text)
        .toLowerCase()
        .match(/[\p{L}\p{N}_']+/gu) ?? []
    ).map((word) => word.replace(/'s$/u, '')),
  );
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\s*\([^)]*\)/gu, '')
    .replace(new RegExp(`,\\s*also${WORD_EDGE}.*$`, 'u'), '')
    .trim();
}

const overlaps = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some((item) => b.has(item));

/**
 * Where a relation's sides are named, for the Plus checks: both in the quote, both in its paragraph,
 * or one in the quote's paragraph (the narrator also by a first-person word in the quote) and the other
 * anywhere in the passage. Null when neither side is in the quote's paragraph. The caller masks first-person
 * words inside quoted speech, so only the narrating voice counts.
 */
function plusEvidence(
  text: string,
  span: [number, number],
  a: string,
  b: string,
  cast: TiesCast,
  narratorSides?: ReadonlySet<string>,
): PlusTie['evidence'] | null {
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const start = text.lastIndexOf('\n', span[0] - 1) + 1;
  const next = text.indexOf('\n', span[1]);
  const quoteWords = textWords(text.slice(span[0], span[1]));
  const paragraphWords = textWords(text.slice(start, next < 0 ? text.length : next));
  const passageWords = textWords(text);
  const firstPerson = new Set(lexicon.firstPersonWords);
  const tokens = (side: string) => nameTokens(cast.namesOf.get(side) ?? [side], lexicon);
  const isNarrator = (side: string) => side === cast.narrator || narratorSides?.has(side);
  const inQuote = (side: string) => overlaps(tokens(side), quoteWords) || (isNarrator(side) && overlaps(firstPerson, quoteWords));
  const inParagraph = (side: string) => overlaps(tokens(side), paragraphWords) || (isNarrator(side) && overlaps(firstPerson, quoteWords));
  const inPassage = (side: string) => overlaps(tokens(side), passageWords) || (isNarrator(side) && overlaps(firstPerson, passageWords));
  if (inQuote(a) && inQuote(b)) return 'quote';
  if (inParagraph(a) && inParagraph(b)) return 'paragraph';
  if ((inParagraph(a) && inPassage(b)) || (inParagraph(b) && inPassage(a))) return 'passage';
  return null;
}

function sideOf(value: unknown, cast: TiesCast): string | undefined {
  return cast.lookup.get(nameKey(cleanName(value)));
}

/** Upstream's evidence and family checks on the original span when masking makes quote lookup ambiguous. */
function checkMaskedTie(
  relation: Record<string, unknown>,
  info: NonNullable<ReturnType<typeof storyGuideTieType>>,
  text: string,
  span: [number, number],
  cast: TiesCast,
  narratorSides?: ReadonlySet<string>,
): { a: string; b: string; reason: StoryTieDropReason } | { a: string; b: string; evidence: StoryTie['evidence'] } {
  let a = sideOf(relation.a, cast);
  let b = sideOf(relation.b, cast);
  if (!a || !b) return { a: a ?? cleanName(relation.a), b: b ?? cleanName(relation.b), reason: 'name not in the cast' };
  if (a === b) return { a, b, reason: 'points at itself' };
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const quote = text.slice(...span);
  const quoteWords = textWords(quote);
  const before = (index: number) => (index <= 0 ? -1 : text.lastIndexOf('\n', index - 1));
  const start = before(before(span[0])) + 1;
  const next = text.indexOf('\n', span[1]);
  const end = next < 0 ? text.length : next;
  const paragraphWords = textWords(text.slice(start, end));
  const me = cast.narrator ? nameTokens(cast.namesOf.get(cast.narrator) ?? [], lexicon) : new Set<string>();
  const tokens = (side: string) => {
    const names = nameTokens(cast.namesOf.get(side)!, lexicon);
    return narratorSides?.has(side) || overlaps(me, names) ? new Set([...names, ...lexicon.firstPersonWords]) : names;
  };
  const ta = tokens(a);
  const tb = tokens(b);
  let evidence: StoryTie['evidence'];
  if (overlaps(ta, quoteWords) && overlaps(tb, quoteWords)) evidence = 'quote';
  else if (overlaps(ta, paragraphWords) && overlaps(tb, paragraphWords)) evidence = 'paragraph';
  else {
    const wideWords = textWords(text.slice(Math.max(0, span[0] - TIE_WINDOW), end));
    if (!((overlaps(ta, paragraphWords) && overlaps(tb, wideWords)) || (overlaps(tb, paragraphWords) && overlaps(ta, wideWords))))
      return { a, b, reason: 'a side is not named near the quote' };
    evidence = 'nearby';
  }
  const shown = straight(quote);
  if (info.group === 'family' && lexicon.kinTitle.test(shown) && !lexicon.possessiveKin.test(shown)) {
    const names = [...new Set([...cast.namesOf.get(a)!, ...cast.namesOf.get(b)!].map(straight))].sort((x, y) => y.length - x.length);
    let bare = shown;
    for (const name of names) bare = bare.replace(new RegExp(`${WORD_EDGE}${escapeRegExp(name)}(?:'s)?${WORD_EDGE}`, 'giu'), ' ');
    if (!lexicon.familyWords.test(bare)) return { a, b, reason: 'family only by a title' };
  }
  const elder = lexicon.elderTitle[info.type as StoryTie['type']];
  if (elder && cast.namesOf.get(b)!.some((name) => elder.test(name)) && !cast.namesOf.get(a)!.some((name) => elder.test(name))) [a, b] = [b, a];
  return { a, b, evidence };
}

const isFirstPerson = (value: unknown, cast: TiesCast) =>
  (cast.lexicon ?? ENGLISH_STORY_LEXICON).firstPersonWords.includes(nameKey(cleanName(value)));

/** A side written as a first-person word is the passage's narrator, or no one when the ledger names none. */
function narratorSides(relation: Record<string, unknown>, cast: TiesCast): Record<string, unknown> {
  const side = (value: unknown) => (isFirstPerson(value, cast) ? (cast.narrator ?? '') : value);
  return { ...relation, a: side(relation.a), b: side(relation.b) };
}

const MASK = /\S/g;
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
const TAG_VERB = '(?:said|told|asked|answered|replied|added|called|whispered|shouted|murmured|explained|dije|pregunté|respondí|añadí)';
const TAG_BEFORE_SPEECH = new RegExp(`^[ \t]+(?:\\p{L}+ly[ \t]+){0,2}${TAG_VERB}(?![\\p{L}])[^\\n!?,:;]*[,:][ \t]*$`, 'iu');
const QUOTE_CLOSE = /^["'”’»]/u;
const DOTTED_WORD = /(\p{L}+)?\./gu;

interface NarratorView {
  /** The entries placed on the narrator's cast entity, the narrator's own entry included. */
  sides: ReadonlySet<string>;
  /** The passage with each mention of a narrator name that names the class, not the narrator, masked. */
  named: string;
  /** `named` with first-person words inside quoted speech also masked. */
  spoken: string;
  hasNarratorPronoun(span: [number, number]): boolean;
  classOnlyIn(span: [number, number]): boolean;
}

function narratorView(
  text: string,
  cast: TiesCast,
  placement: Readonly<Record<string, number>>,
  castOf: ReadonlyMap<number, number>,
): NarratorView | null {
  if (!cast.narrator) return null;
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const root = (entity: number | undefined) => (entity === undefined ? undefined : (castOf.get(entity) ?? entity));
  const entity = root(placement[nameKey(cast.narrator)] ?? cast.filled?.entity);
  const sides = new Set([cast.narrator]);
  if (entity !== undefined) for (const side of cast.namesOf.keys()) if (root(placement[nameKey(side)]) === entity) sides.add(side);
  const names = [...sides].flatMap((side) => cast.namesOf.get(side) ?? [side]);
  const keys = new Set(names.map(nameKey));
  const mentions = nameMentions(text, names).map((mention) => ({
    ...mention,
    narrator: mentionIsNarrator(text, mention.index, mention.text, keys, lexicon),
  }));
  const speech = speechRanges(text, lexicon);
  const firstPerson = firstPersonMentions(text, lexicon);
  const narration = firstPerson.filter(({ index }) => !insideRanges(speech, index));
  const spoken = firstPerson.filter(({ index }) => insideRanges(speech, index));
  let castMentions: ReturnType<typeof nameMentions> | undefined;
  const mask = (source: string, spans: readonly { index: number; text: string }[]) => {
    const parts: string[] = [];
    let end = 0;
    for (const { index, text: word } of spans) {
      parts.push(source.slice(end, index), word.replace(MASK, '_'));
      end = index + word.length;
    }
    return parts.join('') + source.slice(end);
  };
  const named = mask(
    text,
    mentions.filter(({ narrator }) => !narrator),
  );
  const within = (span: [number, number], index: number) => index >= span[0] && index < span[1];
  return {
    sides,
    named,
    spoken: mask(named, spoken),
    hasNarratorPronoun: (span) => {
      const outside = narration.filter(({ index }) => within(span, index));
      if (!outside.length) return false;
      const mixed = speech.filter((range) => spoken.some(({ index }) => within(span, index) && within(range, index)));
      if (!mixed.length) return true;
      castMentions ??= nameMentions(text, [...cast.namesOf.values()].flat());
      return mixed.some(([start, end]) => {
        const after = end + Number(QUOTE_CLOSE.test(text.slice(end, end + 1)));
        return outside.some(({ index, text: word }) => {
          const before = index < start;
          const wordEnd = index + word.length;
          const [from, to] = before ? [wordEnd, start] : [after, index];
          const gap = text.slice(from, to);
          if (gap.includes('\n')) return false;
          const speakerTag = before && /^(?:i|yo)$/iu.test(word) && TAG_BEFORE_SPEECH.test(gap);
          if (speakerTag && [...gap.matchAll(DOTTED_WORD)].every(([, title]) => title && lexicon.titles.has(title.toLowerCase()))) return true;
          return [...gap.matchAll(WORD)].length <= 6 && !castMentions!.some((mention) => mention.index >= from && mention.index < to);
        });
      });
    },
    classOnlyIn: (span) => {
      const found = mentions.filter(({ index }) => within(span, index));
      return found.length > 0 && !found.some(({ narrator }) => narrator);
    },
  };
}

function narratorProblem(
  written: Record<string, unknown>,
  relation: Record<string, unknown>,
  span: [number, number] | null,
  view: NarratorView | null,
  cast: TiesCast,
): PlusTieDropReason | null {
  if (!span || !view) return null;
  const a = sideOf(relation.a, cast);
  const b = sideOf(relation.b, cast);
  if ((isFirstPerson(written.a, cast) || isFirstPerson(written.b, cast)) && !view.hasNarratorPronoun(span))
    return 'first person only in quoted speech';
  const narratorA = a !== undefined && view.sides.has(a);
  const narratorB = b !== undefined && view.sides.has(b);
  if (!(narratorA || narratorB) || !view.classOnlyIn(span)) return null;
  if (view.hasNarratorPronoun(span)) return null;
  return 'the narrator is named only as a class noun';
}

/**
 * Plus's checks on a fiction passage's relations. Upstream types go through upstream's checks; a
 * non-family one dropped only because a side is not named near the quote is kept with "passage"
 * evidence when the quote's paragraph names one side and the passage names the other. Plus types get
 * the same evidence rule here and never reach upstream's registry. In a narrated passage both checks
 * read the text with class-noun mentions of the narrator masked, and Plus's rule also ignores
 * first-person words inside quoted speech.
 */
export function checkPlusTies(
  relations: readonly unknown[],
  passage: Pick<StoryPassage, 'id' | 'text'>,
  cast: TiesCast,
  placement: Readonly<Record<string, number>>,
  castOf: ReadonlyMap<number, number> = new Map(),
): PlusTiesResult {
  const kept: PlusTie[] = [];
  const dropped: PlusDroppedTie[] = [];
  const entityOf = (name: string) => placement[nameKey(name)] ?? cast.filled!.entity;
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const view = narratorView(passage.text, cast, placement, castOf);
  const named = view?.named ?? passage.text;
  const spoken = view?.spoken ?? passage.text;
  for (const item of relations) {
    const written = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const relation = narratorSides(written, cast);
    const type = readTieType(relation.type);
    const quote = typeof relation.quote === 'string' ? relation.quote : '';
    const found = findQuote(quote, passage.text, lexicon);
    const problem = narratorProblem(written, relation, found, view, cast);
    if (problem) {
      const side = (value: unknown) => cast.lookup.get(nameKey(cleanName(value))) ?? cleanName(value);
      dropped.push({ a: side(relation.a), type, b: side(relation.b), quote, reason: problem });
      continue;
    }
    const upstream = storyGuideTieType(type);
    const narratorAliases = found && view?.classOnlyIn(found) ? view.sides : undefined;
    if (upstream || !fictionPlusTieType(type)) {
      if (upstream && found && (named !== passage.text || narratorAliases)) {
        const checked = checkMaskedTie(relation, upstream, named, found, cast, narratorAliases);
        if ('evidence' in checked) {
          kept.push(plusTie(checked.a, type, checked.b, found, checked.evidence));
          continue;
        }
        if (
          checked.reason === 'a side is not named near the quote' &&
          upstream.group !== 'family' &&
          plusEvidence(spoken, found, checked.a, checked.b, cast, narratorAliases)
        ) {
          kept.push(plusTie(checked.a, type, checked.b, found, 'passage'));
        } else dropped.push({ ...checked, type, quote });
        continue;
      }
      const checked = checkTies(
        [{ ...relation, a: typeof relation.a === 'string' ? relation.a : '', b: typeof relation.b === 'string' ? relation.b : '', type }],
        passage,
        cast,
        placement,
      );
      const drop = checked.dropped[0];
      if (!drop) kept.push(...checked.kept);
      else if (drop.reason !== 'a side is not named near the quote' || upstream?.group === 'family') dropped.push(drop);
      else if (!plusEvidence(spoken, found!, drop.a, drop.b, cast)) dropped.push(drop);
      else kept.push(plusTie(drop.a, type, drop.b, found!, 'passage'));
      continue;
    }
    const a = sideOf(relation.a, cast);
    const b = sideOf(relation.b, cast);
    const evidence = a && b && a !== b && found ? plusEvidence(spoken, found, a, b, cast, narratorAliases) : null;
    if (!a || !b || a === b || !found || !evidence) {
      const reason =
        !a || !b ? 'name not in the cast' : a === b ? 'points at itself' : !found ? 'quote not in the passage' : 'a side is not named near the quote';
      dropped.push({ a: a ?? cleanName(relation.a), type, b: b ?? cleanName(relation.b), quote, reason });
      continue;
    }
    kept.push(plusTie(a, type, b, found, evidence));
  }
  return { passage: passage.id, narrator: cast.narrator, kept, dropped };

  function plusTie(a: string, type: string, b: string, span: [number, number], evidence: PlusTie['evidence']): PlusTie {
    return {
      a,
      type,
      b,
      aEntity: entityOf(a),
      bEntity: entityOf(b),
      quote: { passage: passage.id, offset: span[0], text: passage.text.slice(span[0], span[1]) },
      evidence,
    };
  }
}

/** Splits checked ties into those upstream's assembler knows and Plus-typed ones it must never see. */
export function splitPlusTies(results: ReadonlyMap<string, PlusTiesResult>): { upstream: Map<string, StoryTiesResult>; plus: PlusTie[] } {
  const upstream = new Map<string, StoryTiesResult>();
  const plus: PlusTie[] = [];
  for (const [id, result] of results) {
    const known: StoryTie[] = [];
    for (const tie of result.kept) {
      if (storyGuideTieType(tie.type)) known.push(tie as StoryTie);
      else plus.push(tie);
    }
    upstream.set(id, { passage: result.passage, narrator: result.narrator, kept: known, dropped: [] });
  }
  return { upstream, plus };
}
