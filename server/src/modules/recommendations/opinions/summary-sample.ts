import type { DiscoverOpinionsResponse } from '@bookorbit/types';

import type { ReaderReview } from '../feel/reader-reviews';
import type { GuardianOpinion, OpinionSources } from './opinion-sources';

/** Reviews and comments from the sites whose text other jobs saved. */
export interface SiteText {
  hardcover: ReaderReview[];
  goodreads: ReaderReview[];
  /** Comments naming the book. */
  reddit: string[];
}

export const NO_SITE_TEXT: SiteText = { hardcover: [], goodreads: [], reddit: [] };

export type SourceCounts = NonNullable<NonNullable<DiscoverOpinionsResponse['summary']>['sources']>;
export type TextKind = keyof SourceCounts;
export const TEXT_KINDS = ['audible', 'hardcover', 'goodreads', 'reddit', 'critics'] as const satisfies readonly TextKind[];

export interface SampledCritic {
  /** Its place among the book's critics, only for one whose tone the model is asked for. */
  index?: number;
  source: string;
  text: string;
}

/** What the model reads: each text under its source, sources without text left out. */
export interface SummarySample {
  audible?: { helpful: string[]; critical: string[] };
  critics?: SampledCritic[];
  hardcover?: string[];
  goodreads?: string[];
  reddit?: string[];
}

const CRITICS: Record<GuardianOpinion['review']['source'], string> = {
  guardian: 'The Guardian',
  npr: 'NPR',
  kirkus: 'Kirkus',
  bookmarks: 'Book Marks',
};
/** Kirkus and Book Marks give their own verdict, which the model must not replace. */
const TONE_ASKED: ReadonlySet<string> = new Set(['guardian', 'npr']);
/** The field names, brackets and commas around the texts, at most. */
const LAYOUT_CHARACTERS = 120;
/** A text is sent with at least this much of it, or whole when shorter: a scrap says nothing, and would still be counted. */
const MIN_TEXT_CHARACTERS = 500;

/** One text to fit, and the characters its entry needs beside it. */
interface Entry {
  text: string;
  around: number;
}

/** The sources that have any text to summarize. */
export function textKinds({ audible, critics }: OpinionSources, site: SiteText): TextKind[] {
  const has: Record<TextKind, boolean> = {
    audible: !!audible && audible.helpful.length + audible.critical.length > 0,
    hardcover: site.hardcover.length > 0,
    goodreads: site.goodreads.length > 0,
    reddit: site.reddit.length > 0,
    critics: critics.some(({ excerpt }) => excerpt),
  };
  return TEXT_KINDS.filter((kind) => has[kind]);
}

export function sourceCounts({ audible, critics, hardcover, goodreads, reddit }: SummarySample): SourceCounts {
  return {
    audible: (audible?.helpful.length ?? 0) + (audible?.critical.length ?? 0),
    hardcover: hardcover?.length ?? 0,
    goodreads: goodreads?.length ?? 0,
    reddit: reddit?.length ?? 0,
    critics: critics?.length ?? 0,
  };
}

/**
 * The texts for a summary, cut so that their JSON stays within `budget`. Each source gets an equal share, and what one does not
 * use goes to the others. Within a source the texts go in their saved order for as long as each gets its minimum; the rest are
 * left out. A book record has its own sample (`sampleReviews`).
 */
export function summarySample({ audible, critics }: OpinionSources, site: SiteText, budget: number): SummarySample {
  const seen = new Set<string>();
  const listeners = (side: 'helpful' | 'critical') =>
    (audible?.[side] ?? []).flatMap((review) => {
      if (seen.has(review.id)) return [];
      seen.add(review.id);
      const ratings = `Ratings out of five (overall, story, narration): ${Object.values(review.ratings).join(', ')}`;
      // Before the body, whose end may be cut.
      return [{ ...plainEntry(`${review.title}\n${ratings}\n${review.body}`), side }];
    });
  const criticEntries = critics.flatMap(({ review, excerpt }, index) => {
    if (!excerpt) return [];
    const label = { ...(TONE_ASKED.has(review.source) ? { index } : {}), source: CRITICS[review.source] };
    return [{ text: excerpt, around: jsonLength({ ...label, text: '' }) + 1, label }];
  });
  const rated = (reviews: ReaderReview[]) => reviews.map(({ rating, text }) => plainEntry(`Rated ${rating} out of 5\n${text}`));
  const groups = {
    audible: alternating(listeners('helpful'), listeners('critical')),
    critics: criticEntries,
    hardcover: rated(site.hardcover),
    goodreads: rated(site.goodreads),
    reddit: site.reddit.map(plainEntry),
  };
  const texts = fitGroups(groups, budget - LAYOUT_CHARACTERS);

  const listenersOf = (side: 'helpful' | 'critical') => texts.audible.filter((_, index) => groups.audible[index].side === side);
  const lists = { hardcover: texts.hardcover, goodreads: texts.goodreads, reddit: texts.reddit };
  return {
    ...(texts.audible.length ? { audible: { helpful: listenersOf('helpful'), critical: listenersOf('critical') } } : {}),
    ...(texts.critics.length ? { critics: texts.critics.map((text, index) => ({ ...criticEntries[index].label, text })) } : {}),
    ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length)),
  };
}

export function promptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
}

function jsonLength(value: unknown): number {
  return promptJson(value).length;
}

function plainEntry(text: string): Entry {
  return { text, around: 3 };
}

function entryLength({ text, around }: Entry): number {
  return jsonLength(text) - 2 + around;
}

function need(entries: Entry[]): number {
  return entries.reduce((sum, entry) => sum + entryLength(entry), 0);
}

/** One of each in turn, then what is left of the longer list. */
function alternating<T>(first: T[], second: T[]): T[] {
  return Array.from({ length: Math.max(first.length, second.length) }, (_, index) => [first[index], second[index]])
    .flat()
    .filter((entry) => entry !== undefined);
}

/** The texts to send of each group. The group that needs least is filled first, so that all it leaves goes to those after it. */
function fitGroups<K extends string>(groups: Record<K, Entry[]>, budget: number): Record<K, string[]> {
  const texts = Object.fromEntries(Object.keys(groups).map((name) => [name, []])) as unknown as Record<K, string[]>;
  const waiting = (Object.entries(groups) as [K, Entry[]][]).filter(([, entries]) => entries.length).sort(([, a], [, b]) => need(a) - need(b));
  let left = Math.max(0, budget);
  waiting.forEach(([name, entries], index) => {
    texts[name] = fit(entries, Math.floor(left / (waiting.length - index)));
    left -= need(texts[name].map((text, place) => ({ ...entries[place], text })));
  });
  return texts;
}

/** The first texts of the list, as many as fit with their minimum, cut to one common length. At least one, however small the budget. */
function fit(entries: Entry[], budget: number): string[] {
  const floors: number[] = [];
  let left = budget;
  for (const entry of entries) {
    const floor = entryLength({ ...entry, text: entry.text.slice(0, MIN_TEXT_CHARACTERS) });
    if (floor > left) break;
    floors.push(floor);
    left -= floor;
  }
  if (!floors.length) return [cut(entries[0].text, budget - entries[0].around, 0)].filter(Boolean);

  const kept = entries.slice(0, floors.length).map((entry, index) => ({ ...entry, floor: floors[index], full: entryLength(entry) }));
  const allowed = ({ floor, full }: { floor: number; full: number }, length: number) => Math.min(full, Math.max(floor, length));
  let common = 0;
  let above = budget + 1;
  while (above - common > 1) {
    const middle = Math.floor((common + above) / 2);
    if (kept.reduce((sum, entry) => sum + allowed(entry, middle), 0) <= budget) common = middle;
    else above = middle;
  }
  return kept.map((entry) => cut(entry.text, allowed(entry, common) - entry.around, MIN_TEXT_CHARACTERS));
}

/**
 * The start of the text whose JSON, without its quotes, has at most `allowed` characters, never ending in half a character. The
 * first `known` characters are known to fit: the search below them would only overshoot.
 */
function cut(text: string, allowed: number, known: number): string {
  let length = Math.min(text.length, Math.max(0, allowed));
  for (let size = jsonLength(text.slice(0, length)) - 2; length > 0 && size > allowed; size = jsonLength(text.slice(0, length)) - 2) {
    length = Math.max(Math.min(known, length - 1), Math.min(length - 1, Math.floor((length * allowed) / size)));
  }
  const kept = text.slice(0, length);
  return length < text.length ? kept.replace(/[\uD800-\uDBFF]$/, '') : kept;
}
