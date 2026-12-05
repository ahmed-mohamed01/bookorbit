import { AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { linesUnits } from '../../story-guides/pipeline/lines-step';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import { cardTimeline } from './card/card-step';
import { mergePlusNames } from './plus-merge';
import { namesResults } from '../../story-guides/pipeline/step-context';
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

  it('keeps every chapter prefix identical as answers and skips are added to the runner maps', () => {
    const fixture = fiction([['a '.repeat(90)], ['b '.repeat(30)], ['a'], ['b']]);
    const base = fakeStepContext(fixture);
    const all = new Map<string, unknown>([
      ['c1', { note: 'Children inland.' }],
      ['c2', later],
      ['c4', { strand: 'B' }],
    ]);
    const answers = new Map<string, unknown>();
    const skipped = new Map<string, 'too-long'>();
    const ctx = { ...base, results: (step: string) => (step === 'strands' ? answers : base.results(step)), skipped: () => skipped };
    const timeline = strandTimeline();
    const full = timeline({ ...ctx, results: (step) => (step === 'strands' ? all : base.results(step)) })!;
    let previous = timeline(ctx);
    expect(previous).toBeUndefined();
    for (const { number } of fixture.text.book.chapters) {
      const id = `c${number}`;
      if (all.has(id)) answers.set(id, all.get(id));
      else skipped.set(id, 'too-long');
      const prefix = timeline(ctx)!;
      expect(prefix).not.toBe(previous);
      expect(timeline(ctx)).toBe(prefix);
      expect([...prefix.chapters].slice(0, number)).toEqual([...full.chapters].slice(0, number));
      previous = prefix;
    }
  });

  it.each([false, true])('matches a fresh replay for every generated prefix (out of order: %s)', (outOfOrder) => {
    const count = 60;
    const fixture = fiction(Array.from({ length: count }, (_, i) => [`Maren waits. ${'Word '.repeat((i * 13) % 29)}`]));
    const { book: text } = fixture.text;
    const base = fakeStepContext(fixture);
    const merge = mergePlusNames(text.passages, namesResults(base));
    const answers = new Map<string, unknown>();
    const skipped = new Map<string, 'too-long'>();
    const ctx = {
      ...base,
      results: (step: string) => (step === 'strands' ? answers : step === 'merge' ? new Map([['book', merge]]) : base.results(step)),
      skipped: () => skipped,
    };
    const timeline = strandTimeline();
    const chapters = text.chapters.map(({ number }) => number);
    if (outOfOrder) [chapters[1], chapters[2]] = [chapters[2], chapters[1]];
    for (const number of chapters) {
      const id = `c${number}`;
      if (number % 7 === 0) skipped.set(id, 'too-long');
      else if (number < 4) answers.set(id, { ...later, label: `Era ${number}` });
      else answers.set(id, { strand: ['A', 'B', 'C', 'unclear'][number % 4], setting: `Place ${number}` });

      expect(timeline(ctx)).toStrictEqual(strandTimeline()(ctx));
    }
  });

  it('replays a same-size answer replacement', () => {
    const fixture = fiction([['Maren waits.'], ['Maren returns.']]);
    const answers = { c1: { note: 'At home.' }, c2: { strand: 'A', setting: 'Harbour' } };
    const ctx = fakeStepContext({ ...fixture, strands: answers });
    const timeline = strandTimeline();
    const stale = timeline(ctx)!;
    expect(stale.chapters.get(2)?.setting).toBe('Harbour');

    answers.c2 = { strand: 'A', setting: 'Market' };
    const updated = timeline(ctx)!;
    expect(updated).not.toEqual(stale);
    expect(updated.chapters.get(2)?.setting).toBe('Market');
  });

  it('invalidates the settled prefix when skips are removed or moved', () => {
    const fixture = fiction([['Maren waits.'], ['Maren leaves.'], ['Maren returns.']]);
    const skipped = new Map<string, 'too-long'>([
      ['c2', 'too-long'],
      ['c3', 'too-long'],
    ]);
    const ctx = { ...fakeStepContext({ ...fixture, strands: { c1: { note: 'At home.' } } }), skipped: () => skipped };
    const timeline = strandTimeline();
    const settled = timeline(ctx);

    skipped.delete('c3');
    const shortened = timeline(ctx);
    expect(shortened).not.toBe(settled);
    expect(shortened).toStrictEqual(strandTimeline()(ctx));

    skipped.delete('c2');
    skipped.set('c3', 'too-long');
    expect(timeline(ctx)).not.toBe(shortened);
    expect(timeline(ctx)).toStrictEqual(strandTimeline()(ctx));
  });

  it('re-checks labels when the merge result is replaced', () => {
    const fixture = fiction([['Maren keeps watch.'], ['Elric arrives.']], {}, { c1p1: [['Maren']], c2p1: [['Elric']] });
    const { passages } = fixture.text.book;
    const names = namesResults(fakeStepContext(fixture));
    const merge = { book: mergePlusNames(passages, new Map([['c1p1', names.get('c1p1')!]])) };
    const ctx = fakeStepContext({ ...fixture, merge, strands: { c1: { note: 'A watch.', label: 'Elric on Watch' } } });
    const timeline = strandTimeline();
    expect(timeline(ctx)?.chapters.get(1)?.labels?.A).toBe('Elric on Watch');

    merge.book = mergePlusNames(passages, names);
    expect(timeline(ctx)?.chapters.get(1)?.labels?.A).toBeUndefined();
  });

  it('reads the growing timeline for 1,000 chapters in under two seconds', () => {
    const count = 1000;
    const fixture = fiction(Array.from({ length: count }, () => ['Maren waits.']));
    const base = fakeStepContext(fixture);
    const merge = mergePlusNames(fixture.text.book.passages, namesResults(base));
    const answers = new Map<string, unknown>();
    const ctx = {
      ...base,
      results: (step: string) => (step === 'strands' ? answers : step === 'merge' ? new Map([['book', merge]]) : base.results(step)),
    };
    const read = strandTimeline();
    const start = performance.now();
    for (let number = 1; number <= count; number++) {
      answers.set(`c${number}`, { strand: 'A', label: 'At the harbour' });
      read(ctx);
    }
    expect(performance.now() - start).toBeLessThan(2000);
    expect(read(ctx)?.chapters.size).toBe(count);
  });

  it('checks strand labels against the first part of a split chapter', () => {
    const results = fiction(
      [['Maren keeps watch.', 'Elric takes over.']],
      { 1: [1, 1] },
      {
        c1p1: [['Maren']],
        c1p2: [['Elric']],
      },
    );
    const text = results.text.book;
    const merge = mergePlusNames(text.passages, namesResults(fakeStepContext(results)));
    const c1 = { note: 'A watch at the harbour.' };
    const chaptersFor = (label: string) => {
      const ctx = fakeStepContext({ ...results, merge: { book: merge }, strands: { c1: { ...c1, label } } });
      return cardTimeline(linesUnits(text), strandTimeline()(ctx))!;
    };
    expect(chaptersFor('Elric on Watch').every(({ labels }) => !labels?.A)).toBe(true);
    expect(chaptersFor('Maren on Watch').map(({ labels }) => labels?.A)).toEqual(['Maren on Watch', 'Maren on Watch']);
  });

  it('joins a same-period point of view to its neighbour and dates only years-apart strands', () => {
    const results = fiction([['a '.repeat(30)], ['b '.repeat(90)], ['c '.repeat(90)], ['d '.repeat(90)], ['e'], ['f']]);
    const strands = {
      c1: { note: 'An adult soldier at the wall.' },
      c2: { strand: 'new', gap: 'same_period', than: 'A', note: 'Another soldier elsewhere.' },
      c3: { strand: 'new', gap: 'years_before', than: 'A', note: 'The soldier as a child.' },
      c4: { strand: 'new', gap: 'years_after', than: 'A', note: 'The soldier long afterwards.' },
      c5: { strand: 'new', gap: 'same_period', than: 'B', note: 'A classmate of the child.' },
      c6: { strand: 'new', than: 'A', note: 'No gap given.' },
    };
    const timeline = strandTimeline()(fakeStepContext({ ...results, strands }))!;
    expect(timeline.strands.map(({ id, note }) => [id, note])).toEqual([
      ['B', 'The soldier as a child.'],
      ['A', 'An adult soldier at the wall.'],
      ['C', 'The soldier long afterwards.'],
    ]);
    expect([...timeline.chapters.values()]).toMatchObject([
      { strand: 'A', main: 'A', earlier: [] },
      { strand: 'A', main: 'A', earlier: [] },
      { strand: 'B', main: 'A', earlier: ['B'] },
      { strand: 'C', main: 'C', earlier: ['B', 'A'] },
      { strand: 'B', main: 'C', earlier: ['B', 'A'] },
      { strand: 'C', main: 'C', earlier: ['B', 'A'] },
    ]);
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
    expect(await step.run(ctx, { id: 'c2' })).toEqual({ strand: 'A' });
    const placement = ctx.requests[1];
    expect(placement.schema?.properties).toMatchObject({ gap: { enum: ['same_period', 'years_before', 'years_after'] } });
    expect(placement.schema?.properties).not.toHaveProperty('when');
    expect(placement.system).toContain('a new point of view, place or group of people in the same period is not a new\n  strand');
    expect(await step.run(ctx, { id: 'c13' })).toEqual({ strand: 'A' });
    const request = ctx.requests[2];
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
