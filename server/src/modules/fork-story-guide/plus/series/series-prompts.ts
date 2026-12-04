import { cardFactWindow, type CardRow, type CardState } from '../card/card-state';
import { causeTarget, eventReference, eventReferenceKey, recordedEvents, type CardEvent } from '../card/card-events';

export const SERIES_ROW_RULES =
  'When this chapter shows again a fact the card already holds, even in other words, put its tag in reinforces and do not send it as new. When this book gives a new value for the same aspect, put the old tag in gone and send the new fact. Before sending a new looks fact, read every listed looks fact on the row, carried ones included, and put in gone each one the new fact replaces and each passing state.';

export const SERIES_CAUSE_RULE = `For each new looks, nature or identity fact, check Recorded events and Earlier books for a listed event involving this person that caused the fact: a scar from a fight, a fear from a loss, a changed body from an evolution or a ritual, or a status from a revelation. Send each fact as an object with text and because. For a listed cause, copy its label exactly, such as E12 or P1. Use null for a fact simply shown or when you have no event to cite.`;

export const SERIES_NEW_CAUSE_RULE = `The cause is often an event in this same chapter. Cite an event only when it happens to this person or is this person's own act, and its sentence names them. A claim is never a cause. For an event in this answer's events array, which comes before people, set because to "new 1" for its first entry, "new 2" for the second, and so on. For example, if your first event records a lantern bursting and burning Nera Vale's cheek, her looks item can be {"text":"Burn scar on her cheek","because":"new 1"}.`;

export function seriesEventWindow(
  events: readonly CardEvent[],
  ids: ReadonlySet<number>,
  rows: readonly CardRow[],
  cards: ReadonlyMap<number, CardState>,
  earlier: boolean,
  route?: (id: number) => number,
) {
  const causes = new Set(
    rows.flatMap((row) => cardFactWindow(row, cards.get(row.id), earlier, true).flatMap(({ cause }) => (cause ? [eventReferenceKey(cause)] : []))),
  );
  let number = 1;
  const named = route ? new Set([...ids].map(route)) : ids;
  return recordedEvents(events, named, causes, route).map((event) => (event.n < 0 ? { ...event, promptId: `P${number++}` } : event));
}

export function recordedEventText(events: readonly CardEvent[]) {
  const current = events.filter(({ n }) => n >= 0).map(({ n, weight, text }) => `E${n} (${weight}) ${text}`);
  const earlier = events
    .filter(({ n }) => n < 0)
    .map(({ promptId, origin, text }) => `${promptId} (${origin ? `Book ${origin.book}` : 'earlier book'}) ${text}`);
  return [`Recorded events:\n${current.join('\n') || 'none'}`, ...(earlier.length ? [`Earlier books:\n${earlier.join('\n')}`] : [])].join('\n\n');
}

export function causeGuard(events: readonly CardEvent[], route: (id: number) => number, newEvents?: ReadonlyMap<string, CardEvent>) {
  return {
    cause: (value: unknown, id: number, names: readonly string[]) => {
      const target = causeTarget(value, events, route(id), names, route, newEvents);
      return target && eventReference(target);
    },
  };
}
