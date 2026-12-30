import type { ChapterStrand } from '../strands';
import type { CardEra } from './card-fields';
import type { CardEvent } from './card-events';
import { lineTells, portraitNoteWindow, type CardEvidence, type CardFact, type CardState } from './card-state';

export interface PortraitDeed extends CardEvidence {
  id: string;
  past?: true;
  kind?: 'identity';
}

export interface PortraitFact extends CardEvidence {
  id: string;
  kind: 'nature' | 'bonds';
}

export function portraitFactEvidence({ from, recordedAt, text, origin }: CardFact): CardEvidence {
  return { unit: origin ? from : (recordedAt ?? from), text, ...(origin && { origin }) };
}

export interface PortraitOther {
  name: string;
  nature: string[];
}

const PORTRAIT_DEED_LIMIT = 40;

export function portraitEvents(events: readonly CardEvent[], unit: number, route: (id: number) => number) {
  const visible = events.filter((event) => event.unit <= unit);
  const replaced = new Set(visible.map(({ replaces }) => replaces));
  const byPerson = new Map<number, CardEvent[]>();
  for (const event of visible) {
    if (event.claim || replaced.has(event.n)) continue;
    for (const id of new Set(event.who.map(route))) {
      const list = byPerson.get(id) ?? [];
      list.push(event);
      byPerson.set(id, list);
    }
  }
  return byPerson;
}

type Candidate = Omit<PortraitDeed, 'id'> & { source: number; index: number };

export function portraitDeeds(
  card: CardState,
  joined: readonly CardState[],
  events: readonly CardEvent[],
  unit: number,
  timeline?: readonly ChapterStrand[],
): PortraitDeed[] {
  const earlier = timeline?.[unit].earlier;
  const isPast = (era: CardEra, strand?: string) => (strand && earlier ? earlier.includes(strand) : era === 'earlier');
  const at = (item: { origin?: CardEvidence['origin']; era: CardEra; strand?: string }) =>
    item.origin || isPast(item.era, item.strand) ? { past: true as const } : {};
  const identity = (card.lists.identity ?? []).filter(({ text, until }) => until === undefined && !lineTells(card.texts.line?.text, text));
  const identities = identity.map((fact, index): Candidate => ({
    ...portraitFactEvidence(fact),
    kind: 'identity',
    source: 0,
    index,
    ...at(fact),
  }));
  const notes = [card, ...joined]
    .flatMap((card) => card.notes ?? [])
    .map((note, index): Candidate => ({
      unit: note.unit,
      text: note.text,
      source: 1,
      index,
      ...at(note),
    }));
  const fromEvent = (event: CardEvent): Candidate => ({
    unit: event.unit,
    text: event.text,
    origin: event.origin,
    source: 2,
    index: event.n,
    ...(event.origin || event.past || isPast(event.era, timeline?.[event.unit]?.strand) ? { past: true } : {}),
  });
  const order = (a: Candidate, b: Candidate) => a.unit - b.unit || a.source - b.source || a.index - b.index;
  const newest = (a: Candidate, b: Candidate) => order(b, a);
  const noteWindow = portraitNoteWindow(notes.sort(order));
  const seen = new Set<string>();
  const selected: Candidate[] = [];
  for (const group of [
    identities.sort(newest),
    events
      .filter(({ weight }) => weight === 3)
      .map(fromEvent)
      .sort(newest),
    noteWindow.newest,
    noteWindow.first,
    events
      .filter(({ weight }) => weight === 2)
      .map(fromEvent)
      .sort(newest),
  ]) {
    for (const deed of group) {
      if (selected.length === PORTRAIT_DEED_LIMIT) break;
      if (deed.unit > unit || seen.has(deed.text)) continue;
      seen.add(deed.text);
      selected.push(deed);
    }
  }
  return selected.sort(order).map(({ unit, text, origin, kind, past }, index) => ({
    id: `d${index + 1}`,
    unit,
    text,
    ...(origin && { origin }),
    ...(kind && { kind }),
    ...(past && { past }),
  }));
}
