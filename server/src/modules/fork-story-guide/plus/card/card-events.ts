import type { StoryGuideEntityKind } from '@bookorbit/types';
import { splitWords } from '../../../story-guides/pipeline/name-text';
import type { PassageSpan } from '../../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../../story-guides/pipeline/text-step';
import { findQuote } from '../../../story-guides/pipeline/ties-step';
import {
  DUPLICATE_EVENT_SHARE,
  EVENT_QUOTE_WORDS,
  EVENT_WORDS,
  MAX_EVENT_PEOPLE,
  MAX_EVENTS_PER_UNIT,
  RECORDED_EVENTS_LIMIT,
  RECORDED_MAJOR_EVENTS_LIMIT,
  type CardEra,
} from './card-fields';
import { contentWords, countDrop, guardedText, namesFirstMetLater, wordShare, type CardNames, type DropCounts } from './card-state';

export interface CardEvent {
  n: number;
  unit: number;
  text: string;
  who: number[];
  where: number | null;
  quote: PassageSpan | null;
  weight: 2 | 3;
  claim?: true;
  era: CardEra;
  replaces?: number;
}

export function recordedEvents(events: readonly CardEvent[], ids: ReadonlySet<number>): CardEvent[] {
  const replaced = new Set(events.map(({ replaces }) => replaces));
  const focal = events.filter(({ n, who, where }) => !replaced.has(n) && (who.some((id) => ids.has(id)) || (where !== null && ids.has(where))));
  const major = focal.filter(({ weight }) => weight === 3).slice(-RECORDED_MAJOR_EVENTS_LIMIT);
  return [...major, ...focal.filter(({ weight }) => weight === 2).slice(-(RECORDED_EVENTS_LIMIT - major.length))].sort((a, b) => a.n - b.n);
}

export function guardEvents(
  raw: readonly unknown[],
  allowed: ReadonlyMap<number, StoryGuideEntityKind>,
  history: readonly CardEvent[],
  recorded: readonly CardEvent[],
  passages: readonly StoryPassage[],
  unit: number,
  era: CardEra,
  names: CardNames,
  dropped: DropCounts,
  route: (id: number) => number = (id) => id,
  invented: ReadonlySet<number> = new Set(),
): CardEvent[] {
  const accepted: CardEvent[] = [];
  const replacesAllowed = new Map(recorded.map((event) => [event.n, event]));
  const candidates: Record<string, unknown>[] = [];
  const textChecks = { ...names, later: [] };
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') countDrop(dropped, 'invalid-event');
    else candidates.push(entry as Record<string, unknown>);
  }
  candidates.sort((a, b) => Number(b.weight === 3) - Number(a.weight === 3));

  for (const entry of candidates) {
    const { weight, where, replaces, claim, past } = entry;
    const who = Array.isArray(entry.who) ? entry.who.filter((id) => typeof id !== 'number' || !invented.has(route(id))) : entry.who;
    const participant = (id: unknown): id is number => typeof id === 'number' && ['character', 'group', 'object'].includes(allowed.get(id) ?? '');
    if (!Array.isArray(who) || !who.length || who.length > MAX_EVENT_PEOPLE || !who.every(participant)) {
      countDrop(dropped, 'event-ids');
      continue;
    }
    const place = where === undefined || (where === 0 && allowed.get(0) !== 'place') ? null : where;
    if (place !== null && (typeof place !== 'number' || allowed.get(place) !== 'place')) {
      countDrop(dropped, 'event-ids');
      continue;
    }
    if ((weight !== 2 && weight !== 3) || (claim !== undefined && typeof claim !== 'boolean') || (past !== undefined && typeof past !== 'boolean')) {
      countDrop(dropped, 'invalid-event');
      continue;
    }
    if (
      replaces !== undefined &&
      (typeof replaces !== 'number' || !replacesAllowed.has(replaces) || Boolean(claim) !== Boolean(replacesAllowed.get(replaces)?.claim))
    ) {
      countDrop(dropped, 'invalid-replaces');
      continue;
    }
    if (accepted.length >= MAX_EVENTS_PER_UNIT) {
      countDrop(dropped, 'event-cap');
      continue;
    }
    const text = guardedText(entry.text, EVENT_WORDS, textChecks, dropped);
    if (!text) continue;
    let quote: PassageSpan | null = null;
    if (typeof entry.quote === 'string' && entry.quote.trim() && splitWords(entry.quote).length <= EVENT_QUOTE_WORDS) {
      for (const passage of passages) {
        const found = findQuote(entry.quote, passage.text, names.lexicon);
        if (found) {
          quote = { passage: passage.id, offset: found[0], text: passage.text.slice(...found) };
          break;
        }
      }
    }
    const people = [...new Set<number>(who)];
    const words = contentWords(text);
    const routed = new Set(people.map(route));
    if (
      replaces === undefined &&
      [...history, ...accepted].some(
        (event) =>
          Boolean(event.claim) === Boolean(claim) &&
          event.who.some((id) => routed.has(route(id))) &&
          (event.text === text || wordShare(words, contentWords(event.text)) >= DUPLICATE_EVENT_SHARE),
      )
    ) {
      countDrop(dropped, 'duplicate-event');
      continue;
    }
    if (namesFirstMetLater(text, names).length) {
      countDrop(dropped, 'names-later-entity');
      continue;
    }
    accepted.push({
      n: (history.at(-1)?.n ?? 0) + accepted.length + 1,
      unit,
      text,
      who: people,
      where: place,
      quote,
      weight,
      era: era === 'earlier' || past === true ? 'earlier' : 'present',
      ...(claim === true && { claim }),
      ...(replaces !== undefined && { replaces }),
    });
    if (replaces !== undefined) replacesAllowed.delete(replaces);
  }
  return accepted;
}
