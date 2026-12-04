import { seriesSeen } from './series-marks';
import { causeGuard, recordedEventText, seriesEventWindow } from './series-prompts';
import { RECORDED_EVENTS_LIMIT, RECORDED_MAJOR_EVENTS_LIMIT } from '../card/card-fields';
import { peoplePrompt } from '../card/people-prompt';
import { worldPrompt } from '../card/world-prompts';
import { cardRowPrompt } from '../card/card-step';
import { CardReplay, applyCardChange, guardCards, type CardRow, type CardState } from '../card/card-state';
import { eventReference, guardEvents, type CardEvent } from '../card/card-events';

const row: CardRow = { id: 0, kind: 'character', tier: 'full', name: 'Tavi Mora' };
const mark = { book: 2, chapter: 'ch. 1', at: { s: 0, end: true as const } };
const names = { later: [], hidden: new Set<string>() };
const card: CardState = {
  tier: 'full',
  appearances: 3,
  seenPresent: true,
  texts: {},
  lists: {
    looks: [{ text: 'Rope scar on left palm', from: -1, era: 'present', origin: mark }],
    nature: [{ text: 'Distrusts city officials', from: -1, era: 'present', origin: mark }],
    skills: [{ text: 'Weaving: novice', from: -1, era: 'present', origin: mark }],
  },
};
const event: CardEvent = { n: -1, unit: -1, who: [0], where: null, text: 'A rope burned her palm.', quote: null, weight: 3, era: 'present' };

it('starts replay with carried facts and never mutates the seed', () => {
  const seedOpenings = new Map([[0, new Map([[0, card]])]]);
  const replay = new CardReplay(undefined, { kinds: ['character'], marks: new Map(), seedOpenings, seedEvents: [event] });
  const before = replay.before(0, []);
  expect(before.cards.get(0)?.lists.looks[0]).toMatchObject({ from: -1, origin: mark });
  expect(before.events).toEqual([event]);
});

it('ends a carried keyed skill and changed trait in the current book, preserving history', () => {
  const cards = new Map([[0, structuredClone(card)]]);
  const [change] = guardCards([row], [{ id: 0, gone: ['N1'], skills: ['Weaving: master'] }], cards, 'present', names, new Set(), {});
  applyCardChange(cards, change, 3, 'present');
  expect(cards.get(0)?.lists.skills).toMatchObject([{ until: 3, origin: mark }, { from: 3 }]);
  expect(cards.get(0)?.lists.nature).toMatchObject([{ until: 3, origin: mark }]);
});

it('records a restated trait as reinforcement without another fact', () => {
  const cards = new Map([[0, structuredClone(card)]]);
  const [change] = guardCards(
    [row],
    [{ id: 0, reinforces: ['N1', 'N99'], nature: ['Distrusts city officials'] }],
    cards,
    'present',
    names,
    new Set(),
    {},
  );
  applyCardChange(cards, change, 3, 'present');
  expect(cards.get(0)?.lists.nature).toMatchObject([{ origin: mark, seen: { count: 1, units: [3] } }]);
});

const identityFact = 'Reincarnated from a human navigator';

it('accepts up to three twelve-word identity facts and guards them like nature', () => {
  const twelve = 'Belongs to a line of constructs forged beneath the frozen northern sea';
  const thirteen = 'Once served as the secret heir of the old throne beneath the mountains';
  const cards = new Map<number, CardState>();
  const dropped = {};
  const [change] = guardCards(
    [row],
    [{ id: 0, identity: [identityFact, identityFact, thirteen, twelve, 'Banished heir', 'Born in exile'] }],
    cards,
    'present',
    names,
    new Set(),
    dropped,
  );
  expect.soft(change.add?.map(({ text }) => text)).toEqual([identityFact, twelve, 'Banished heir']);
  expect(dropped).toEqual({ 'duplicate-fact': 1, 'too-long': 1, full: 1 });
});

it('keeps carried identity through omissions, reinforces it, and only ends it with a shown gone tag', () => {
  const facts = [identityFact, 'Banished heir', 'Born in exile'];
  const cards = new Map([
    [
      0,
      {
        ...card,
        lists: { identity: facts.map((text) => ({ text, from: -1, era: 'present' as const, origin: mark })) },
      },
    ],
  ]);
  const dropped = {};
  const apply = (answer: Record<string, unknown>, unit: number) => {
    const [change] = guardCards([row], [{ id: 0, ...answer }], cards, 'present', names, new Set(), dropped);
    applyCardChange(cards, change, unit, 'present');
    return change;
  };
  const { add, reinforces } = apply({ identity: [identityFact, 'A living construct'], reinforces: ['I3'], gone: ['I4'] }, 1);
  expect.soft(add).toMatchObject([{ text: 'A living construct' }]);
  expect.soft(reinforces).toEqual([{ field: 'identity', index: 0 }]);
  expect.soft(dropped).toEqual({ 'invalid-gone': 1, 'duplicate-fact': 1 });
  expect.soft(cards.get(0)?.lists.identity.every(({ until }) => until === undefined)).toBe(true);
  const prompt = cardRowPrompt(row, cards, false);
  expect.soft(prompt).toContain('A living construct');
  const tag = prompt.match(/(I\d+) Reincarnated from a human navigator/)![1];
  apply({ gone: [tag] }, 2);
  expect(cards.get(0)?.lists.identity).toMatchObject([
    { text: identityFact, until: 2, origin: mark, seen: { count: 1, units: [1] } },
    { text: facts[1] },
    { text: facts[2] },
    { text: 'A living construct', from: 1 },
  ]);
});

it('keeps identity off brief, world and earlier-strand answers', () => {
  const rows: CardRow[] = [
    { ...row, tier: 'brief' },
    { ...row, id: 1, kind: 'place' },
  ];
  const presentDrops = {};
  const earlierDrops = {};
  const answer = (id: number) => ({ id, identity: [identityFact] });
  const present = guardCards(rows, [answer(0), answer(1)], new Map(), 'present', names, new Set(), presentDrops);
  const earlier = guardCards([row], [answer(0)], new Map(), 'earlier', names, new Set(), earlierDrops);
  expect.soft(present.every(({ add }) => !add)).toBe(true);
  expect.soft(presentDrops).toEqual({ 'tier-or-field': 2 });
  expect.soft(earlier[0].add).toBeUndefined();
  expect(earlierDrops).toEqual({ era: 1 });
});

it.each([undefined, mark])('restates a live identity fact in past tense on death (origin %j)', (origin) => {
  const cards = new Map([
    [
      0,
      {
        ...card,
        lists: { identity: [{ text: 'Is the exiled heir', from: origin ? -1 : 0, era: 'present' as const, ...(origin && { origin }) }] },
      },
    ],
  ]);
  const [change] = guardCards(
    [row],
    [{ id: 0, died: true, restate: [{ tag: 'I1', text: 'Was the exiled heir' }] }],
    cards,
    'present',
    names,
    new Set(),
    {},
  );
  applyCardChange(cards, change, 1, 'present');
  expect(cards.get(0)?.lists.identity).toMatchObject([{ until: 1 }, { text: 'Was the exiled heir', from: 1, ...(origin && { origin }) }]);
});

it('keeps the cause of an identity fact when restating it in the past tense', () => {
  const cause = { book: 2, id: 1, text: event.text };
  const facts = [{ text: 'Is the exiled heir', from: -1, era: 'present' as const, origin: mark, cause }];
  const cards = new Map([[0, { ...card, lists: { identity: facts } }]]);
  const [change] = guardCards(
    [row],
    [{ id: 0, died: true, restate: [{ tag: 'I1', text: 'Was the exiled heir' }] }],
    cards,
    'present',
    names,
    new Set(),
    {},
  );
  expect(change.add).toMatchObject([{ text: 'Was the exiled heir', cause }]);
});

it('numbers the carried identity before the current-book identity in the prompt', () => {
  const state: CardState = {
    ...card,
    lists: {
      identity: [
        { text: identityFact, from: -1, era: 'present', origin: mark },
        { text: 'Banished heir', from: 0, era: 'present' },
      ],
    },
  };
  expect(cardRowPrompt(row, new Map([[0, state]]), false, undefined, true)).toContain(
    'identity: I1 Reincarnated from a human navigator [carried]; I2 Banished heir',
  );
});

it('allows follows only for shown events with a shared participant and rejects seeded replacements', () => {
  const allowed = new Map([
    [0, 'character'],
    [1, 'character'],
  ] as const);
  const raw = { who: [0], weight: 3, text: 'Tavi bandaged the injury.' };
  const guard = (answer: unknown, shown = [{ ...event, promptId: 'P1' }]) =>
    guardEvents([answer], allowed, [event], shown, [], 0, 'present', names, {});
  expect(guard({ ...raw, follows: 'P1' })).toMatchObject([{ n: 1, followed: eventReference(event) }]);
  expect(guard({ ...raw, who: [1], follows: 'P1' })[0]).not.toHaveProperty('followed');
  expect(guard({ ...raw, follows: 'P1' }, [])[0]).not.toHaveProperty('followed');
  expect(guard({ ...raw, replaces: -1 })).toEqual([]);
});

it('accepts a deliberate null follows and drops an invalid link without dropping the event', () => {
  const allowed = new Map([[0, 'character']] as const);
  const raw = { who: [0], weight: 2, text: 'Tavi bandaged the injury.' };
  const check = (follows: number | null, expectedDrops: Record<string, number>) => {
    const dropped = {};
    const accepted = guardEvents([{ ...raw, follows }], allowed, [event], [event], [], 0, 'present', names, dropped);
    expect.soft(accepted).toMatchObject([{ text: raw.text }]);
    expect.soft(accepted[0]).not.toHaveProperty('followed');
    expect.soft(dropped).toEqual(expectedDrops);
  };
  check(null, {});
  check(-99, { 'invalid-follows': 1 });
});

it('requires a nullable follows in series and preserves the exact standalone event schema', () => {
  const standalone = {
    type: 'object',
    additionalProperties: false,
    properties: {
      text: { type: 'string' },
      who: { type: 'array', items: { type: 'integer' } },
      where: { type: 'integer' },
      quote: { type: 'string' },
      weight: { type: 'integer', enum: [2, 3] },
      claim: { type: 'boolean' },
      past: { type: 'boolean' },
      replaces: { type: 'integer' },
    },
    required: ['text', 'who', 'weight'],
  };
  expect.soft(peoplePrompt('', 'present', true).schema).toHaveProperty('properties.events.items', standalone);
  const series = peoplePrompt('', 'present', true, false, true).schema;
  expect(series).toMatchObject({
    properties: {
      events: {
        items: {
          properties: { follows: { type: ['string', 'null'], pattern: '^(E|P)[1-9][0-9]*$' } },
          required: [...standalone.required, 'follows'],
        },
      },
    },
  });
});

it.each(['identity', 'looks', 'nature'])('requires both text and a nullable because on series %s items', (field) => {
  expect(peoplePrompt('', 'present', false, false, true).schema).toHaveProperty(`properties.people.items.properties.${field}.items`, {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' }, because: { type: ['string', 'null'], pattern: '^(E[1-9][0-9]*|P[1-9][0-9]*|new [1-9][0-9]*)$' } },
    required: ['text', 'because'],
  });
});

it('keeps standalone people lists and series bonds and skills string-only', () => {
  const stringList = { type: 'array', items: { type: 'string' } };
  const lists = { bonds: stringList, skills: stringList };
  expect(peoplePrompt('', 'present', true).schema).toMatchObject({
    properties: { people: { items: { properties: { ...lists, identity: stringList, looks: stringList, nature: stringList } } } },
  });
  expect(peoplePrompt('', 'present', true, false, true).schema).toMatchObject({
    properties: { people: { items: { properties: lists } } },
  });
});

it.each([
  ['a null cause', { text: identityFact, because: null }, [event]],
  ['another participant', { text: identityFact, because: 'P1' }, [{ ...event, promptId: 'P1', who: [1] }]],
  ['an unshown event', { text: identityFact, because: 'P1' }, [{ ...event, promptId: 'P2' }]],
  ['a plain string', identityFact, [event]],
] as const)('keeps an identity fact without a cause for %s', (_case, item, recorded) => {
  const [change] = guardCards(
    [row],
    [{ id: row.id, identity: [item] }],
    new Map(),
    'present',
    names,
    new Set(),
    {},
    undefined,
    causeGuard(recorded, (id) => id),
  );
  expect(change.add).toEqual([{ field: 'identity', text: identityFact, era: 'present' }]);
});

it('uses routed who and where from this unit ahead of newer events with more request-row overlap', () => {
  const seed = (n: number, who: number[], where: number | null): CardEvent => ({ ...event, n, who, where, weight: 2 });
  const history = [seed(-8, [0, 12], 13), seed(-7, [0, 14], 15), ...Array.from({ length: 6 }, (_, i) => seed(i - 6, [0, 1], null))];
  const rows = [row, { ...row, id: 1 }];
  const choose = (group: number, place: number) =>
    seriesEventWindow(history, new Set([0, 1, group, place]), rows, new Map(), false, (id) => (id >= 10 ? id - 10 : id));
  const quay = choose(2, 3).map(({ n }) => n);
  const mill = choose(4, 5).map(({ n }) => n);
  expect.soft(quay).toEqual([-8, -1, -2, -3, -4]);
  expect.soft(mill).toEqual([-7, -1, -2, -3, -4]);
  expect(quay).not.toEqual(mill);
});

const localEvents: CardEvent[] = Array.from({ length: 30 }, (_, i) => ({
  ...event,
  n: i + 1,
  unit: i,
  weight: i % 2 ? 2 : 3,
}));

it('reserves earlier-book events after thirty current events and returns unused slots to the current book', () => {
  const seeded: CardEvent[] = Array.from({ length: 12 }, (_, i) => ({ ...event, n: i - 12, weight: i % 2 ? 2 : 3 }));
  const select = (seed: CardEvent[]) => seriesEventWindow([...seed, ...localEvents], new Set([0]), [row], new Map(), false);
  const shown = select(seeded);
  expect.soft(shown.filter(({ n }) => n < 0)).toHaveLength(5);
  expect.soft(shown.filter(({ n, weight }) => n < 0 && weight === 3)).toHaveLength(2);
  expect.soft(shown.filter(({ weight }) => weight === 3)).toHaveLength(RECORDED_MAJOR_EVENTS_LIMIT);
  expect.soft(shown).toHaveLength(RECORDED_EVENTS_LIMIT);
  expect(select(seeded.slice(-1)).filter(({ n }) => n > 0)).toHaveLength(RECORDED_EVENTS_LIMIT - 1);
});

it('ranks earlier events by named overlap, visible causes, open thread ends, then recency', () => {
  const state = structuredClone(card);
  state.lists.looks[0].cause = { book: 2, id: 1, text: event.text };
  const seed = (n: number, who: number[], extra: Partial<CardEvent> = {}): CardEvent => ({ ...event, n, who, weight: 2, ...extra });
  const parent = seed(-8, [0, 1, 2], { originalId: 2, origin: mark });
  const seeded = [
    seed(-9, [0, 1], { originalId: 1, origin: mark }),
    parent,
    seed(-7, [0, 1], { originalId: 3, origin: mark, followed: { book: 2, id: 2, text: event.text } }),
    seed(-6, [0, 1, 2]),
    seed(-5, [0, 1]),
    seed(-4, [0, 1]),
    seed(-3, [0]),
    seed(-2, [0, 1], { followed: { book: 2, id: 3, text: event.text } }),
    seed(-1, [0]),
  ];
  const rows = [row, { ...row, id: 1 }, { ...row, id: 2 }];
  const shown = seriesEventWindow([...seeded, ...localEvents], new Set([0, 1, 2]), rows, new Map([[0, state]]), false);
  expect(shown.filter(({ n }) => n < 0).map(({ n }) => n)).toEqual([-6, -8, -9, -2, -4]);
});

it('asks for follows on continuations and a because decision on each new looks, nature or identity fact', () => {
  const request = peoplePrompt('', 'present', true, false, true);
  expect.soft(request.system).toContain('For follows, null is the usual answer');
  expect.soft(request.system).toContain('directly continues a listed event');
  expect.soft(request.system).toContain('Sharing a person or place is not enough. List order means nothing.');
  expect.soft(request.system).not.toContain('leave follows out');
  expect.soft(request.system).toMatch(/For each new looks, nature or identity fact, check Recorded events and Earlier books/);
  expect.soft(request.system).toContain('The cause is often an event in this same chapter.');
  expect.soft(request.system).toContain('"because":"new 1"');
  expect.soft(request.system).toContain('Use null for a fact simply shown');
  const peopleOnly = peoplePrompt('', 'present', false, false, true).system;
  expect.soft(peopleOnly).toContain('a changed body from an evolution or a ritual');
  expect(peopleOnly).not.toContain('"new 1"');
});

it('uses string-only world fact schemas and keeps causal instructions out of world prompts', () => {
  const request = worldPrompt(['place', 'object'], '', false, true);
  expect.soft(request.system).not.toContain('because');
  expect.soft(request.schema).toMatchObject({
    properties: { cards: { items: { properties: { looks: { type: 'array', items: { type: 'string' } } } } } },
  });
  expect(JSON.stringify(request.schema ?? {})).not.toContain('because');
});

it('keeps full row and event windows equal in size after 2 and 24 volumes', () => {
  const fixture = (volumes: number) => {
    const count = volumes * 10;
    const bookAt = (index: number) => (index < 10 ? 1 : 25 - volumes + Math.floor(index / 10));
    const state = structuredClone(card);
    state.carried = true;
    state.texts.line = { text: 'Tavi Mora is a sailor.', from: -1, origin: { ...mark, book: 1 } };
    state.lists.nature = Array.from({ length: count }, (_, i) => ({
      text: 'A recurring observation',
      from: -1,
      era: 'present',
      origin: { ...mark, book: bookAt(i) },
    }));
    state.lists.identity = state.lists.nature.map((fact) => ({ ...fact, text: identityFact }));
    const history: CardEvent[] = Array.from({ length: count }, (_, i) => ({
      ...event,
      n: i - count,
      origin: { ...mark, book: bookAt(i) },
      weight: i % 2 ? (2 as const) : (3 as const),
    }));
    history[0].originalId = 1;
    history[1].where = 1;
    state.lists.looks[0].cause = { book: 1, id: 1, text: event.text };
    const cards = new Map([[0, state]]);
    const events = seriesEventWindow([...history, ...localEvents], new Set([0, 1]), [row], cards, false);
    expect.soft(events[0]).toMatchObject({ promptId: 'P1', where: 1 });
    expect.soft(events[1]).toMatchObject({ promptId: 'P2', originalId: 1 });
    expect.soft(events.filter(({ n }) => n < 0)).toHaveLength(5);
    expect.soft(events.filter(({ n }) => n > 0)).toHaveLength(10);
    const prompt = cardRowPrompt(row, cards, false, undefined, true);
    expect.soft(prompt.match(/I[1-3] Reincarnated from a human navigator \[carried\]/g) ?? []).toHaveLength(3);
    const request = peoplePrompt(`${prompt}\n\n${recordedEventText(events)}`, 'present', true, false, true);
    expect.soft(request.system).toContain('"because":"new 1"');
    return [request.system.length, request.user.length, JSON.stringify(request.schema).length];
  };
  expect(fixture(24)).toEqual(fixture(2));
});

it('shows six eligible nature facts and preserves provenance when the sixth is retired and restated', () => {
  const state = structuredClone(card);
  state.lists.nature.push(
    ...Array.from({ length: 5 }, (_, index) => ({
      text: `Other observation ${index}`,
      from: -1,
      era: 'present' as const,
      origin: { ...mark, book: 3 },
    })),
  );
  const cards = new Map([[0, state]]);
  const prompt = cardRowPrompt(row, cards, false);
  expect(prompt).toContain('N6 Distrusts city officials [carried]');
  for (let index = 0; index < 5; index++) expect(prompt).toContain(`N${index + 1} Other observation ${4 - index} [carried]`);
  const dropped: Record<string, number> = {};
  const [change] = guardCards(
    [row],
    [{ id: 0, gone: ['N6'], reinforces: ['N6'], nature: ['Distrusts city officials', 'Calm in emergencies'] }],
    cards,
    'present',
    names,
    new Set(),
    dropped,
  );
  applyCardChange(cards, change, 3, 'present');
  expect(dropped).toEqual({ 'invalid-reinforces': 1 });
  expect(change.retire).toEqual([{ field: 'nature', index: 0 }]);
  const facts = cards.get(0)?.lists.nature;
  expect(facts).toHaveLength(8);
  expect(facts?.[0]).toMatchObject({ ...card.lists.nature[0], until: 3 });
  expect(facts?.slice(6)).toMatchObject([
    { text: 'Distrusts city officials', from: 3, origin: mark },
    { text: 'Calm in emergencies', from: 3 },
  ]);
});

it('reinforces a paraphrased same-key bond without ending the carried fact', () => {
  const old = { text: 'Mara: trusts her to lead the royal guard', from: -1, era: 'present' as const, origin: mark };
  const cards = new Map([[0, { ...card, lists: { bonds: [old] } }]]);
  const [change] = guardCards([row], [{ id: 0, bonds: ['Mara: trusts her to lead the royal guards'] }], cards, 'present', names, new Set(), {});
  applyCardChange(cards, change, 3, 'present');
  expect(cards.get(0)?.lists.bonds).toEqual([{ ...old, seen: { count: 1, units: [3] } }]);
});

it('keeps a repeat occurrence that follows a seeded event and still rejects a local duplicate', () => {
  const allowed = new Map([[0, 'character']] as const);
  const answer = { who: [0], weight: 3, text: event.text, follows: 'P1' };
  const shown = [{ ...event, promptId: 'P1' }];
  const accepted = guardEvents([answer], allowed, [event], shown, [], 0, 'present', names, {});
  expect(accepted).toMatchObject([{ n: 1, followed: eventReference(event) }]);
  expect(guardEvents([answer], allowed, [event, ...accepted], shown, [], 1, 'present', names, {})).toEqual([]);
});

it('keeps the newest twenty dated marks in the current volume and retains the earlier summary', () => {
  const cards = new Map([[0, structuredClone(card)]]);
  const fact = cards.get(0)!.lists.looks[0];
  const previous = { count: 4, first: mark, latest: [mark] };
  fact.seen = { count: 0, units: [], previous };
  for (let unit = 0; unit < 23; unit++) {
    applyCardChange(cards, { id: 0, tier: 'full', reinforces: [{ field: 'looks', index: 0 }] }, unit, 'present');
  }
  const seen = seriesSeen(fact, mark, (s) => ({ book: 3, chapter: String(s + 1), at: { s, end: true } }));
  expect(seen).toMatchObject(previous);
  expect(seen?.current?.map(({ at }) => at.s)).toEqual(Array.from({ length: 20 }, (_, index) => index + 3));
  expect(fact.seen.count).toBe(23);
});

it.each([false, true])('drops an overlapping size as a duplicate while reinforcing a restatement (carried %s)', (carried) => {
  const state = structuredClone(card);
  state.lists.looks = [
    { text: 'Round body the size of a tennis ball', from: carried ? -1 : 0, era: 'present', ...(carried && { origin: mark }) },
    ...(carried ? Array.from({ length: 5 }, (_, index) => ({ text: `Other detail ${index}`, from: index, era: 'present' as const })) : []),
  ];
  const cards = new Map([[0, state]]);
  const answer = (text: string) => guardCards([row], [{ id: 0, looks: [text] }], cards, 'present', names, new Set(), {})[0];
  expect.soft(answer('Round body the size of a tennis ball').reinforces).toEqual([{ field: 'looks', index: 0 }]);
  const overlapping = answer('Round body the size of a softball');
  expect(overlapping.retire).toBeUndefined();
  expect(overlapping.add).toBeUndefined();
  expect(overlapping.reinforces).toBeUndefined();
});

it('rotates hidden carried facts into usable gone tags while the current facts fill the window', () => {
  const state = structuredClone(card);
  const carried = Array.from({ length: 8 }, (_, i) => ({ text: `Carried detail ${i}`, from: -1, era: 'present' as const, origin: mark }));
  state.lists.looks = [...carried, ...Array.from({ length: 5 }, (_, i) => ({ text: `Current detail ${i}`, from: i, era: 'present' as const }))];
  const cards = new Map([[0, state]]);
  const seen = new Set<string>();
  for (let unit = 5; unit < 13; unit++) {
    const prompt = cardRowPrompt(row, cards, false, undefined, true);
    const looks = prompt.split('\n').find((line) => line.startsWith('looks: '))!;
    expect.soft(looks.split('; ')).toHaveLength(5);
    for (const [, tag, text] of looks.matchAll(/(L\d+) (Carried detail \d+) \[carried\]/g)) {
      seen.add(text);
      const [change] = guardCards([row], [{ id: 0, gone: [tag] }], cards, 'present', names, new Set(), {});
      expect.soft(change.retire).toEqual([{ field: 'looks', index: carried.findIndex((fact) => fact.text === text) }]);
    }
    applyCardChange(cards, { id: 0, tier: 'full', appeared: true }, unit, 'present');
  }
  expect(seen.size).toBe(carried.length);
});

it('uses the exact earlier-book token and refuses numeric aliases and replacements', () => {
  const shown = seriesEventWindow([event], new Set([0]), [row], new Map(), false);
  expect.soft(recordedEventText(shown)).toContain('P1 (earlier book)');
  const allowed = new Map([
    [0, 'character'],
    [1, 'character'],
  ] as const);
  const answer = { text: 'Tavi bandaged the injury.', who: [0], weight: 3 };
  const guard = (fields: Record<string, unknown>) => guardEvents([{ ...answer, ...fields }], allowed, [event], shown, [], 0, 'present', names, {});
  expect.soft(guard({ follows: 'P1' })[0]).toMatchObject({ followed: eventReference(event) });
  for (const follows of [1, -1, -10, 'p1', 'P01']) expect.soft(guard({ follows })[0]).not.toHaveProperty('followed');
  expect.soft(guard({ follows: 'P1', who: [1] })[0]).not.toHaveProperty('followed');
  expect(guard({ replaces: 'P1' })).toEqual([]);
});

it('models an earlier-book continuation and same-answer cause in a worked series answer', () => {
  const { system = '' } = peoplePrompt('', 'present', true, false, true);
  const worked = system.split('\n').find((line) => line.startsWith('{"events"') && line.includes('"follows":"P2"'));
  expect.soft(system).not.toContain('"follows":"P1"');
  expect.soft(system).toMatch(/Earlier books:\nP1 .*\nP2 .*\nP3 /);
  expect.soft(worked ?? '').toContain('"follows":null');
  expect.soft(worked ?? '').toContain('"because":"new 1"');
  expect.soft(system).toContain('when rank, class or form changes');
  expect.soft(system).toContain('When this book gives a new value for the same aspect');
  expect(system).not.toContain('End a carried fact only when this book shows the change.');
});

it('keeps additional keyed skills and replaces even a hidden key in a standalone book', () => {
  const state = structuredClone(card);
  state.lists = { skills: Array.from({ length: 12 }, (_, i) => ({ text: `Craft ${i}: novice`, from: i, era: 'present' })) };
  const cards = new Map([[0, state]]);
  const apply = (skills: string[], unit: number) => {
    const [change] = guardCards([row], [{ id: 0, skills }], cards, 'present', names, new Set(), {});
    applyCardChange(cards, change, unit, 'present');
  };
  apply(['Medicine: expert', 'Surveying: expert'], 12);
  const prompt = cardRowPrompt(row, cards, false);
  expect
    .soft(
      prompt
        .split('\n')
        .find((line) => line.startsWith('skills: '))
        ?.split('; '),
    )
    .toHaveLength(12);
  expect.soft(prompt).not.toContain('Craft 0: novice');
  apply(['Craft 0: master'], 13);
  expect.soft(state.lists.skills.filter(({ until }) => until === undefined)).toHaveLength(14);
  expect(state.lists.skills[0].until).toBe(13);
});
