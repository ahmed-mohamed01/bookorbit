import { guardEvents, type CardEvent } from './card-events';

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

  expect(accepted).toMatchObject([{ text: first.text, follows: -1, followed: { id: 5 } }, { text: second.text }]);
  expect(accepted[1]).not.toHaveProperty('follows');
  expect(accepted[1]).not.toHaveProperty('followed');
  expect(dropped).toEqual({ 'repeat-follows': 1 });
});

it('counts links from same-unit history by event reference and allows them again in the next unit', () => {
  const accepted = guardEvents([first], allowed, [earlier], [earlier], [], 0, 'present', names, {});
  const recorded = [{ ...earlier, n: -2, promptId: 'P2' }];
  const history = [earlier, ...accepted];
  const dropped = {};
  const reply = [{ ...second, follows: 'P2' }];
  const sameUnit = guardEvents(reply, allowed, history, recorded, [], 0, 'present', names, dropped);

  expect(sameUnit).toMatchObject([{ text: second.text }]);
  expect(sameUnit[0]).not.toHaveProperty('follows');
  expect(sameUnit[0]).not.toHaveProperty('followed');
  expect(dropped).toEqual({ 'repeat-follows': 1 });
  expect(guardEvents(reply, allowed, history, recorded, [], 1, 'present', names, {})).toMatchObject([
    { text: second.text, follows: -2, followed: { id: 5 } },
  ]);
});
