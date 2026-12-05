import { AiJobFailure } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { fakeStepContext, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import { nonCharacterCardsStep } from './non-character-cards';
import { strandsStep } from './strands';
import { STRANDS_IDLE_MS, waitForStrands } from './strands-gate';

const prepareCards = nonCharacterCardsStep().prepare!;

function fixture(mode: 'fiction' | 'nonfiction' = 'fiction') {
  const ctx = fakeStepContext({ text: { book: { ...syntheticText([['One.'], ['Two.']]), mode } } });
  const results = new Map<string, unknown>();
  const skipped = new Map<string, 'too-long'>();
  const controller = new AbortController();
  return {
    ctx: {
      ...ctx,
      results: (step: string) => (step === 'strands' ? results : ctx.results(step)),
      skipped: (step: string) => (step === 'strands' ? skipped : ctx.skipped(step)),
      signal: controller.signal,
    },
    results,
    skipped,
    controller,
  };
}

describe('strands readiness', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens a split profiles chapter on its result and waits for all cards chapters, including skips', async () => {
    const { ctx, results, skipped } = fixture();
    const profiles = vi.fn();
    const cards = vi.fn();
    const profileWait = waitForStrands(ctx, { id: 'c1p2' }).then(profiles);
    const cardsWait = prepareCards(ctx).then(cards);
    await vi.advanceTimersByTimeAsync(100);
    expect(profiles).not.toHaveBeenCalled();
    expect(cards).not.toHaveBeenCalled();
    results.set('c1', {});
    await vi.advanceTimersByTimeAsync(100);
    expect(profiles).toHaveBeenCalledOnce();
    expect(cards).not.toHaveBeenCalled();
    results.set('c3', {});
    await vi.advanceTimersByTimeAsync(100);
    expect(cards).not.toHaveBeenCalled();
    skipped.set('c2', 'too-long');
    await vi.advanceTimersByTimeAsync(100);
    await expect(Promise.all([profileWait, cardsWait, waitForStrands(ctx, { id: 'c2' })])).resolves.toEqual([undefined, undefined, undefined]);
    expect(cards).toHaveBeenCalledOnce();
  });

  it('opens nonfiction immediately', async () => {
    const { ctx } = fixture('nonfiction');
    await expect(Promise.all([prepareCards(ctx), waitForStrands(ctx, { id: 'c1' })])).resolves.toEqual([undefined, undefined]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a pending wait on abort', async () => {
    const { ctx, controller } = fixture();
    const rejected = expect(prepareCards(ctx)).rejects.toEqual(new AiJobFailure('error', 'Strands wait aborted'));
    controller.abort();
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
  });

  it('rejects a pending wait when strands throws, only for that run', async () => {
    const { ctx } = fixture();
    const rejected = expect(prepareCards(ctx)).rejects.toEqual(new AiJobFailure('error', 'Strands step failed'));
    const error = new Error('fake provider failure');
    await expect(strandsStep().run({ ...ctx, complete: () => Promise.reject(error) }, { id: 'c1' })).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    const other = fixture();
    other.results.set('c1', {});
    other.results.set('c2', {});
    await expect(prepareCards(other.ctx)).resolves.toBeUndefined();
  });

  it('lets the runner publish a skippable strands error', async () => {
    const { ctx, skipped } = fixture();
    const error = new AiError('too-long', 'fake output limit');
    await expect(strandsStep().run({ ...ctx, complete: () => Promise.reject(error) }, { id: 'c1' })).rejects.toBe(error);
    skipped.set('c1', 'too-long');
    await expect(waitForStrands(ctx, { id: 'c1' })).resolves.toBeUndefined();
  });

  it('waits past 20 minutes for an in-flight chapter', async () => {
    const { ctx, results } = fixture();
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof ctx.complete>>>();
    const run = strandsStep().run({ ...ctx, complete: () => reply.promise }, { id: 'c1' });
    const settled = vi.fn();
    const wait = waitForStrands(ctx, { id: 'c1' });
    void wait.then(settled, settled);

    await vi.advanceTimersByTimeAsync(25 * 60 * 1000);
    expect(settled).not.toHaveBeenCalled();

    reply.resolve({ text: '{"note":"One","label":"Early"}', usage: { input: 0, output: 0 }, finish: 'stop', model: 'test-model' });
    results.set('c1', await run);
    await vi.advanceTimersByTimeAsync(100);
    await expect(wait).resolves.toBeUndefined();
  });

  it('fails after two idle minutes', async () => {
    const { ctx } = fixture();
    const settled = vi.fn();
    const wait = prepareCards(ctx).catch(settled);
    await vi.advanceTimersByTimeAsync(STRANDS_IDLE_MS - 100);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await wait;
    expect(settled).toHaveBeenCalledWith(new AiJobFailure('error', 'Strands step stalled for 2 minutes'));
  });

  it('starts the idle clock when a request ends without a published answer', async () => {
    const { ctx } = fixture();
    const complete = Promise.withResolvers<Awaited<ReturnType<typeof ctx.complete>>>();
    const run = strandsStep().run({ ...ctx, complete: () => complete.promise }, { id: 'c1' });
    const settled = vi.fn();
    const wait = prepareCards(ctx).catch(settled);
    await vi.advanceTimersByTimeAsync(STRANDS_IDLE_MS * 2);
    complete.resolve({ text: '{"note":"One","label":"Early"}', usage: { input: 0, output: 0 }, finish: 'stop', model: 'test-model' });
    await run;
    await vi.advanceTimersByTimeAsync(STRANDS_IDLE_MS - 100);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await wait;
    expect(settled).toHaveBeenCalledWith(new AiJobFailure('error', 'Strands step stalled for 2 minutes'));
  });

  it('continues waiting while answers or skips arrive within two minutes', async () => {
    const { ctx, results, skipped } = fixture();
    const settled = vi.fn();
    const wait = prepareCards(ctx);
    void wait.then(settled, settled);

    await vi.advanceTimersByTimeAsync(STRANDS_IDLE_MS - 100);
    results.set('c1', {});
    await vi.advanceTimersByTimeAsync(STRANDS_IDLE_MS - 100);
    expect(settled).not.toHaveBeenCalled();

    skipped.set('c2', 'too-long');
    await vi.advanceTimersByTimeAsync(100);
    await expect(wait).resolves.toBeUndefined();
  });
});
