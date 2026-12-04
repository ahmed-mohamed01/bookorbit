import { seriesEventWindow } from '../series/series-prompts';
import { seedReplay } from '../series/series-replay';
import type { ClosingState } from '../series/series-state';
import { causeTarget, eventReference, eventReferenceKey, guardEvents, recordedEvents, type CardEvent } from './card-events';

const earlier: CardEvent = {
  n: -1,
  unit: -1,
  originalId: 5,
  promptId: 'P1',
  text: 'Nera promises to keep the lantern lit.',
  who: [6],
  where: null,
  quote: null,
  weight: 3,
  era: 'present',
};
const allowed = new Map([[6, 'character']] as const);
const names = { later: [], visible: [] };
const first = { text: 'The lantern bursts and scars Nera.', who: [6], weight: 3, follows: 'P1' };
const second = { text: 'Nera discovers her brother is alive.', who: [6], weight: 2, follows: 'P1' };

it('keeps both events but only one link to an earlier event in the same unit', () => {
  const dropped = {};
  const accepted = guardEvents([first, second], allowed, [earlier], [earlier], [], 0, 'present', names, dropped);

  expect(accepted).toMatchObject([{ text: first.text, followed: { id: 5 } }, { text: second.text }]);
  expect(accepted[0]).not.toHaveProperty('follows');
  expect(accepted[1]).not.toHaveProperty('followed');
  expect(dropped).toEqual({ 'repeat-follows': 1 });
});

it('allows a link already used by a seed event with the same unit index', () => {
  const seed = { ...earlier, n: -2, unit: 0, followed: eventReference(earlier) };
  const dropped = {};
  expect(guardEvents([second], allowed, [seed, earlier], [earlier], [], 0, 'present', names, dropped)).toMatchObject([
    { text: second.text, followed: { id: 5 } },
  ]);
  expect(dropped).toEqual({});
});

it('resolves both E7 and 7 as current-book event 7', () => {
  const current = { ...earlier, n: 7, originalId: 7, promptId: undefined };
  for (const follows of ['E7', 7]) {
    const dropped = {};
    const events = guardEvents([{ ...first, follows }], allowed, [earlier, current], [current], [], 1, 'present', names, dropped);
    expect.soft(events[0].followed).toEqual(eventReference(current));
    expect.soft(dropped).toEqual({});
  }
});

it('distinguishes an unknown earlier label from a known event with different participants', () => {
  const recorded = Array.from({ length: 5 }, (_, i) => ({ ...earlier, n: -i - 1, promptId: `P${i + 1}`, who: [9] }));
  const dropped = {};
  const events = guardEvents([{ ...first, follows: 'P60' }, second], allowed, recorded, recorded, [], 0, 'present', names, dropped);
  expect(events).toHaveLength(2);
  expect(events.every(({ followed }) => !followed)).toBe(true);
  expect(dropped).toEqual({ 'unknown-follows': 1, 'invalid-follows': 1 });
});

it('hides an earlier event after a current-book follower unless a visible fact cites it', () => {
  const followed = eventReference(earlier);
  const current: CardEvent = { ...earlier, n: 7, text: first.text, followed };
  const ids = new Set([6]);
  expect(recordedEvents([earlier, current], ids, new Set())).toEqual([current]);
  expect(recordedEvents([earlier, current], ids, new Set([eventReferenceKey(followed)]))).toEqual([earlier, current]);
  const replacement = { ...current, n: 8, replaces: 7, followed: undefined };
  expect(recordedEvents([earlier, current, replacement], ids, new Set())).toEqual([earlier, replacement]);
});

it('requires a non-claim cause to name the owner or route its first participant to the owner', () => {
  const route = (id: number) => (id === 10 ? 6 : id);
  const unrelated: CardEvent = { ...earlier, n: 7, who: [1, 2, 6], text: 'Lanera breaks the lantern.' };
  const named = { ...unrelated, text: 'The lantern burns Nera’s cheek.' };
  const primary = { ...unrelated, who: [10, 2] };
  const claim = { ...named, claim: true as const };
  const target = (event: CardEvent) => causeTarget('new 2', [], 6, ['Nera Vale', 'Nera'], route, new Map([['new 2', event]]));
  expect(target(unrelated)).toBeUndefined();
  expect(target(named)).toBe(named);
  expect(target(primary)).toBe(primary);
  expect(target(claim)).toBeUndefined();
});

it('requires a replayed event to name its cause owner when only a secondary participant matches', () => {
  const anthony = 6;
  const seed: ClosingState = {
    v: 1,
    lineage: [],
    volume: { seriesId: 1, index: '1', position: 1, role: 'main', prev: null },
    ledger: [],
    cards: {},
    events: [
      {
        id: 1,
        who: ['Vibrant', 'Anthony'],
        text: 'Vibrant shatters the lantern.',
        weight: 3,
        era: 'present',
        origin: { book: 1, chapter: 'The Crossing', at: { s: 0, end: true } },
      },
    ],
  };
  const identity = { keys: { [anthony]: 'Anthony' }, ledger: [], joins: [], carryFrom: { [anthony]: 0 } };
  const shown = () => {
    const { seedEvents } = seedReplay(seed, identity, [anthony]);
    return seriesEventWindow(seedEvents ?? [], new Set([anthony]), [], new Map(), false);
  };
  const target = (events: CardEvent[]) => causeTarget('P1', events, anthony, ['Anthony'], (id) => id);

  const unnamed = shown();
  expect(unnamed).toMatchObject([{ who: [anthony], promptId: 'P1' }]);
  expect.soft(target(unnamed)).toBeUndefined();

  seed.events[0].text = 'Vibrant shatters the lantern and burns Anthony.';
  const named = shown();
  expect(target(named)).toBe(named[0]);
});
