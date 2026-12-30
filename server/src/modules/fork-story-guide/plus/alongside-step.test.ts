import { setImmediate } from 'node:timers/promises';
import type { AiStep } from '../../ai-jobs/ai-feature';
import { AiJobFailure } from '../../ai-jobs/ai-feature';
import { AiOutsideHours } from '../../ai-jobs/ai-job-runner.service';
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

  it('runs unflagged steps without preparation in their original order', async () => {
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

  it('awaits step preparation before enumerating and fingerprinting units with a fresh context', async () => {
    const h = createRunnerHarness();
    const gate = deferred<void>();
    const prepare = vi.fn<NonNullable<AiStep['prepare']>>(() => gate.promise);
    const units = vi.fn<AiStep['units']>(() => [{ id: 'one' }]);
    const fingerprint = vi.fn<AiStep['fingerprint']>((_ctx, unit) => unit.id);
    h.feature.steps = [{ ...step('work', (_ctx, unit) => Promise.resolve(unit.id)), prepare, units, fingerprint }];

    const outcome = h.run(h.job());
    try {
      await setImmediate();
      expect(prepare).toHaveBeenCalledOnce();
      expect(units).not.toHaveBeenCalled();
      expect(fingerprint).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await outcome;
    }
    expect(await outcome).toMatchObject({ kind: 'completed' });
    expect(units).toHaveBeenCalledOnce();
    expect(fingerprint).toHaveBeenCalledOnce();
    expect(units.mock.calls[0][0]).not.toBe(prepare.mock.calls[0][0]);
    expect(fingerprint.mock.calls[0][0]).not.toBe(prepare.mock.calls[0][0]);
    expect(h.saves).toContainEqual(expect.objectContaining({ step: 'work', unit: 'one' }));
  });

  it('awaits readiness before fingerprinting and reading each sequential cache hit', async () => {
    const h = createRunnerHarness();
    const job = h.job();
    const run = vi.fn<AiStep['run']>((_ctx, { id }) => Promise.resolve(id));
    const fingerprint = vi.fn<AiStep['fingerprint']>((_ctx, { id }) => id);
    const work: AiStep = { ...step('work', run), units: () => [{ id: 'one' }, { id: 'two' }], fingerprint };
    h.feature.steps = [work];
    expect(await h.run(job)).toMatchObject({ kind: 'completed' });
    expect(run).toHaveBeenCalledTimes(2);
    fingerprint.mockClear();
    run.mockClear();

    const first = deferred<void>();
    const second = deferred<void>();
    work.ready = vi.fn((ctx, unit) => {
      expect([...ctx.results('work').keys()]).toEqual(unit.id === 'one' ? [] : ['one']);
      return unit.id === 'one' ? first.promise : second.promise;
    });
    const outcome = h.run(job);
    try {
      await setImmediate();
      expect(work.ready).toHaveBeenCalledTimes(1);
      expect(fingerprint).not.toHaveBeenCalled();
      first.resolve();
      await setImmediate();
      expect(work.ready).toHaveBeenCalledTimes(2);
      expect(fingerprint.mock.calls.map(([, unit]) => unit.id)).toEqual(['one']);
    } finally {
      first.resolve();
      second.resolve();
      await outcome;
    }
    expect(await outcome).toMatchObject({ kind: 'completed' });
    expect(fingerprint.mock.calls.map(([, unit]) => unit.id)).toEqual(['one', 'two']);
    expect(run).not.toHaveBeenCalled();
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

  it('waits for the allowed hours when they end in the leader, whatever its followers make of that', async () => {
    const h = createRunnerHarness();
    h.feature.steps = [
      step('strands', () => Promise.reject(new AiOutsideHours())),
      follower('profiles', () => Promise.reject(new AiJobFailure('error', 'Strands step failed'))),
    ];
    expect(await h.run(h.job())).toEqual({ kind: 'outside-hours' });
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
    const { steps, name } = createPlusStoryGuidePipeline({ read: vi.fn() }, { cards });
    expect(name).toBe(cards ? 'x1.w4d4ag4785F424572.ca30.p28' : 'x1.w4d4ag4785F424572.p28');
    expect(steps.filter(({ alongside }) => alongside).map(({ id }) => id)).toEqual(
      cards ? ['profiles', 'summaries', 'cards'] : ['profiles', 'summaries'],
    );
    expect(steps.slice(steps.findIndex(({ id }) => id === 'strands')).map(({ id }) => id)).toEqual(
      cards ? ['strands', 'profiles', 'summaries', 'cards', 'openings', 'closing'] : ['strands', 'profiles', 'summaries', 'openings', 'closing'],
    );
    expect(steps.find(({ id }) => id === 'closing')?.dependsOn).toContain('strands');
  });

  it('fingerprints profile parts with strand results and skips through their chapter', () => {
    const text = syntheticText([['Maren waits at Salt Quay.', 'Maren checks the tide.'], ['Maren leaves Salt Quay.']], { 1: [1, 1] });
    const names = syntheticNames(text, { c1p1: [['Maren']], c1p2: [['Maren']], c2p1: [['Maren']] });
    const merge = mergePlusNames(text.passages, names);
    const review = applyPlusReview([], merge, text);
    const pipeline = createPlusStoryGuidePipeline({ read: vi.fn() });
    const profiles = pipeline.steps.find(({ id }) => id === 'profiles')!;
    const fingerprint = (first: number, second: number, skip?: string) => {
      const ctx = fakeStepContext({
        text: { book: text },
        names: Object.fromEntries(names),
        merge: { book: merge },
        review: { cast: review },
        strands: { c1: { note: 'The fleet.', unused: first }, c2: { strand: 'A', unused: second } },
      });
      return profiles.fingerprint({ ...ctx, skipped: () => new Map(skip ? [[skip, 'too-long']] : []) }, { id: 'c1p2' });
    };
    expect(fingerprint(1, 2)).toBe(fingerprint(1, 3));
    expect(fingerprint(1, 2)).toBe(fingerprint(1, 2, 'c3'));
    expect(fingerprint(1, 2)).not.toBe(fingerprint(2, 2));
    expect(fingerprint(1, 2)).not.toBe(fingerprint(1, 2, 'c1'));
  });

  it('matches the serial seeded cut run while profiles overlap strands and cards', async () => {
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
    const text = syntheticText([['Maren waits at Salt Quay.', 'Maren checks the tide.'], ['Maren climbs to the watchtower and watches the water.']]);
    const names = syntheticNames(text, {
      c1p1: [['Maren'], ['Salt Quay', [], 'place', 'A sheltered harbour']],
      c1p2: [['Maren']],
      c2p1: [['Maren']],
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
      .filter(({ id }) => ['strands', 'profiles', 'summaries', 'cards'].includes(id))
      .map((item): AiStep => ({
        ...item,
        prepare: item.prepare && ((ctx) => item.prepare!({ ...ctx, subject })),
        units: (ctx) => item.units({ ...ctx, subject }),
        ready: item.ready && ((ctx, unit) => item.ready!({ ...ctx, subject }, unit)),
        fingerprint: (ctx, unit) => item.fingerprint({ ...ctx, subject }, unit),
        run: (ctx, unit) => item.run({ ...ctx, subject }, unit),
      }));
    h.featureState.pipeline = pipeline.name;
    h.feature.assemble = ({ format, coverage }) => Promise.resolve({ format, coverage, names: [], summary: '' });
    const releaseStrands = deferred<void>();
    const releaseProfiles = deferred<void>();
    let overlap = false;
    const peopleStarted = vi.fn();
    h.client.handler = async (request) => {
      const { system = '' } = request;
      if (system.startsWith('You place one chapter') && overlap) await releaseStrands.promise;
      if (system.startsWith('You keep reference cards for people')) {
        peopleStarted();
        if (overlap && peopleStarted.mock.calls.length === 2) await releaseProfiles.promise;
      }
      const answer = system.startsWith('Write a note of at most 30 words')
        ? { note: 'The fleet.', setting: 'Salt Quay' }
        : system.startsWith('You place one chapter')
          ? { strand: 'new', gap: 'years_after', than: 'A', note: 'On watch.', label: 'Watch duty' }
          : {
              people: [{ id: maren, note: 'Maren checks the tide.' }],
              events: [],
              cards: [],
              summary: 'Maren waits for a boat at the harbour.',
            };
      return { ...defaultAnswer(request), text: JSON.stringify(answer) };
    };
    const requests = (kind: 'people' | 'entries') =>
      h.client.calls
        .filter(({ system }) => system?.startsWith(`You keep reference cards for ${kind}`))
        .map((request) => ({ ...request, signal: undefined, beforeSend: undefined }));
    const saved = (id: string) => h.saves.filter(({ step }) => step === id);
    const job = h.job();
    h.feature.steps = [...prior, ...chains.map((item) => ({ ...item, alongside: undefined, prepare: undefined, ready: undefined }))];
    expect(await h.run(job)).toMatchObject({ kind: 'completed' });
    const people = requests('people');
    const world = requests('entries');
    const profiles = saved('profiles');
    const cards = saved('cards');
    expect(people).toHaveLength(2);
    expect(people[0]).toMatchObject({ user: expect.stringContaining('A river pilot.'), maxOutputTokens: 8096 });
    expect(world).toHaveLength(2);
    expect(world[1]).toMatchObject({ user: expect.stringContaining('Salt Quay'), maxOutputTokens: 10096 });
    expect(cards.map(({ unit }) => unit)).toEqual(['c1', 'c2']);

    h.feature.steps = [...prior, ...chains];
    h.cache.clear();
    h.saves.length = 0;
    h.client.calls.length = 0;
    peopleStarted.mockClear();
    overlap = true;
    const outcome = h.run(job);
    try {
      await vi.waitFor(() => expect(peopleStarted).toHaveBeenCalledOnce());
      expect(saved('strands').map(({ unit }) => unit)).toEqual(['c1']);
      expect(requests('entries')).toHaveLength(0);
      releaseStrands.resolve();
      await vi.waitFor(() => expect(saved('cards')).toHaveLength(2));
      expect(saved('strands').map(({ unit }) => unit)).toEqual(['c1', 'c2']);
      expect(saved('profiles')).toHaveLength(1);
    } finally {
      releaseStrands.resolve();
      releaseProfiles.resolve();
      await outcome;
    }
    expect(await outcome).toMatchObject({ kind: 'completed' });
    expect(requests('people')).toEqual(people);
    expect(requests('entries')).toEqual(world);
    expect(saved('profiles')).toEqual(profiles);
    expect(saved('cards')).toEqual(cards);

    h.events.length = 0;
    h.client.calls.length = 0;
    expect(await h.run(job)).toMatchObject({ kind: 'completed' });
    for (const id of ['profiles', 'summaries', 'cards']) {
      expect(h.events).toContainEqual({ code: 'step_finished', step: id, data: { units: 2, reused: 2, skipped: 0, coverage: 1 } });
    }
    expect(h.client.calls).toHaveLength(0);
  });
});
