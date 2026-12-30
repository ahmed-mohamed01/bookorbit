import type { ForkStoryGuideEventReference, ForkStoryGuideOrigin, StoryGuideEntityKind } from '@bookorbit/types';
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
import { contentWords, countDrop, guardedText, namesFirstMetLater, wholeName, wordShare, type CardNames, type DropCounts } from './card-state';

export interface CardEvent {
  n: number;
  unit: number;
  text: string;
  who: number[];
  where: number | null;
  quote: PassageSpan | null;
  weight: 2 | 3;
  claim?: true;
  past?: true;
  era: CardEra;
  replaces?: number;
  followed?: ForkStoryGuideEventReference;
  origin?: ForkStoryGuideOrigin;
  originalId?: number;
  promptId?: string;
}

export function eventReference(event: CardEvent): ForkStoryGuideEventReference {
  return {
    id: event.originalId ?? event.n,
    text: event.text,
    ...(event.origin && { book: event.origin.book, origin: event.origin }),
  };
}

const RECORDED_EARLIER_EVENTS_LIMIT = 5;
const RECORDED_EARLIER_MAJOR_EVENTS_LIMIT = 2;

export function recordedEvents(
  events: readonly CardEvent[],
  ids: ReadonlySet<number>,
  causes?: ReadonlySet<string>,
  route: (id: number) => number = (id) => id,
): CardEvent[] {
  const replaced = new Set(events.map(({ replaces }) => replaces));
  const inRequest = (id: number) => ids.has(route(id));
  const focal = events.filter(({ n, who, where }) => !replaced.has(n) && (who.some(inRequest) || (where !== null && inRequest(where))));
  if (!causes) {
    const major = focal.filter(({ weight }) => weight === 3).slice(-RECORDED_MAJOR_EVENTS_LIMIT);
    return [...major, ...focal.filter(({ weight }) => weight === 2).slice(-(RECORDED_EVENTS_LIMIT - major.length))].sort((a, b) => a.n - b.n);
  }

  const followed = new Set<string>();
  const followedInBook = new Set<string>();
  for (const event of events) {
    if (!event.followed || replaced.has(event.n)) continue;
    const key = eventReferenceKey(event.followed);
    followed.add(key);
    if (event.n >= 0) followedInBook.add(key);
  }
  const priority = (event: CardEvent) => {
    const key = eventReferenceKey(eventReference(event));
    if (causes.has(key)) return 3;
    return event.followed && !followed.has(key) ? 2 : 0;
  };
  const earlier = focal
    .filter((event) => {
      if (event.n >= 0) return false;
      const key = eventReferenceKey(eventReference(event));
      return !followedInBook.has(key) || causes.has(key);
    })
    .map((event) => ({
      event,
      priority: priority(event),
      overlap: new Set([...event.who, ...(event.where === null ? [] : [event.where])].map(route).filter((id) => ids.has(id))).size,
    }))
    .sort((a, b) => b.overlap - a.overlap || b.priority - a.priority || b.event.n - a.event.n);
  const chosen: CardEvent[] = [];
  let majors = 0;
  const take = (event: CardEvent, limit: number, majorLimit: number) => {
    if (chosen.length >= limit || (event.weight === 3 && majors >= majorLimit)) return;
    chosen.push(event);
    if (event.weight === 3) majors++;
  };
  for (const { event } of earlier) {
    if (chosen.length >= RECORDED_EARLIER_EVENTS_LIMIT) break;
    take(event, RECORDED_EARLIER_EVENTS_LIMIT, RECORDED_EARLIER_MAJOR_EVENTS_LIMIT);
  }

  const current = focal
    .filter(({ n }) => n >= 0)
    .map((event) => ({ event, priority: priority(event) || Number(event.weight === 3) }))
    .sort((a, b) => b.priority - a.priority || b.event.n - a.event.n);
  for (const { event } of current) {
    if (chosen.length >= RECORDED_EVENTS_LIMIT) break;
    take(event, RECORDED_EVENTS_LIMIT, RECORDED_MAJOR_EVENTS_LIMIT);
  }
  return chosen;
}

export function eventReferenceKey(ref: ForkStoryGuideEventReference): string {
  return `${ref.book ?? ''}/${ref.id}`;
}

export function shownEvent(value: unknown, recorded: readonly CardEvent[], newEvents?: ReadonlyMap<string, CardEvent>): CardEvent | undefined {
  if (typeof value === 'number') return recorded.find(({ n }) => n > 0 && n === value);
  if (typeof value !== 'string') return undefined;
  if (/^E[1-9][0-9]*$/u.test(value)) return shownEvent(Number(value.slice(1)), recorded);
  return newEvents?.get(value) ?? recorded.find(({ n, promptId }) => n < 0 && promptId === value);
}

export function causeTarget(
  value: unknown,
  recorded: readonly CardEvent[],
  owner: number,
  names: readonly string[],
  route: (id: number) => number,
  newEvents?: ReadonlyMap<string, CardEvent>,
): CardEvent | undefined {
  const event = shownEvent(value, recorded, newEvents);
  if (!event || event.claim) return undefined;
  if (event.n > 0 && route(event.who[0]) === owner) return event;
  const text = event.text.replace(/’/gu, "'");
  return names.some((name) => wholeName(name).test(text)) ? event : undefined;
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
  series = history.some(({ n }) => n < 0),
  newEvents?: Map<string, CardEvent>,
): CardEvent[] {
  const accepted: CardEvent[] = [];
  const followedInUnit = new Set<string>();
  const replacesAllowed = new Map(recorded.map((event) => [event.n, event]));
  const candidates: { entry: Record<string, unknown>; index: number }[] = [];
  const textChecks = { ...names, later: [] };
  for (const [index, entry] of raw.entries()) {
    if (!entry || typeof entry !== 'object') countDrop(dropped, 'invalid-event');
    else candidates.push({ entry: entry as Record<string, unknown>, index });
  }
  candidates.sort((a, b) => Number(b.entry.weight === 3) - Number(a.entry.weight === 3));

  for (const { entry, index } of candidates) {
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
      (typeof replaces !== 'number' ||
        replaces < 0 ||
        !replacesAllowed.has(replaces) ||
        Boolean(claim) !== Boolean(replacesAllowed.get(replaces)?.claim))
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
    const involvesParticipant = (event: CardEvent) => event.who.some((id) => routed.has(route(id)));
    if (series && replaces !== undefined) {
      const replacedEvent = shownEvent(replaces, recorded);
      if (!replacedEvent || !involvesParticipant(replacedEvent)) {
        countDrop(dropped, 'invalid-replaces');
        continue;
      }
    }
    const target = series ? shownEvent(entry.follows, recorded) : undefined;
    const followed = target && involvesParticipant(target) ? target : undefined;
    if (series && entry.follows !== undefined && entry.follows !== null && !followed) {
      countDrop(dropped, !target && typeof entry.follows === 'string' ? 'unknown-follows' : 'invalid-follows');
    }
    if (
      replaces === undefined &&
      [...history, ...accepted].some(
        (event) =>
          event.n > 0 &&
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
    const event: CardEvent = {
      n: Math.max(0, history.at(-1)?.n ?? 0) + accepted.length + 1,
      unit,
      text,
      who: people,
      where: place,
      quote,
      weight,
      era: era === 'earlier' || past === true ? 'earlier' : 'present',
      ...(claim === true && { claim }),
      ...(past === true && { past }),
      ...(replaces !== undefined && { replaces }),
    };
    if (followed) {
      const reference = eventReference(followed);
      const key = eventReferenceKey(reference);
      if (followedInUnit.has(key)) countDrop(dropped, 'repeat-follows');
      else {
        followedInUnit.add(key);
        event.followed = reference;
      }
    }
    accepted.push(event);
    newEvents?.set(`new ${index + 1}`, event);
    if (replaces !== undefined) replacesAllowed.delete(replaces);
  }
  return accepted;
}
