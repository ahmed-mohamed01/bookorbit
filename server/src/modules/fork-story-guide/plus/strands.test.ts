import { AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { linesUnits } from '../../story-guides/pipeline/lines-step';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import { cardTimeline } from './card/card-step';
import { strandTimeline, strandsStep } from './strands';

const later = { strand: 'new', when: 'after', than: 'A', note: 'Adults on the coast.' };
const earlier = { ...later, when: 'before' };

function fiction(chapters: string[][], parts?: Record<number, number[]>, entries: Record<string, SyntheticEntry[]> = {}) {
  const text = syntheticText(chapters, parts);
  text.chapters.forEach((chapter) => (chapter.title = `Heading ${chapter.number}`));
  return { text: { book: text }, names: Object.fromEntries(syntheticNames(text, entries)) };
}

describe('Story Guide Plus strands', () => {
  it('switches main at the first part when the later strand reaches 25%, then keeps all chapter parts together', () => {
    const results = fiction([['a '.repeat(90)], ['b '.repeat(15), 'b '.repeat(15)], ['a'], ['b']], { 2: [1, 1] });
    const strandResults = { c1: { note: 'Children inland.' }, c2: later, c3: { strand: 'A' }, c4: { strand: 'B' } };
    const prefix = strandTimeline()(fakeStepContext({ ...results, strands: { ...strandResults, c3: undefined, c4: undefined } }))!;
    const full = strandTimeline()(fakeStepContext({ ...results, strands: strandResults }))!;
    const index = linesUnits(results.text.book);
    expect(cardTimeline(index, full)).toEqual([
      { strand: 'A', main: 'A', earlier: [], rebase: false },
      { strand: 'B', main: 'B', earlier: ['A'], rebase: true },
      { strand: 'B', main: 'B', earlier: ['A'], rebase: false },
      { strand: 'A', main: 'A', earlier: [], rebase: true },
      { strand: 'B', main: 'B', earlier: ['A'], rebase: true },
    ]);
    expect([...prefix.chapters.values()].slice(0, 2)).toEqual([...full.chapters.values()].slice(0, 2));
  });

  it('lifts the earlier label when a thin later frame drops below 25%', () => {
    const results = fiction([['a '.repeat(30)], ['b '.repeat(90)], ['b'], ['a '.repeat(30)]]);
    const strands = { c1: { note: 'A retired pilot.' }, c2: earlier, c3: { strand: 'B' }, c4: { strand: 'A' } };
    const timeline = strandTimeline()(fakeStepContext({ ...results, strands }))!;
    expect([...timeline.chapters.values()]).toMatchObject([
      { strand: 'A', main: 'A', earlier: [] },
      { strand: 'B', main: 'A', earlier: ['B'] },
      { strand: 'B', main: 'B', earlier: [], rebase: true },
      { strand: 'A', main: 'A', earlier: ['B'], rebase: true },
    ]);
  });

  it('uses unique cast affinity for invalid and skipped decisions and uses main on a tie', async () => {
    const coast: SyntheticEntry[] = [['Maren'], ['Tobin'], ['Nessa']];
    const inland: SyntheticEntry[] = [['Ada'], ['Clara'], ['Inez']];
    const results = fiction(
      [['Maren Tobin Nessa'], ['Ada Clara Inez'], ['Maren Tobin Nessa Ada Clara Inez'], ['Ada Clara Inez'], ['Maren Tobin Nessa']],
      {},
      { c1p1: coast, c2p1: inland, c3p1: [...coast, ...inland], c4p1: inland, c5p1: coast },
    );
    // Use a separate replay for the tie so that assigning the tied chapter does not change later affinity.
    const seeded = { c1: { note: 'Adult pilots.' }, c2: earlier };
    const tie = strandTimeline()(fakeStepContext({ ...results, strands: seeded }))!;
    expect(tie.chapters.get(3)?.strand).toBe('A');
    const context = fakeStepContext({ ...results, strands: { ...seeded, c3: { strand: 'B' } } }, () => new AiUnitSkipped('filtered'));
    const skipped = await strandsStep().run(context, { id: 'c5' });
    expect(skipped).toEqual({ strand: 'unclear' });
    expect(context.requests).toHaveLength(1);

    const valid = fiction(
      [['Maren Tobin Nessa'], ['Ada Clara Inez'], ['Ada Clara Inez'], ['Maren Tobin Nessa']],
      {},
      {
        c1p1: coast,
        c2p1: inland,
        c3p1: inland,
        c4p1: coast,
      },
    );
    const replay = strandTimeline()(fakeStepContext({ ...valid, strands: { ...seeded, c3: { strand: 'Z' } } }))!;
    expect(replay.chapters.get(3)?.strand).toBe('B');
    expect(replay.chapters.get(4)?.strand).toBe('A');
  });

  it('shows only the latest twelve titles and current excerpts and asks the first chapter for a note and label', async () => {
    const opening = Array.from({ length: 350 }, (_, i) => `open${i}`).join(' ');
    const closing = Array.from({ length: 120 }, (_, i) => `close${i}`).join(' ');
    const results = fiction([...Array.from({ length: 12 }, () => ['Prior prose.']), [`${opening} OMIT_ME ${closing}`], ['FUTURE_PROSE']]);
    const seeded = {
      c1: { note: 'A child inland.', label: 'Childhood inland' },
      c14: { strand: 'new', when: 'after', than: 'A', note: 'FUTURE_NOTE' },
    };
    const step = strandsStep();
    const ctx = fakeStepContext({ ...results, strands: seeded }, (request) =>
      request.system.startsWith('Write a note') ? JSON.stringify(seeded.c1) : '{"strand":"A"}',
    );
    expect(step.units(ctx)).toHaveLength(14);
    expect(await step.run(ctx, { id: 'c1' })).toEqual(seeded.c1);
    expect(ctx.requests[0].schema?.required).toEqual(['note', 'label']);
    expect(await step.run(ctx, { id: 'c13' })).toEqual({ strand: 'A' });
    const request = ctx.requests[1];
    expect(request).toMatchObject({ effort: 'minimal', maxOutputTokens: 200 });
    expect(request.user.match(/^\d+\. Heading.*$/gm)).toHaveLength(12);
    expect(request.user).toContain('13. Heading 13 -> ?');
    expect(request.user).toContain('2. Heading 2 -> A');
    expect(request.user).toContain(`<opening>\n${opening}\n</opening>\n<closing>\n${closing}\n</closing>`);
    expect(request.user).not.toMatch(/Prior prose|OMIT_ME|FUTURE_|Heading 14/);
    const short = fakeStepContext({ ...results, strands: { c1: seeded.c1 } });
    expect(step.fingerprint(ctx, { id: 'c13' })).toBe(step.fingerprint(short, { id: 'c13' }));
    const nonfiction = fakeStepContext({ text: { book: { ...results.text.book, mode: 'nonfiction' } } });
    expect(step.units(nonfiction)).toEqual([]);
  });
});
