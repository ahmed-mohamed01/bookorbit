import { expect, it } from 'vitest';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import { orderedNamesResults } from './ordered-names';
import { plusMergeStep } from './plus-merge';
import { strandsStep } from './strands';

function contexts(prose: string[][], entries: Record<string, SyntheticEntry[]>, mode: 'fiction' | 'nonfiction' = 'fiction') {
  const text = { ...syntheticText(prose), mode };
  const names = syntheticNames(text, entries);
  return [names, new Map([...names].reverse())].map((map) => {
    const ctx = fakeStepContext({ text: { book: text } }, () => '{"note":"On the road.","label":"A journey"}');
    return { ...ctx, results: (step: string) => (step === 'names' ? map : ctx.results(step)) };
  });
}

it('builds the same strand request for either names completion order', async () => {
  const [forward, reversed] = contexts([['Northgate is quiet.', 'Ashford is busy.']], {
    c1p1: [['Northgate', [], 'place']],
    c1p2: [['Ashford', [], 'place']],
  });
  const unit = { id: 'c1' };
  const first = strandsStep();
  const second = strandsStep();
  await first.run(forward, unit);
  await second.run(reversed, unit);

  expect(forward.requests[0].user).toContain('Places named in this chapter: Northgate, Ashford');
  expect(reversed.requests).toEqual(forward.requests);
  expect(second.fingerprint(reversed, unit)).toBe(first.fingerprint(forward, unit));
});

it('merges the same abbreviation evidence for either names completion order', async () => {
  const [forward, reversed] = contexts(
    [['An early printing says North St.ar.', 'NS (North Star) appears in the next printing.']],
    {
      c1p1: [['North St.ar', [], 'idea']],
      c1p2: [
        ['NS', [], 'idea'],
        ['North Star', [], 'idea'],
      ],
    },
    'nonfiction',
  );
  const step = plusMergeStep();
  const merged = await step.run(forward);
  expect(merged.abbreviations?.map(({ at }) => at.text)).toEqual(['NS (North Star)']);
  expect(await step.run(reversed)).toEqual(merged);
});

it('caches by results map and appends unknown IDs in sorted order', () => {
  const [, reversed] = contexts([['Northgate.', 'Ashford.']], {
    c1p1: [['Northgate']],
    c1p2: [['Ashford']],
  });
  const known = reversed.results('names');
  const result = orderedNamesResults(reversed).get('c1p1');
  const names = new Map([['z', result], ...known, ['a', result]]);
  const ctx = { results: (step: string) => (step === 'names' ? names : reversed.results(step)) };
  const ordered = orderedNamesResults(ctx);
  expect([...ordered.keys()]).toEqual(['c1p1', 'c1p2', 'a', 'z']);
  expect(orderedNamesResults(ctx)).toBe(ordered);
  expect([...names.keys()]).toEqual(['z', 'c1p2', 'c1p1', 'a']);
});
