import { setImmediate } from 'node:timers/promises';
import type { AiStep } from '../../ai-jobs/ai-feature';
import { defaultAnswer } from '../../ai-jobs/testing/fake-ai-feature';
import { createRunnerHarness } from '../../ai-jobs/testing/in-memory-ai-jobs';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview } from './plus-review';
import type { ClosingState } from './series/series-state';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function step(id: string, run: AiStep['run']): AiStep {
  return { id, run, version: 1, slot: null, dependsOn: [], sequential: true, fingerprint: (_ctx, unit) => unit.id, units: () => [{ id: 'one' }] };
}

function follower(id: string, run: AiStep['run']): AiStep {
  return { ...step(id, run), alongside: true };
}

describe('alongside steps', () => {
  it('starts all three sequential chains before any unit finishes', async () => {
    const h = createRunnerHarness();
    const gate = deferred<void>();
    const started: string[] = [];
    const run: AiStep['run'] = async (ctx) => {
      started.push(ctx.step);
      await gate.promise;
      return ctx.step;
    };
    h.feature.steps = [step('profiles', run), follower('summaries', run), follower('cards', run)];
    const outcome = h.run(h.job());
    try {
      await setImmediate();
      expect(started).toEqual(['profiles', 'summaries', 'cards']);
      expect(h.saves).toHaveLength(0);
    } finally {
      gate.resolve();
      await outcome;
    }
    expect(await outcome).toMatchObject({ kind: 'completed' });
  });

  it('starts each unflagged step after the previous one finishes', async () => {
    const h = createRunnerHarness();
    const order: string[] = [];
    const run: AiStep['run'] = async (ctx) => {
      order.push(`start ${ctx.step}`);
      await setImmediate();
      order.push(`finish ${ctx.step}`);
      return ctx.step;
    };
    h.feature.steps = [step('first', run), step('second', run), step('third', run)];
    expect(await h.run(h.job())).toMatchObject({ kind: 'completed' });
    expect(order).toEqual(['start first', 'finish first', 'start second', 'finish second', 'start third', 'finish third']);
  });

  it('reports a follower failure after the leader settles', async () => {
    const h = createRunnerHarness();
    const leader = deferred<void>();
    const summary = deferred<void>();
    const summaryFailed = vi.fn();
    h.feature.steps = [
      step('profiles', () => leader.promise.then(() => 'profile')),
      follower('summaries', async () => {
        await summary.promise;
        summaryFailed();
        throw new Error('summary failed');
      }),
      follower('cards', () => Promise.reject(new Error('card failed'))),
    ];
    const settled = vi.fn();
    const outcome = h.run(h.job()).then(settled);
    try {
      await setImmediate();
      summary.resolve();
      await setImmediate();
      expect(summaryFailed).toHaveBeenCalledOnce();
      expect(settled).not.toHaveBeenCalled();
    } finally {
      summary.resolve();
      leader.resolve();
      await outcome;
    }
    expect(h.saves).toContainEqual(expect.objectContaining({ step: 'profiles' }));
    expect(settled).toHaveBeenCalledWith({ kind: 'failed', reason: 'error', step: 'summaries', detail: 'summary failed' });
  });

  it('runs closing only after all three chains have finished', async () => {
    const h = createRunnerHarness();
    const leader = deferred<string>();
    const world = deferred<string>();
    const closing = vi.fn((ctx: Parameters<AiStep['run']>[0]) =>
      Promise.resolve(['profiles', 'summaries', 'cards'].map((id) => ctx.results(id).get('one'))),
    );
    h.feature.steps = [
      step('profiles', () => leader.promise),
      follower('summaries', () => Promise.resolve('summary')),
      follower('cards', () => world.promise),
      step('closing', closing),
    ];
    const outcome = h.run(h.job());
    try {
      await setImmediate();
      expect(h.saves.map(({ step: id }) => id)).toEqual(['summaries']);
      expect(closing).not.toHaveBeenCalled();
      leader.resolve('person');
      await setImmediate();
      expect(closing).not.toHaveBeenCalled();
    } finally {
      leader.resolve('person');
      world.resolve('place');
      await outcome;
    }
    expect(await outcome).toMatchObject({ kind: 'completed' });
    expect(h.saves.at(-1)).toMatchObject({ step: 'closing', value: { result: ['person', 'summary', 'place'] } });
  });

  it('lets a follower read its own earlier units while the leader is still running', async () => {
    const h = createRunnerHarness();
    const leader = deferred<void>();
    h.feature.steps = [
      step('profiles', () => leader.promise.then(() => 'profile')),
      {
        ...follower('summaries', (ctx, unit) => Promise.resolve(unit.id === 'one' ? 'first' : ctx.results(ctx.step).get('one'))),
        units: () => [{ id: 'one' }, { id: 'two' }],
      },
    ];
    const outcome = h.run(h.job());
    try {
      await setImmediate();
      expect(h.saves).toContainEqual(expect.objectContaining({ step: 'summaries', unit: 'two', value: { outcome: 'ok', result: 'first' } }));
    } finally {
      leader.resolve();
      await outcome;
    }
    expect(await outcome).toMatchObject({ kind: 'completed' });
  });

  it.each([true, false])('flags only the Plus followers with cards=%s', (cards) => {
    const { steps } = createPlusStoryGuidePipeline({ read: vi.fn() }, { cards });
    expect(steps.filter(({ alongside }) => alongside).map(({ id }) => id)).toEqual(cards ? ['summaries', 'cards'] : ['summaries']);
    expect(steps.slice(steps.findIndex(({ id }) => id === 'profiles')).map(({ id }) => id)).toEqual(
      cards ? ['profiles', 'summaries', 'cards', 'closing'] : ['profiles', 'summaries', 'closing'],
    );
  });

  it('reuses every Plus chain unit from a serial seeded cut run', async () => {
    const h = createRunnerHarness();
    const seed: ClosingState = {
      v: 1,
      volume: { seriesId: 1, position: 1, index: '1', role: 'main', prev: null },
      lineage: ['first-volume'],
      ledger: [],
      cards: {
        maren: {
          tier: 'full',
          texts: { line: { from: 0, text: 'A river pilot.' } },
          lists: {},
          appearances: 3,
          seenPresent: true,
        },
      },
      events: [],
    };
    const { subject } = fakeStepContext({}, undefined, {
      seed,
      volume: { ...seed.volume, position: 2, index: '2', prev: 'first-volume' },
    });
    const text = syntheticText([['Maren waits at Salt Quay.', 'Maren checks the tide.'], ['Maren leaves Salt Quay.']]);
    const names = syntheticNames(text, {
      c1p1: [['Maren'], ['Salt Quay', [], 'place', 'A sheltered harbour']],
      c1p2: [['Maren']],
      c2p1: [['Maren'], ['Salt Quay', [], 'place', 'A sheltered harbour']],
    });
    const merge = mergePlusNames(text.passages, names);
    const review = applyPlusReview([], merge, text);
    const maren = merge.entities.find(({ name }) => name === 'Maren')!.id;
    const inputs = [
      ['text', new Map([['book', text]])],
      ['names', names],
      ['merge', new Map([['book', merge]])],
      ['review', new Map([['cast', review]])],
      ['series', new Map([['book', { keys: { [maren]: 'maren' }, joins: [], carryFrom: { [maren]: 0 } }]])],
    ] as const;
    const prior = inputs.map(([id, units]) => ({
      ...step(id, (_ctx, unit) => Promise.resolve(units.get(unit.id))),
      units: () => [...units.keys()].map((unit) => ({ id: unit })),
    }));
    const pipeline = createPlusStoryGuidePipeline({ read: vi.fn() }, { throughSection: 1 });
    const chains = pipeline.steps
      .filter(({ id }) => ['profiles', 'summaries', 'cards'].includes(id))
      .map((item): AiStep => ({
        ...item,
        units: (ctx) => item.units({ ...ctx, subject }),
        fingerprint: (ctx, unit) => item.fingerprint({ ...ctx, subject }, unit),
        run: (ctx, unit) => item.run({ ...ctx, subject }, unit),
      }));
    h.featureState.pipeline = pipeline.name;
    h.feature.assemble = ({ format, coverage }) => Promise.resolve({ format, coverage, names: [], summary: '' });
    h.client.handler = (request) => ({
      ...defaultAnswer(request),
      text: JSON.stringify({ people: [], events: [], cards: [], summary: 'Maren waits for a boat at the harbour.' }),
    });
    const job = h.job();
    h.feature.steps = [...prior, ...chains.map((item) => ({ ...item, alongside: undefined }))];
    expect(await h.run(job)).toMatchObject({ kind: 'completed' });
    expect(h.client.calls.some(({ user }) => user.includes('A river pilot.'))).toBe(true);

    h.feature.steps = [...prior, ...chains];
    h.events.length = 0;
    h.client.calls.length = 0;
    expect(await h.run(job)).toMatchObject({ kind: 'completed' });
    for (const id of ['profiles', 'summaries', 'cards']) {
      expect(h.events).toContainEqual({ code: 'step_finished', step: id, data: { units: 2, reused: 2, skipped: 0, coverage: 1 } });
    }
    expect(h.client.calls).toHaveLength(0);
  });
});
