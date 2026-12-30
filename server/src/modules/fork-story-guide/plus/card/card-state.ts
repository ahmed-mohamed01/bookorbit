import { isDeepStrictEqual } from 'node:util';
import type { AiJobSkipReason, ForkStoryGuideEventReference, ForkStoryGuideOrigin, ForkStoryGuideSeen, StoryGuideEntityKind } from '@bookorbit/types';
import { isPlaceholder, namedLater, type LineNames } from '../../../story-guides/pipeline/lines-step';
import { escapeRegExp, nameKey, splitWords, WORD_CHAR } from '../../../story-guides/pipeline/name-text';
import { ENGLISH_STORY_LEXICON } from '../../../story-guides/pipeline/story-lexicon';
import { firstSentence, trimProfile } from '../profile-length';
import type { GuiseType } from '../guises';
import { TIME_LABEL_WORDS, timeLabel, type ChapterStrand } from '../strands';
import { conflictingCardCount, factOverlap, factWords } from './card-facts';
import {
  cardFields,
  CARD_FIELDS,
  CONTENT_WORD_LENGTH,
  DUPLICATE_FACT_SHARE,
  DUPLICATE_LONGER_FACT_SHARE,
  hasPortrait,
  PROFILE_FACT_OVERLAP,
  PROFILE_WORD_LIMIT,
  RETAINED_WORD_SHARE,
  RETENTION_APPEARANCES,
  SHOWN_FACT_SHARE,
  SIMILAR_TEXT_SHARE,
  TIMELINE_NOTE_MAX_WORDS,
  type CardEra,
  type CardTier,
  type FactField,
} from './card-fields';
import type { CardEvent } from './card-events';

interface CardIdentity {
  id: number;
  name: string;
  names: string[];
}

export interface CardRow {
  id: number;
  name: string;
  kind: StoryGuideEntityKind;
  tier: CardTier;
  aliases?: string[];
  joined?: { id: number; name: string }[];
  notes?: string[];
  identityFromEarlier?: boolean;
  reframeEarlier?: boolean;
  reviseTimelineRole?: boolean;
  timelineRoleRequired?: boolean;
  timelineRoleKey?: string;
  appeared?: false;
  recheck?: true;
  lineRequired?: true;
  narratorStandIn?: true;
  selfName?: true;
  guise?: { type: GuiseType; of: CardIdentity[]; revealed: boolean; starts: boolean };
  identities?: CardIdentity[];
}

export interface CardEvidence {
  unit: number;
  text: string;
  origin?: ForkStoryGuideOrigin;
}

export interface CardPoint {
  text: string;
  evidence: CardEvidence[];
}

type CardNote = CardEvidence & { era: CardEra; strand?: string };

export function portraitNoteWindow<T extends { text: string }>(notes: readonly T[]) {
  const unique = (items: readonly T[], limit: number) => {
    const byText = new Map<string, T>();
    for (const note of items) {
      if (!byText.has(note.text)) byText.set(note.text, note);
      if (byText.size === limit) break;
    }
    return [...byText.values()];
  };
  return { newest: unique(notes.toReversed(), 20), first: unique(notes, 5) };
}

export interface DatedCardText {
  text: string;
  from: number;
  origin?: ForkStoryGuideOrigin;
  points?: CardPoint[];
}

export interface CardFact extends DatedCardText {
  until?: number;
  era: CardEra;
  strand?: string;
  birthEra?: CardEra;
  recordedAt?: number;
  eraLabel?: string;
  cause?: ForkStoryGuideEventReference;
  seen?: { count: number; units: number[]; previous?: ForkStoryGuideSeen };
}

export interface CardState {
  tier: CardTier;
  texts: Record<string, DatedCardText>;
  lists: Record<string, CardFact[]>;
  appearances: number;
  notes?: CardNote[];
  seenPresent: boolean;
  seenStrands?: string[];
  stages?: Record<string, DatedCardText>;
  death?: { unit: number; strand?: string };
  lineStrand?: string;
  timelineRoleKey?: string;
  rechecked?: true;
  carried?: true;
  presentInBook?: true;
  rejectedPortrait?: string;
  /** The last unit that called for a new opening. Its text is written later, so the facts keep the date. */
  opened?: { unit: number; count: number };
}

export function openingCheckDue(card: CardState | undefined, era: CardEra): boolean {
  return (
    era === 'present' &&
    !!card &&
    !card.carried &&
    !card.rechecked &&
    card.seenPresent &&
    card.appearances + 1 >= RETENTION_APPEARANCES &&
    Boolean(card.texts.line || card.texts.intro)
  );
}

export interface CardChange {
  id: number;
  tier: CardTier;
  appeared?: true;
  texts?: Record<string, string>;
  points?: CardPoint[];
  /** The opening is only a background sentence, so it fills an empty place but replaces nothing. */
  thinOpening?: true;
  add?: ({ field: string } & Omit<CardFact, 'from' | 'until'>)[];
  confirmed?: true;
  then?: string;
  died?: true;
  reframeEarlier?: true;
  timelineRoleKey?: string;
  rechecked?: true;
  clear?: string[];
  joinedStrands?: string[];
  retire?: { field: string; index: number }[];
  reinforces?: { field: string; index: number }[];
  note?: string;
  rejectedPortrait?: string;
  /** This unit's facts call for a new opening, which the openings step writes. */
  opening?: true;
}

export type DropCounts = Record<string, number>;
export type CardNames = LineNames & { seenInText?: (name: string) => boolean; narratorStandIn?: true };
export interface CardUnitResult {
  unit: number;
  era: CardEra;
  changes: CardChange[];
  events: CardEvent[];
  raw: string[][];
  rawKeys?: string[];
  rawSkips?: Record<string, AiJobSkipReason>;
  timelineRoles?: true;
  benchFocus?: readonly string[];
  dropped: DropCounts;
}

export function countDrop(dropped: DropCounts, reason: string) {
  dropped[reason] = (dropped[reason] ?? 0) + 1;
}

const CURRENT_SEEN_LIMIT = 20;

export function applyCardChange(state: Map<number, CardState>, change: CardChange, unit: number, era: CardEra, chapter?: ChapterStrand): CardState {
  let card = state.get(change.id);
  if (!card) {
    card = { tier: change.tier, texts: {}, lists: {}, appearances: 0, seenPresent: false };
    state.set(change.id, card);
  }
  if (card.carried) card.tier = change.tier;
  if (change.appeared) {
    card.appearances++;
    card.seenPresent ||= era === 'present';
    if (card.carried && era === 'present' && !change.reframeEarlier) card.presentInBook = true;
    if (chapter && !card.seenStrands?.includes(chapter.strand)) (card.seenStrands ??= []).push(chapter.strand);
  }
  if (chapter && change.joinedStrands?.length) {
    card.seenStrands = [...new Set([...(card.seenStrands ?? []), ...change.joinedStrands])];
    card.seenPresent ||= card.seenStrands.some((strand) => !chapter.earlier.includes(strand));
  }
  if (change.timelineRoleKey) card.timelineRoleKey = change.timelineRoleKey;
  if (change.rechecked) card.rechecked = true;
  if (change.rejectedPortrait) card.rejectedPortrait = change.rejectedPortrait;
  else if (change.texts?.intro || change.clear?.includes('intro')) delete card.rejectedPortrait;
  if (change.died) card.death = { unit, ...(era === 'earlier' && chapter && { strand: chapter.strand }) };
  const stage = timeLabel(change.then);
  if (stage && era === 'earlier' && chapter) (card.stages ??= {})[chapter.strand] = { text: stage, from: unit };
  for (const field of change.clear ?? []) delete card.texts[field];
  if (change.clear?.includes('intro')) delete card.opened;
  if (change.opening) card.opened = { unit, count: (card.opened?.count ?? 0) + 1 };
  for (const [field, text] of Object.entries(change.texts ?? {})) {
    if (field === 'intro' && change.thinOpening && card.texts.intro) continue;
    if (text.trim()) card.texts[field] = { text: text.trim(), from: unit, ...(field === 'intro' && change.points && { points: change.points }) };
  }
  if (change.note) {
    const notes: CardNote[] = [...(card.notes ?? []), { text: change.note, unit, era, strand: chapter?.strand }];
    const { first, newest } = portraitNoteWindow(notes);
    const kept = new Set([...first, ...newest]);
    card.notes = notes.filter((note) => kept.has(note));
  }
  // A main-story chapter is asked for the line once, so one that leaves an earlier line standing settles it.
  if (card.texts.line && !change.reframeEarlier && (change.texts?.line?.trim() || (change.appeared && era === 'present')))
    card.lineStrand = chapter?.strand;
  for (const { field, index } of change.reinforces ?? []) {
    const fact = card.lists[field][index];
    const seen = fact.seen ?? { count: 0, units: [] };
    if (seen.units.at(-1) !== unit) fact.seen = { ...seen, count: seen.count + 1, units: [...seen.units, unit].slice(-CURRENT_SEEN_LIMIT) };
  }
  for (const { field, index } of change.retire ?? []) card.lists[field][index].until = unit;
  for (const { field, strand = chapter?.strand, birthEra, ...fact } of change.add ?? []) {
    (card.lists[field] ??= []).push({ ...fact, text: cleanFact(fact.text), from: unit, ...(strand && { strand, birthEra: birthEra ?? fact.era }) });
  }
  return card;
}

export function rebaseCards(cards: Map<number, CardState>, timeline: readonly ChapterStrand[], unit: number) {
  const changed = new Set<number>();
  const closedLately: number[] = [];
  const chapter = timeline[unit];
  if (!chapter.rebase) return { changed, closedLately };
  for (const [id, card] of cards) {
    const seenPresent = card.seenStrands?.some((strand) => !chapter.earlier.includes(strand)) ?? card.seenPresent;
    if (seenPresent !== card.seenPresent) {
      card.seenPresent = seenPresent;
      changed.add(id);
    }
    for (const facts of Object.values(card.lists)) {
      for (const fact of facts) {
        if (fact.until !== undefined || !fact.strand) continue;
        const era = chapter.earlier.includes(fact.strand) ? 'earlier' : 'present';
        if (era === fact.era) continue;
        fact.era = era;
        changed.add(id);
      }
    }
    const lately = card.texts.lately;
    if (lately && chapter.earlier.includes(timeline[lately.from].strand)) {
      delete card.texts.lately;
      closedLately.push(id);
    }
  }
  return { changed, closedLately };
}

export interface CardReplayBook {
  kinds: readonly StoryGuideEntityKind[];
  marks: ReadonlyMap<number, { type: GuiseType; from: number }>;
  seedOpenings?: ReadonlyMap<number, ReadonlyMap<number, CardState>>;
  seedEvents?: readonly CardEvent[];
}

const NO_BOOK: CardReplayBook = { kinds: [], marks: new Map() };

export interface OpenedCardUnit {
  changed: Set<number>;
  closed: { id: number; field: 'lately' }[];
  marked: number[];
}

/**
 * What happens to the cards when a unit starts, before its own changes: the strand rebase, after
 * which a portrait is due again, and the lately a guise mark closes. The steps and the assembly
 * share it, so a skipped unit cannot leave the steps comparing against a text the payload dropped.
 */
export function openCardUnit(
  cards: Map<number, CardState>,
  timeline: readonly ChapterStrand[] | undefined,
  unit: number,
  book: CardReplayBook,
  own: (id: number) => CardState = (id) => cards.get(id)!,
): OpenedCardUnit {
  const closed: OpenedCardUnit['closed'] = [];
  let changed = new Set<number>();
  if (timeline?.[unit]?.rebase) {
    for (const id of cards.keys()) own(id);
    const rebase = rebaseCards(cards, timeline, unit);
    changed = rebase.changed;
    closed.push(...rebase.closedLately.map((id) => ({ id, field: 'lately' as const })));
    for (const id of changed) {
      const card = cards.get(id)!;
      if (!card.seenPresent || !hasPortrait({ kind: book.kinds[id], tier: card.tier })) continue;
      delete card.opened;
    }
  }
  const marked: number[] = [];
  for (const [id, mark] of book.marks) {
    if (mark.from !== unit || mark.type === 'role' || !cards.has(id)) continue;
    if (cards.get(id)!.texts.lately) {
      delete own(id).texts.lately;
      closed.push({ id, field: 'lately' });
    }
    marked.push(id);
  }
  for (const [id, seed] of book.seedOpenings?.get(unit) ?? []) {
    const carried = structuredClone(seed);
    const existing = cards.has(id) ? own(id) : undefined;
    if (!existing) cards.set(id, carried);
    else {
      existing.carried = true;
      delete existing.rechecked;
      existing.appearances = Math.max(existing.appearances, carried.appearances);
      existing.seenPresent ||= carried.seenPresent;
      for (const [field, text] of Object.entries(carried.texts)) existing.texts[field] ??= text;
      for (const [field, facts] of Object.entries(carried.lists)) {
        const list = (existing.lists[field] ??= []);
        const inBook = list.filter((fact) => !fact.origin && fact.until === undefined);
        const keyed = field === 'bonds' || field === 'skills';
        const keys = keyed ? new Set(inBook.map(({ text }) => factKey(text))) : undefined;
        for (const fact of facts) {
          if (keys) {
            if (keys.has(factKey(fact.text))) continue;
          } else {
            const words = factWords(fact.text);
            for (const current of inBook) {
              if (current.until === undefined && current.era === fact.era && isFactRestatement(words, current.text)) current.until = unit;
            }
          }
          list.push(fact);
        }
      }
    }
    changed.add(id);
  }
  return { changed, closed, marked };
}

export function replayCards(
  results: Iterable<CardUnitResult>,
  timeline?: readonly ChapterStrand[],
  through?: number,
  book: CardReplayBook = NO_BOOK,
) {
  const cards = new Map<number, CardState>();
  const events: CardEvent[] = [...(book.seedEvents ?? [])];
  let next = 0;
  for (const { unit, era, changes, events: added } of [...results].sort((a, b) => a.unit - b.unit)) {
    while (next <= unit) openCardUnit(cards, timeline, next++, book);
    for (const change of changes) applyCardChange(cards, change, unit, era, timeline?.[unit]);
    events.push(...added);
  }
  let rebased = new Set<number>();
  if (through !== undefined) {
    while (next < through) openCardUnit(cards, timeline, next++, book);
    rebased = openCardUnit(cards, timeline, through, book).changed;
  }
  return { cards, events: events.filter((event) => event.n > 0 || event.unit <= (through ?? Infinity)), rebased };
}

export type CardReplayState = ReturnType<typeof replayCards>;

const sameResults = (a: readonly CardUnitResult[], b: readonly CardUnitResult[], length = a.length) =>
  a.length >= length && b.length >= length && a.slice(0, length).every((result, index) => result === b[index]);

function copyOnWrite(cards: Map<number, CardState>, owned: Set<number>) {
  return (id: number) => {
    const card = cards.get(id)!;
    if (owned.has(id)) return card;
    const copy = structuredClone(card);
    cards.set(id, copy);
    owned.add(id);
    return copy;
  };
}

/**
 * `replayCards` kept as a running prefix: each stored result is applied once per run, and a unit's
 * state is a snapshot that shares untouched cards. Snapshots must be treated as read-only.
 */
export class CardReplay {
  private cards = new Map<number, CardState>();
  private owned = new Set<number>();
  private events: CardEvent[] = [];
  private applied: CardUnitResult[] = [];
  private next = 0;
  private last?: { unit: number; from: CardUnitResult[]; state: CardReplayState };

  constructor(
    private timeline: readonly ChapterStrand[] | undefined,
    readonly book: CardReplayBook = NO_BOOK,
  ) {
    this.reset();
  }

  updateTimeline(timeline: readonly ChapterStrand[] | undefined): void {
    if (timeline === this.timeline) return;
    for (let unit = 0; unit < this.next; unit++) {
      if (isDeepStrictEqual(this.timeline?.[unit], timeline?.[unit])) continue;
      this.reset();
      break;
    }
    this.timeline = timeline;
    this.last = undefined;
  }

  before(unit: number, results: Iterable<CardUnitResult>): CardReplayState {
    const needed = [...results].filter((result) => result.unit < unit).sort((a, b) => a.unit - b.unit);
    if (this.last?.unit === unit && this.last.from.length === needed.length && sameResults(this.last.from, needed)) return this.last.state;
    if (!sameResults(needed, this.applied, this.applied.length)) this.reset();
    for (const result of needed.slice(this.applied.length)) this.apply(result);
    const state = this.snapshot(unit);
    this.last = { unit, from: needed, state };
    return state;
  }

  private reset() {
    this.cards = new Map();
    this.owned = new Set();
    this.events = [...(this.book.seedEvents ?? [])];
    this.applied = [];
    this.next = 0;
  }

  private apply(result: CardUnitResult) {
    const own = copyOnWrite(this.cards, this.owned);
    while (this.next <= result.unit) openCardUnit(this.cards, this.timeline, this.next++, this.book, own);
    for (const change of result.changes) {
      if (this.cards.has(change.id)) own(change.id);
      applyCardChange(this.cards, change, result.unit, result.era, this.timeline?.[result.unit]);
      this.owned.add(change.id);
    }
    this.events.push(...result.events);
    this.applied.push(result);
  }

  private snapshot(unit: number): CardReplayState {
    const cards = new Map(this.cards);
    this.owned = new Set();
    const own = copyOnWrite(cards, new Set());
    let rebased = new Set<number>();
    for (let next = this.next; next <= unit; next++) {
      const opened = openCardUnit(cards, this.timeline, next, this.book, own);
      if (next === unit) rebased = opened.changed;
    }
    return { cards, events: this.events.filter((event) => event.n > 0 || event.unit <= unit), rebased };
  }
}

export function contentWords(text: string): Set<string> {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => /^\p{Lu}/u.test(word) || word.length >= CONTENT_WORD_LENGTH).map(nameKey));
}

export function wordShare(source: ReadonlySet<string>, target: ReadonlySet<string>): number {
  if (source.size === 0) return 0;
  return [...source].filter((word) => target.has(word)).length / source.size;
}

export function lineTells(line: string | undefined, fact: string): boolean {
  return wordShare(factWords(fact), factWords(line ?? '')) >= PROFILE_FACT_OVERLAP;
}

export function namesFirstMetLater(text: string, names: CardNames): string[] {
  return namedLater(text, names).filter((name) => !names.seenInText?.(name));
}

// A fact cut mid-phrase reads as garbled, so a long fact keeps only whole clauses or is dropped.
export function trimFactAtClause(text: string, cap: number): string | null {
  const words = splitWords(text);
  if (words.length <= cap) return text;
  const head = words.slice(0, cap + 1).join(' ');
  const cut = Math.max(head.lastIndexOf(','), head.lastIndexOf(';'));
  if (cut < 0) return null;
  const kept = head.slice(0, cut).trim();
  return splitWords(kept).length >= 3 ? kept : null;
}

export function guardedText(value: unknown, cap: number, names: CardNames, dropped: DropCounts, trimFact = false): string | undefined {
  const original = typeof value === 'string' ? value.trim() : '';
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  if (!original || isPlaceholder(original, lexicon)) countDrop(dropped, 'placeholder');
  else {
    const text = trimProfile(original, cap, lexicon.honorifics) ?? (trimFact ? trimFactAtClause(original, cap) : null);
    if (!text) countDrop(dropped, 'too-long');
    else if (isPlaceholder(text, lexicon)) countDrop(dropped, 'placeholder');
    else if (!names.narratorStandIn && lexicon.narrator.test(text)) countDrop(dropped, 'narrator');
    else if (lexicon.hedge.test(text)) countDrop(dropped, 'hedged');
    else if (namesFirstMetLater(text, names).length) countDrop(dropped, 'names-later-entity');
    else return text;
  }
  return undefined;
}

const NAME_PATTERN_CACHE_SIZE = 20000;
const namePatterns = new Map<string, RegExp>();

/** Case-insensitive name patterns, compiled once per spelling instead of once per row and field. */
export function namePattern(source: string): RegExp {
  let pattern = namePatterns.get(source);
  if (!pattern) {
    if (namePatterns.size >= NAME_PATTERN_CACHE_SIZE) namePatterns.clear();
    namePatterns.set(source, (pattern = new RegExp(source, 'iu')));
  }
  return pattern;
}

export const wholeName = (name: string) => namePattern(`(?<!${WORD_CHAR})${escapeRegExp(name.replace(/’/gu, "'"))}(?!${WORD_CHAR})`);

const cleanFact = (text: string) => text.replace(/(?:\s*\(earlier\))+\s*$/iu, '');

const factTagPatterns = Object.fromEntries(
  Object.entries(CARD_FIELDS).flatMap(([kind, { lists }]) =>
    lists.length
      ? [[kind, new RegExp(`^(?:(?:${[...lists.map(({ tag }) => tag), ...(kind === 'character' ? ['C'] : [])].join('|')})\\d+(?:\\s+|$))+`, 'u')]]
      : [],
  ),
) as Partial<Record<StoryGuideEntityKind, RegExp>>;

const PUBLIC_NAME_CLAUSE_WORDS = 5;

export const chapterReference = /\b(?:this|the)\s+chapter\b/iu;

function keptNames(previous: string, next: string, names: LineNames) {
  const old = previous.replace(/’/g, "'");
  const current = next.replace(/’/g, "'");
  return names.visible.every(({ pattern }) => !old.match(pattern) || !!current.match(pattern));
}

function slowText(
  previous: string | undefined,
  next: string,
  members: string[],
  retain: boolean,
  exemption: boolean,
  addPastFact: boolean,
  names: CardNames,
): string | undefined {
  const oldWords = contentWords(previous ?? '');
  const newWords = contentWords(next);
  const retained = wordShare(oldWords, newWords);
  const lostHeadNames = retain && previous && !keptNames(previous, next, names);
  const lostMemberNames = members.some((text) => !keptNames(text, next, names));
  const lostWords = retain && oldWords.size > 0 && retained < RETAINED_WORD_SHARE;
  const noPastAddition = addPastFact && previous && ![...newWords].some((word) => !oldWords.has(word));
  if ((!exemption && (lostHeadNames || lostMemberNames || lostWords)) || noPastAddition) return 'lost-facts';
  if (previous === next || (retained >= SIMILAR_TEXT_SHARE && wordShare(newWords, oldWords) >= SIMILAR_TEXT_SHARE)) return 'similar';
  return undefined;
}

export function readCardRows(answer: Record<string, unknown>, key: 'people' | 'cards'): unknown[] | null {
  return Array.isArray(answer[key]) ? answer[key] : null;
}

export function guardCards(
  rows: readonly CardRow[],
  answer: readonly unknown[],
  prior: ReadonlyMap<number, CardState>,
  era: CardEra,
  names: CardNames,
  turningPoints: ReadonlySet<number>,
  dropped: DropCounts,
  bondKey: (name: string) => string = nameKey,
  series?: { cause?: (event: unknown, id: number, names: readonly string[]) => ForkStoryGuideEventReference | undefined },
): CardChange[] {
  const allowed = new Set(rows.map(({ id }) => id));
  const standInLive = rows.some((row) => row.narratorStandIn) || undefined;
  const entries = new Map<number, Record<string, unknown>>();
  for (const item of answer) {
    const entry = item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined;
    if (typeof entry?.id !== 'number' || !allowed.has(entry.id)) countDrop(dropped, 'unknown-id');
    else if (entries.has(entry.id)) countDrop(dropped, 'duplicate-id');
    else entries.set(entry.id, entry);
  }
  const changes = new Map<number, CardChange>();
  const guard = (row: CardRow) => {
    const personaFacts = (row.identities ?? []).flatMap(({ id }) => [
      ...Object.entries(prior.get(id)?.lists ?? {}).flatMap(([field, facts]) =>
        personaTraitFields.has(field) ? facts.filter(({ until }) => until === undefined).map(({ text }) => text) : [],
      ),
      ...(changes.get(id)?.add ?? []).filter(({ field }) => personaTraitFields.has(field)).map(({ text }) => text),
    ]);
    changes.set(
      row.id,
      guardRow(
        row,
        entries.get(row.id) ?? {},
        prior,
        era,
        { ...names, narratorStandIn: standInLive },
        turningPoints.has(row.id),
        dropped,
        personaFacts,
        bondKey,
        series,
      ),
    );
  };
  for (const row of rows) if (row.guise?.type === 'persona') guard(row);
  for (const row of rows) if (!changes.has(row.id)) guard(row);
  return rows.map(({ id }) => changes.get(id)!);
}

const wearerTraitFields = new Set(['nature', 'looks', 'bonds']);
const personaTraitFields = new Set([...wearerTraitFields, 'story']);

function factKey(text: string, normalize = nameKey): string {
  return normalize(text.split(':', 1)[0]);
}

function isFactRestatement(words: ReadonlySet<string>, other: string): boolean {
  const compared = factWords(other);
  const shared = factOverlap(words, compared);
  return shared === Math.min(words.size, compared.size) && shared > 0 && shared >= Math.max(words.size, compared.size) * SHOWN_FACT_SHARE;
}

function duplicateFact(text: string, other: string, list: boolean): boolean {
  const words = factWords(text);
  const compared = factWords(other);
  const shared = factOverlap(words, compared);
  const shorter = list ? Math.min(words.size, compared.size) : words.size;
  return (
    nameKey(text) === nameKey(other) ||
    (shared > 0 && shared >= words.size * SHOWN_FACT_SHARE) ||
    (shared >= 2 &&
      shared >= shorter * DUPLICATE_FACT_SHARE &&
      (!list || shared >= Math.max(words.size, compared.size) * DUPLICATE_LONGER_FACT_SHARE))
  );
}

function guardRow(
  row: CardRow,
  answer: Record<string, unknown>,
  prior: ReadonlyMap<number, CardState>,
  era: CardEra,
  names: CardNames,
  turningPoint: boolean,
  dropped: DropCounts,
  personaFacts: readonly string[],
  bondKey: (name: string) => string,
  series?: Parameters<typeof guardCards>[8],
): CardChange {
  const card = prior.get(row.id);
  const joined = (row.joined ?? []).flatMap(({ id }) => prior.get(id) ?? []);
  const seenPresent = Boolean(card?.seenPresent);
  const earlier = era === 'earlier' || Boolean(row.reframeEarlier);
  const grace = !earlier && row.appeared !== false && (row.identityFromEarlier || (!seenPresent && Boolean(card?.appearances)));
  const recheck = Boolean(row.recheck) && !earlier && row.appeared !== false;
  const died =
    row.kind === 'character' &&
    row.appeared !== false &&
    !row.guise &&
    answer.died === true &&
    (earlier ? !seenPresent : !card?.death || !!card.death.strand);
  const persona = row.guise?.type === 'persona';
  const invented = row.guise?.type === 'invented';
  const nameStart = row.selfName && namePattern(`^${escapeRegExp(row.name.replace(/’/gu, "'"))}(?!${WORD_CHAR})`);
  const startsWithSelfName = (text: string) => nameStart && nameStart.test(text.replace(/’/gu, "'"));
  const addsSelfName = row.selfName && !startsWithSelfName(card?.texts.line?.text ?? '');
  const lineGrace = grace || addsSelfName || Boolean(persona && row.guise?.starts);
  const fields = cardFields(row.kind, row.tier, row.guise?.type);
  const portrait = hasPortrait(row);
  const textFields = fields.texts.filter(({ id }) => !portrait || id !== 'intro');
  const supported = new Set<string>([...textFields, ...fields.lists].map(({ id }) => id));
  if (fields.lists.length) {
    supported.add('gone');
    if (series || card?.carried || Object.values(card?.lists ?? {}).some((facts) => facts.some(({ origin }) => origin))) supported.add('reinforces');
  }
  const permitted = (field: string) => {
    if (row.reframeEarlier) return field === 'line' || field === 'intro';
    if (field === 'role') return row.timelineRoleRequired === true;
    if (field === 'identity') return !earlier;
    if (row.reviseTimelineRole && (field === 'line' || field === 'intro')) return true;
    if (addsSelfName && field === 'line') return true;
    if (field === 'members' || field === 'reinforces') return true;
    if (field === 'then') return earlier && !invented && row.kind === 'character';
    if (persona && (field === 'lately' || (field === 'intro' && row.tier === 'brief'))) return false;
    if (persona && (field === 'part' || field === 'story' || (field === 'line' && lineGrace))) return true;
    return !earlier || (seenPresent ? ['intro', 'nature', 'bonds', 'skills'].includes(field) : field !== 'lately');
  };
  if (row.kind === 'character' && !invented) supported.add('then');
  const values = new Map<string, unknown>();
  for (const [key, value] of Object.entries(answer)) {
    if (key === 'id' || key === 'died' || key === 'restate' || key === 'note') continue;
    if (!supported.has(key)) countDrop(dropped, 'tier-or-field');
    else if (!permitted(key)) countDrop(dropped, 'era');
    else values.set(key, value);
  }

  const checkText = (value: unknown, words: number, field: string, list = false) => {
    if (typeof value === 'string') {
      let text = value;
      if (portrait && field === 'line') text = firstSentence(text.trim(), (names.lexicon ?? ENGLISH_STORY_LEXICON).honorifics);
      if (row.kind === 'place' && (field === 'intro' || list) && chapterReference.test(text)) {
        countDrop(dropped, 'chapter-reference');
        return undefined;
      }
      const tags = list && factTagPatterns[row.kind];
      if (tags) text = text.trimStart().replace(tags, '');
      if (list) text = cleanFact(text);
      const checked = guardedText(text, words, names, dropped, list);
      return checked && list ? cleanFact(checked) : checked;
    }
    return guardedText(value, words, names, dropped, list);
  };

  const texts: NonNullable<CardChange['texts']> = {};
  const roleField = textFields.find(({ id }) => id === 'role');
  const role = roleField && values.has('role') ? checkText(values.get('role'), roleField.words, 'role') : undefined;
  const needsRole = row.timelineRoleRequired && (row.reviseTimelineRole || !card?.texts.role);
  if (needsRole && !role) countDrop(dropped, 'missing-role');
  for (const { id, words, rule } of textFields) {
    if (!permitted(id)) continue;
    const current = card?.texts[id];
    const memberTexts = joined.flatMap((member) => member.texts[id] ?? []);
    if (id === 'intro' && needsRole && !role) continue;
    const hasName = (text: string | undefined, name: string) => Boolean(text) && wholeName(name).test(text!.replace(/’/gu, "'"));
    const raw = values.get(id);
    const carriedLine = row.kind === 'character' && id === 'line' && card?.carried && current?.origin;
    if (carriedLine && !card.presentInBook && !died && !addsSelfName && !row.joined?.length) continue;
    const aliasWords =
      id === 'line' && row.selfName && typeof raw === 'string'
        ? Math.max(0, ...(row.aliases ?? []).filter((alias) => hasName(raw, alias)).map((alias) => splitWords(alias).length))
        : 0;
    const cap = words + (aliasWords ? aliasWords + PUBLIC_NAME_CLAUSE_WORDS : 0);
    let value = id === 'role' ? role : values.has(id) ? checkText(raw, cap, id) : undefined;
    const namesWearer = (text: string) =>
      row.guise?.of.some(({ names, name }) => [...names, name].some((spelling) => wholeName(spelling).test(text.replace(/’/gu, "'"))));
    if (persona && id === 'line' && value && !namesWearer(value)) {
      countDrop(dropped, 'persona-line');
      value = undefined;
    }
    if (row.selfName && id === 'line' && value && !startsWithSelfName(value)) {
      countDrop(dropped, 'self-name-first');
      value = undefined;
    }
    const comparable = id === 'line' || id === 'intro';
    const keepPrior =
      comparable &&
      !recheck &&
      !(carriedLine && card.presentInBook && !earlier) &&
      !(id === 'line' ? lineGrace : grace) &&
      (Boolean(card && card.appearances + Number(row.appeared !== false) >= RETENTION_APPEARANCES) || (earlier && seenPresent));
    const problem =
      value && rule === 'slow' && !died && !row.reframeEarlier && !row.reviseTimelineRole && !((id === 'line' ? lineGrace : grace) && comparable)
        ? slowText(
            current?.text,
            value,
            memberTexts.map(({ text }) => text),
            keepPrior,
            (turningPoint && era === 'present') || (recheck && comparable),
            earlier && seenPresent,
            names,
          )
        : undefined;
    if (problem) countDrop(dropped, problem);
    const inherited = memberTexts.reduce<DatedCardText | undefined>((best, text) => (!best || text.from > best.from ? text : best), current);
    const fallback = !grace && (rule === 'churn' || !current) && inherited !== current ? checkText(inherited?.text, words, id) : undefined;
    const next = (problem ? undefined : value) ?? fallback;
    if (next && next !== current?.text && (id !== 'line' || ((!persona || namesWearer(next)) && (!row.selfName || startsWithSelfName(next)))))
      texts[id] = next;
  }

  const add: NonNullable<CardChange['add']> = [];
  const retire: NonNullable<CardChange['retire']> = [];
  const allLive = cardFactTags(row, card);
  const windowed = Boolean(series || card?.carried || allLive.some(({ origin }) => origin));
  const promptWindow = cardFactWindow(row, card, earlier, windowed);
  const keyedFields = new Set(fields.lists.filter(({ rule }) => rule === 'keyed').map(({ id }) => id));
  const live = windowed
    ? promptWindow
    : [...allLive.filter(({ field }) => !keyedFields.has(field)), ...promptWindow.filter(({ field }) => keyedFields.has(field))];
  const factId = ({ field, index }: { field: string; index: number }) => `${field}/${index}`;
  const reinforces: NonNullable<CardChange['reinforces']> = [];
  const tags = new Map(live.map((fact) => [fact.tag, fact]));
  const retired = new Set<string>();
  let confirmed = false;
  const close = (fact: (typeof live)[number]) => {
    retired.add(factId(fact));
    retire.push({ field: fact.field, index: fact.index });
  };
  const gone = values.get('gone');
  const explicitlyRetired: typeof live = [];
  if (values.has('gone')) {
    for (const tag of Array.isArray(gone) ? gone : [null]) {
      const fact = typeof tag === 'string' ? tags.get(tag) : undefined;
      if (!fact || retired.has(factId(fact)) || (fact.origin && row.appeared === false)) countDrop(dropped, 'invalid-gone');
      else {
        close(fact);
        explicitlyRetired.push(fact);
      }
    }
  }

  if (Array.isArray(values.get('reinforces'))) {
    for (const tag of new Set(values.get('reinforces') as unknown[])) {
      const fact = typeof tag === 'string' ? tags.get(tag) : undefined;
      if (!fact || retired.has(factId(fact)) || row.appeared === false) countDrop(dropped, 'invalid-reinforces');
      else reinforces.push({ field: fact.field, index: fact.index });
    }
  }

  if (grace && row.kind === 'character') {
    for (const fact of live) if (fact.field === 'looks' && fact.era === 'earlier' && !fact.origin && !retired.has(factId(fact))) close(fact);
  }

  if ((died || row.reframeEarlier) && Array.isArray(answer.restate)) {
    for (const entry of answer.restate as { tag?: unknown; text?: unknown }[]) {
      if (typeof entry?.tag !== 'string') continue;
      const { tag, text: raw } = entry;
      const fact = tags.get(tag);
      const field = fields.lists.find(({ id }) => id === fact?.field);
      if (!fact || !field || retired.has(factId(fact)) || fact.era !== (earlier ? 'earlier' : 'present')) continue;
      if (fact.origin && field.id !== 'identity') continue;
      const text = checkText(raw, field.words, field.id, true);
      if (!text || text === fact.text || (field.rule === 'keyed' && nameKey(text.split(':', 1)[0]) !== nameKey(fact.text.split(':', 1)[0]))) continue;
      close(fact);
      add.push({
        field: field.id,
        text,
        era: fact.era,
        strand: fact.strand,
        birthEra: fact.birthEra,
        ...(fact.origin && { origin: fact.origin, eraLabel: fact.eraLabel, seen: fact.seen }),
        ...(fact.cause && { cause: fact.cause }),
      });
    }
  }

  const openLine = texts.line ?? card?.texts.line?.text;
  const listFull = (
    field: FactField,
    text: string,
    factEra: CardEra,
    existing: readonly { field: string; era: CardEra; text: string; origin?: unknown }[],
  ) => {
    const held = existing.filter(
      (item) => item.field === field.id && (field.id === 'identity' || item.era === factEra) && (!windowed || !item.origin),
    );
    if (field.id !== 'identity') return held.length >= field.cap;
    // The line already tells these, so they leave room for a defining fact the book reveals late.
    return held.length >= 2 * field.cap || (!lineTells(openLine, text) && held.filter(({ text }) => !lineTells(openLine, text)).length >= field.cap);
  };

  const insert = (field: FactField, text: string, factEra: CardEra, inherited?: CardFact, cause?: ForkStoryGuideEventReference) => {
    if (field.id === 'bonds' && !/^[^:]*[\p{L}\p{N}][^:]*:\s*\S/u.test(text)) {
      countDrop(dropped, 'invalid-bond');
      return;
    }
    const active = allLive.filter((fact) => !retired.has(factId(fact)));
    const existing = [...active, ...add];
    const keyOf = (value: string) => factKey(value, field.id === 'bonds' ? bondKey : nameKey);
    const key = field.rule === 'keyed' ? keyOf(text) : undefined;
    const sameKey = (item: { field: string; text: string }) => key !== undefined && item.field === field.id && keyOf(item.text) === key;
    const updatesAspect = field.id === 'looks' || field.id === 'nature' || field.id === 'identity';
    const words = factWords(text);
    const sameFieldAndEra = (item: (typeof active)[number]) => item.field === field.id && item.era === factEra;
    const restatement =
      !inherited &&
      active.find((item) => {
        if (item.era !== factEra) return false;
        if (updatesAspect && sameFieldAndEra(item)) return nameKey(text) === nameKey(item.text) || isFactRestatement(words, item.text);
        if (!sameKey(item)) return false;
        if (nameKey(text) === nameKey(item.text)) return true;
        return words.size > 0 && [...words].join(' ') === [...factWords(item.text)].join(' ');
      });
    if (restatement) {
      if (row.appeared !== false && (updatesAspect || windowed)) {
        if (!reinforces.some((fact) => factId(fact) === factId(restatement))) {
          reinforces.push({ field: restatement.field, index: restatement.index });
        }
      }
      countDrop(dropped, 'duplicate-fact');
      return;
    }
    const priorItem = active.find(sameKey);
    const addedItem = add.findIndex(sameKey);
    const same = priorItem ?? add[addedItem];
    const duplicate = (other: string, list: boolean) => duplicateFact(text, other, list);
    if (wearerTraitFields.has(field.id) && personaFacts.some((other) => duplicate(other, true))) {
      countDrop(dropped, 'persona-trait');
      return;
    }
    const canConfirm = row.kind === 'character' && ['nature', 'bonds', 'skills'].includes(field.id);
    const confirmation =
      canConfirm &&
      !earlier &&
      !inherited &&
      active.find(
        (item) =>
          item.field === field.id && item.era === 'earlier' && !item.origin && (field.id !== 'bonds' || sameKey(item)) && duplicate(item.text, true),
      );
    if (confirmation) {
      close(confirmation);
      const confirmedCause = cause ?? confirmation.cause;
      add.push({
        field: field.id,
        text,
        era: 'present',
        ...(confirmedCause && { cause: confirmedCause }),
        ...((field.id === 'nature' || field.id === 'bonds') &&
          text === confirmation.text && {
            recordedAt: confirmation.recordedAt ?? confirmation.from,
          }),
      });
      confirmed = true;
      return;
    }
    if (priorItem?.origin && row.appeared === false) return;
    if (same && factEra === 'earlier' && (same.era === 'present' || (earlier && seenPresent && !inherited))) {
      countDrop(dropped, 'era');
      return;
    }
    if ((row.kind === 'place' || row.kind === 'group') && conflictingCardCount(field.id, text, existing)) {
      countDrop(dropped, 'numbered-fact');
    } else if (
      (same && (inherited || ((same.era === factEra || same.origin) && nameKey(same.text) === nameKey(text)))) ||
      existing.some((item) => 'origin' in item && item.origin && item.field === field.id && !sameKey(item) && duplicate(item.text, true)) ||
      (field.id !== 'bonds' &&
        field.id !== 'members' &&
        existing.some((item) => item.era === factEra && item.field !== 'bonds' && !sameKey(item) && duplicate(item.text, true))) ||
      (!portrait && field.id !== 'members' && duplicate(texts.intro ?? card?.texts.intro?.text ?? '', false))
    )
      countDrop(dropped, 'duplicate-fact');
    else if (!same && field.rule !== 'keyed' && !(windowed && field.id === 'identity') && listFull(field, text, factEra, existing))
      countDrop(dropped, 'full');
    else {
      if (priorItem && !retired.has(factId(priorItem))) close(priorItem);
      const restated =
        !inherited && updatesAspect ? explicitlyRetired.find((item) => sameFieldAndEra(item) && isFactRestatement(words, item.text)) : undefined;
      const provenance = restated ?? inherited;
      const shapingEvent = restated ? (cause ?? restated.cause) : (cause ?? inherited?.cause);
      const fact = {
        field: field.id,
        text,
        era: factEra,
        ...(shapingEvent && { cause: shapingEvent }),
        ...(provenance?.origin && { origin: provenance.origin }),
        ...((restated || inherited?.origin) && { seen: provenance?.seen, eraLabel: provenance?.eraLabel }),
        ...(inherited?.strand && { strand: inherited.strand, birthEra: inherited.birthEra }),
        ...((field.id === 'identity' || field.id === 'nature' || field.id === 'bonds') &&
          inherited && { recordedAt: inherited.recordedAt ?? inherited.from }),
      };
      if (addedItem < 0) add.push(fact);
      else add[addedItem] = fact;
    }
  };

  for (const field of fields.lists) {
    if (!permitted(field.id)) continue;
    const items = values.get(field.id);
    if (values.has(field.id)) {
      if (!Array.isArray(items)) countDrop(dropped, 'invalid-list');
      else
        for (const raw of items) {
          const shaped =
            series &&
            raw &&
            typeof raw === 'object' &&
            (row.kind !== 'character' || (series.cause && (field.id === 'nature' || field.id === 'looks' || field.id === 'identity')))
              ? (raw as { text?: unknown; because?: unknown })
              : undefined;
          const text = checkText(shaped ? shaped.text : raw, field.words, field.id, true);
          if (text) {
            const cause =
              row.kind === 'character' && shaped ? series?.cause?.(shaped.because, row.id, [row.name, ...(row.aliases ?? [])]) : undefined;
            insert(field, text, era, undefined, cause);
          }
        }
    }
    for (const member of joined) {
      for (const fact of member.lists[field.id] ?? []) {
        if (fact.until !== undefined) continue;
        const text = checkText(fact.text, field.words, field.id, true);
        if (text) insert(field, text, fact.era, fact);
      }
    }
  }
  const stage = timeLabel(values.get('then'));
  const heading = stage ? guardedText(stage, TIME_LABEL_WORDS, names, dropped) : undefined;
  const clear = persona && card?.texts.lately ? ['lately'] : [];
  if (grace && !portrait && card?.texts.line && !texts.line && !values.has('line')) clear.push('line');
  if (grace && !portrait && card?.texts.intro && !texts.intro && !values.has('intro')) clear.push('intro');
  if (row.kind === 'group' && row.reviseTimelineRole && !row.timelineRoleRequired && card?.texts.role) clear.push('role');
  if (persona && row.tier === 'brief' && card?.texts.intro) clear.push('intro');
  if (invented && card) clear.push(...Object.keys(card.texts).filter((id) => id !== 'line' && id !== 'intro'));
  if (invented && card)
    for (const [field, facts] of Object.entries(card.lists)) {
      for (const [index, fact] of facts.entries()) if (fact.until === undefined && !fact.origin) retire.push({ field, index });
    }
  const joinedStrands = joined.flatMap((member) => member.seenStrands ?? []);
  let note: string | undefined;
  if (answer.note !== undefined) {
    if (row.kind !== 'character' || row.guise || row.appeared === false || row.reframeEarlier) countDrop(dropped, 'note-row');
    else note = guardedText(answer.note, TIMELINE_NOTE_MAX_WORDS, names, dropped);
  }
  return {
    id: row.id,
    tier: row.tier,
    ...(row.appeared !== false && { appeared: true }),
    ...(recheck && { rechecked: true as const }),
    ...(Object.keys(texts).length > 0 && { texts }),
    ...(heading && { then: heading }),
    ...((role || clear.includes('role')) && row.timelineRoleKey && { timelineRoleKey: row.timelineRoleKey }),
    ...(died && { died: true }),
    ...(row.reframeEarlier && { reframeEarlier: true }),
    ...(clear.length > 0 && { clear }),
    ...(add.length > 0 && { add }),
    ...(retire.length > 0 && { retire }),
    ...(reinforces.length > 0 && {
      reinforces: reinforces.filter(({ field, index }) => !retire.some((item) => item.field === field && item.index === index)),
    }),
    ...(confirmed ? { confirmed: true as const } : {}),
    ...(joinedStrands.length > 0 && { joinedStrands }),
    ...(note && { note }),
  };
}

export function cardFactTags(row: CardRow, card?: CardState) {
  return cardFields(row.kind, row.tier, row.guise?.type).lists.flatMap(({ id: field, tag }) => {
    let position = 0;
    return (card?.lists[field] ?? []).flatMap((fact, index) =>
      fact.until !== undefined ? [] : [{ ...fact, field, index, tag: `${tag}${++position}` }],
    );
  });
}

export function cardFactWindow(row: CardRow, card: CardState | undefined, earlier: boolean, series = false, rotate = true) {
  const tags = cardFactTags(row, card);
  const eligible = tags.filter((fact) => fact.era !== 'earlier' || earlier || row.reframeEarlier || fact.origin);
  const windowed = series || card?.carried || tags.some(({ origin }) => origin);
  const rank = (fact: CardFact) => Number(Boolean(fact.cause)) * 2 + Number(fact.from >= 0 || Boolean(fact.seen?.units.length));
  const grouped = new Map<string, typeof tags>();
  for (const fact of eligible) {
    const list = grouped.get(fact.field) ?? [];
    list.push(fact);
    grouped.set(fact.field, list);
  }
  return cardFields(row.kind, row.tier, row.guise?.type).lists.flatMap(({ id, cap, tag, rule }) => {
    const facts = grouped.get(id) ?? [];
    if ((!windowed && rule !== 'keyed') || (!windowed && facts.length <= cap)) return facts;
    const limit = windowed && (id === 'looks' || id === 'nature') && facts.length <= 2 * cap ? facts.length : cap;
    const carried = rotate && facts.length > limit ? facts.filter(({ origin }) => origin) : [];
    const rotating = carried.length ? carried[(card?.appearances ?? 0) % carried.length] : undefined;
    const ranked = facts.sort(
      (a, b) =>
        Number(b === rotating) - Number(a === rotating) ||
        rank(b) - rank(a) ||
        (b.seen?.units.at(-1) ?? b.from) - (a.seen?.units.at(-1) ?? a.from) ||
        (b.origin?.book ?? 0) - (a.origin?.book ?? 0) ||
        b.index - a.index,
    );
    const shown = ranked.slice(0, limit);
    if (id === 'identity') shown.sort((a, b) => Number(Boolean(b.origin)) - Number(Boolean(a.origin)));
    return shown.map((fact, index) => ({ ...fact, tag: `${tag}${index + 1}` }));
  });
}

export function distinctBonds<T extends { field: string; text: string; from: number; era: CardEra }>(facts: T[], key = nameKey): T[] {
  const bonds = new Map<string, T>();
  for (const fact of facts) {
    if (fact.field !== 'bonds') continue;
    const name = key(fact.text.split(':', 1)[0]);
    const current = bonds.get(name);
    if (!current || (current.era === fact.era ? current.from <= fact.from : fact.era === 'present')) bonds.set(name, fact);
  }
  const kept = new Set(bonds.values());
  return facts.filter((fact) => fact.field !== 'bonds' || kept.has(fact));
}

export function shownCardFacts(
  kind: StoryGuideEntityKind,
  card: CardState,
  includeEarlierLooks = false,
  guise?: GuiseType,
  bondKey?: (name: string) => string,
): Map<CardFact, string> {
  const shown = new Map<CardFact, string>();
  const earlier = hasPortrait({ kind, tier: card.tier, ...(guise && { guise: { type: guise } }) }) ? [] : [factWords(card.texts.intro?.text ?? '')];
  const bonds = card.lists.bonds?.filter(({ until }) => until === undefined) ?? [];
  const keptBonds = new Set(
    distinctBonds(
      bonds.map((fact) => ({ ...fact, field: 'bonds', fact })),
      bondKey,
    ).map(({ fact }) => fact),
  );
  for (const { id } of cardFields(kind, card.tier, guise).lists) {
    for (const fact of card.lists[id] ?? []) {
      if (fact.until !== undefined || (!includeEarlierLooks && kind === 'character' && card.seenPresent && id === 'looks' && fact.era === 'earlier'))
        continue;
      if (id === 'bonds') {
        if (keptBonds.has(fact)) shown.set(fact, id);
        continue;
      }
      const words = factWords(fact.text);
      if (!fact.origin && id !== 'members' && earlier.some((prior) => wordShare(words, prior) >= SHOWN_FACT_SHARE)) continue;
      shown.set(fact, id);
      if (id !== 'members') earlier.push(words);
    }
  }
  return shown;
}

export function personOpening(line: string | undefined, portrait: string | undefined): string {
  const identity = line && (/[.!?。！？][\p{Pe}\p{Pf}"']*$/u.test(line) ? line : line + '.');
  return [identity, portrait].filter(Boolean).join(' ');
}

export function worldOpening(text: string | undefined, role: string | undefined): string {
  if (!text || !role) return text ?? '';
  const first = firstSentence(text).trimEnd();
  const description = first.replace(/[.!?。！？]$/u, '');
  return `${description}, ${role.replace(/[.!?。！？]$/u, '')}.${text.length > first.length ? ' ' + text.slice(first.length).trimStart() : ''}`;
}

export function earlierFactGroups<T extends { strand?: string; eraLabel?: string; text: string }>(
  facts: readonly T[],
  strands: Iterable<string | undefined>,
  heading: (strand?: string) => string,
): string[][] {
  const groups = new Map<string, string[]>();
  for (const strand of strands) {
    const items = facts.filter((fact) => fact.strand === strand);
    if (!items.length) continue;
    for (const item of items) {
      const label = item.eraLabel ?? heading(strand);
      const lines = groups.get(label) ?? [label];
      lines.push(`- ${item.text}`);
      groups.set(label, lines);
    }
  }
  return [...groups.values()];
}

export function composeCard(
  kind: StoryGuideEntityKind,
  card: CardState,
  shown = shownCardFacts(kind, card),
  guise?: GuiseType,
  identities: string[] = [],
  chapter?: ChapterStrand,
): string {
  const { texts, lists } = cardFields(kind, card.tier, guise);
  const person = hasPortrait({ kind, tier: card.tier, ...(guise && { guise: { type: guise } }) });
  const intro = card.texts.intro?.text;
  const earlierOnly = kind === 'character' && !card.seenPresent && Boolean(card.seenStrands?.length);
  const heading = (strand?: string) => (strand && (card.stages?.[strand]?.text ?? chapter?.labels?.[strand])) || 'Earlier';
  const opening = person
    ? personOpening(card.texts.line?.text, intro)
    : worldOpening(intro ?? (card.texts.role ? card.texts.line?.text : undefined), card.texts.role?.text);
  if (person && !opening) return '';
  const openingWords = person ? factWords(opening) : undefined;
  const parts = opening ? [earlierOnly ? `${heading(card.seenStrands?.at(-1))}: ${opening}` : opening] : [];
  const lately = card.texts.lately?.text;
  if (lately) {
    const available = PROFILE_WORD_LIMIT - splitWords(parts.join(' ')).length - 2;
    const state = trimProfile(lately, available);
    if (state) parts.push(`Now: ${state}`);
  }
  const add = (label: string, text: string) => {
    const section = `${label}: ${text}${/[.!?。！？]$/u.test(text) ? '' : '.'}`;
    if (splitWords([...parts, section].join(' ')).length < PROFILE_WORD_LIMIT) parts.push(section);
  };
  for (const { id, label } of lists) {
    const facts = (card.lists[id] ?? []).filter(
      (fact) => shown.has(fact) && (!openingWords || wordShare(factWords(fact.text), openingWords) < PROFILE_FACT_OVERLAP),
    );
    const hasEarlier = kind === 'character' && card.seenPresent && ['identity', 'nature', 'bonds', 'skills'].includes(id);
    const present = facts.filter((fact) => !hasEarlier || fact.era !== 'earlier').map(({ text }) => text);
    const earlier = hasEarlier ? facts.filter((fact) => fact.era === 'earlier') : [];
    const strands = new Set([...(chapter?.earlier ?? []), ...earlier.map(({ strand }) => strand)]);
    const pastLines = earlierFactGroups(earlier, strands, heading).map((group) => group.join('\n'));
    const section = () => [present.length ? `${label}: ${present.join('; ')}` : label, ...pastLines].join('\n');
    let words = splitWords([...parts, section()].join(' ')).length;
    while (words >= PROFILE_WORD_LIMIT && (pastLines.length || present.length)) {
      words -= splitWords(pastLines.pop() ?? present.pop()!).length;
    }
    if (pastLines.length || present.length) parts.push(`${section()}${/[.!?。！？]$/u.test(section()) ? '' : '.'}`);
    if (id === 'bonds' && identities.length) add('Personas', identities.join('; '));
  }
  for (const { id, label } of texts) if (label && id !== 'lately' && id !== 'intro' && card.texts[id]) add(label, card.texts[id].text);
  return parts.join(' ');
}
