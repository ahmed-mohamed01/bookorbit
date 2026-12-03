import type { CardEvent } from '../card/card-events';
import type { CardReplayBook, CardState } from '../card/card-state';
import type { ClosingState } from './series-state';
import type { SeriesIdentity } from './series-identity';

export function seedReplay(
  seed: ClosingState | undefined,
  identity: SeriesIdentity | undefined,
  heads: readonly number[],
): Pick<CardReplayBook, 'seedOpenings' | 'seedEvents'> {
  if (!seed || !identity) return {};
  const ids = new Map(heads.filter((id) => Object.hasOwn(identity.carryFrom, id)).map((id) => [identity.keys[id], id]));
  const seedOpenings = new Map<number, Map<number, CardState>>();
  for (const [key, id] of ids) {
    const source = Object.hasOwn(seed.cards, key) ? seed.cards[key] : undefined;
    if (!source) continue;
    const texts = Object.fromEntries(
      ['line', 'intro', 'role'].flatMap((field) => (source.texts[field] ? [[field, { ...source.texts[field], from: -1 }]] : [])),
    );
    const lists: CardState['lists'] = Object.fromEntries(
      Object.entries(source.lists).map(([field, facts]) => [
        field,
        facts
          .filter(({ until }) => until === undefined)
          .map(({ text, era, origin, cause, eraLabel, seen }) => ({
            text,
            from: -1,
            era,
            origin,
            cause,
            eraLabel,
            seen,
          })),
      ]),
    );
    if (source.death && !lists.deathHistory?.length) {
      lists.deathHistory = [{ text: `Death recorded by Book ${seed.volume.position}`, from: -1, era: 'present' }];
    }
    const unit = identity.carryFrom[id];
    const opening = seedOpenings.get(unit) ?? new Map<number, CardState>();
    seedOpenings.set(unit, opening);
    opening.set(id, {
      texts,
      lists,
      tier: source.tier,
      appearances: Math.min(3, source.appearances),
      seenPresent: true,
      carried: true,
    });
  }
  const relevant = seed.events.flatMap((event) => {
    const who = event.who.flatMap((key) => (ids.has(key) ? [ids.get(key)!] : []));
    const where = event.where === undefined ? null : (ids.get(event.where) ?? null);
    return who.length || where !== null ? [{ event, who, where }] : [];
  });
  const keyOf = (book: number, id: number) => `${book}/${id}`;
  const numbers = new Map(relevant.map(({ event }, index) => [keyOf(event.origin.book, event.id), index - relevant.length]));
  const seedEvents: CardEvent[] = relevant.map(({ event, who, where }, index) => {
    const replaces = event.replaces === undefined ? undefined : numbers.get(keyOf(event.origin.book, event.replaces));
    return {
      n: index - relevant.length,
      originalId: event.id,
      unit: Math.max(...who.map((id) => identity.carryFrom[id]), where === null ? -1 : identity.carryFrom[where]),
      who,
      where,
      text: event.text,
      quote: null,
      weight: event.weight,
      era: event.era,
      origin: event.origin,
      ...(event.claim && { claim: event.claim }),
      ...(event.followed && { followed: event.followed }),
      ...(replaces !== undefined && { replaces }),
    };
  });
  return { seedOpenings, seedEvents };
}
