import { expect, it, vi } from 'vitest';
import { AiJobFailure, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { nameKey, namesConflict } from '../../story-guides/pipeline/name-text';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import { ENGLISH_STORY_LEXICON } from '../../story-guides/pipeline/story-lexicon';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview, familyConflicts, plusReviewStep } from './plus-review';

it('keeps family candidate checks bounded along a chain with no shared surnames', () => {
  const count = 300;
  const names = Array.from({ length: count }, (_, i) => `Person${i}${i % 2 ? ` Surname${i}` : ''}`);
  const text = syntheticText([names.map((name) => `${name} arrived.`)]);
  const entries = Object.fromEntries(text.passages.map(({ id }, i) => [id, [[names[i]]] as SyntheticEntry[]]));
  const merge = mergePlusNames(text.passages, syntheticNames(text, entries), ENGLISH_STORY_LEXICON);
  expect(merge.entities).toHaveLength(count);
  merge.variants = Array.from({ length: count - 1 }, (_, i) => [i, i + 1]);

  const some = Array.prototype.some;
  let checks = 0;
  const spy = vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], ...args: Parameters<typeof some>) {
    checks++;
    return some.apply(this, args);
  });
  const review = (() => {
    try {
      return applyPlusReview([], merge, text);
    } finally {
      spy.mockRestore();
    }
  })();
  expect(review.cast).toHaveLength(1);
  expect(review.cast[0].members).toHaveLength(count);
  expect(checks).toBeLessThan(count * 10);
});

function reviewFixture(chapters: string[][], entries: Record<string, SyntheticEntry[]>) {
  const text = syntheticText(chapters);
  const merge = mergePlusNames(text.passages, syntheticNames(text, entries), ENGLISH_STORY_LEXICON);
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  return { text, merge, id };
}

function reviewContext(reply: Parameters<typeof fakeStepContext>[1]) {
  const names = ['Aster', 'Birch', 'Cedar', 'Daisy', 'Elmwood', 'Fennel'];
  const entries = Object.fromEntries(
    names.map((name, index) => [`c1p${index + 1}`, [[name, [], 'idea', 'A concept in the passage']] as SyntheticEntry[]]),
  );
  const { text, merge } = reviewFixture([names.map((name) => `${name} appeared.`)], entries);
  return fakeStepContext({ text: { book: text }, merge: { book: merge } }, reply, { bookId: 1 });
}

it('caps the review request and leaves the cap out of the fingerprint', async () => {
  const ctx = reviewContext(() => '{"groups":[]}');
  const step = plusReviewStep();
  expect(step.fingerprint(ctx)).toBe('2fb5724e890c27a4ea22b61ba2991a7c0271c9f5c7b0499f2604cada0d872d27');
  await step.run(ctx);
  expect(ctx.requests).toHaveLength(1);
  expect(ctx.requests[0].maxOutputTokens).toBe(8000);
});

it('retries a too-long cast in parallel batches and combines only valid retypes', async () => {
  const idsIn = (request: AiStepRequest) => request.user.split('\n').map((line) => Number(line.split(' | ', 1)[0]));
  const ctx = reviewContext((request, index) => {
    if (!index) return new AiError('too-long');
    const [a, b, c] = idsIn(request);
    return JSON.stringify({
      groups: [{ ids: [a, b], from: 1 }],
      groupIds: index === 1 ? [c, 3] : [0],
      characterIds: index === 1 ? [c, 4] : [c, 1],
    });
  });
  const complete = ctx.complete;
  const firstBatch = Promise.withResolvers<void>();
  const secondBatchStarted = Promise.withResolvers<void>();
  vi.spyOn(ctx, 'complete').mockImplementation(async (request) => {
    const reply = complete(request);
    if (ctx.requests.length === 2) await firstBatch.promise;
    if (ctx.requests.length === 3) secondBatchStarted.resolve();
    return reply;
  });
  const pending = plusReviewStep().run(ctx);
  // Surface a failure on the whole-cast call, even before a second batch can start.
  try {
    await Promise.race([secondBatchStarted.promise, pending]);
  } finally {
    firstBatch.resolve();
  }
  const result = await pending;
  expect(ctx.requests.map(idsIn)).toEqual([
    [0, 1, 2, 3, 4, 5],
    [0, 1, 2],
    [3, 4, 5],
  ]);
  expect(ctx.requests.map(({ maxOutputTokens }) => maxOutputTokens)).toEqual([8000, 8000, 8000]);
  expect(result.groups.map(({ ids }) => ids)).toEqual([
    [0, 1],
    [3, 4],
  ]);
  expect(result.cast).toEqual([
    expect.objectContaining({ id: 0, members: [0, 1] }),
    expect.objectContaining({ id: 2, kind: 'group' }),
    expect.objectContaining({ id: 3, members: [3, 4] }),
    expect.objectContaining({ id: 5, kind: 'character' }),
  ]);
  expect(result.groupIds).toEqual([2]);
  expect(result.characterIds).toEqual([5]);
});

it.each(['timeout', 'provider-down'])('rethrows %s without a fallback', async (code) => {
  const error = new AiError(code);
  const ctx = reviewContext(() => error);
  await expect(plusReviewStep().run(ctx)).rejects.toBe(error);
  expect(ctx.requests.map(({ maxOutputTokens }) => maxOutputTokens)).toEqual([8000]);
});

it('does not fall back if the signal was aborted when the cast failed', async () => {
  const controller = new AbortController();
  const error = new AiError('too-long');
  const ctx = reviewContext(() => {
    controller.abort();
    return error;
  });
  await expect(plusReviewStep().run({ ...ctx, signal: controller.signal })).rejects.toBe(error);
  expect(ctx.requests.map(({ maxOutputTokens }) => maxOutputTokens)).toEqual([8000]);
});

it('propagates a second too-long error from a fallback batch', async () => {
  const error = new AiError('too-long', 'batch was cut short');
  const ctx = reviewContext((_, index) => (index === 0 ? new AiError('too-long') : error));
  await expect(plusReviewStep().run(ctx)).rejects.toBe(error);
  expect(ctx.requests).toHaveLength(3);
});

it('waits for the other fallback batch before propagating the first error', async () => {
  const error = new AiError('provider-down');
  const ctx = reviewContext((_, index) => {
    if (index === 0) return new AiError('too-long');
    return index === 1 ? error : '{"groups":[]}';
  });
  const complete = ctx.complete;
  const deferred = Promise.withResolvers<void>();
  vi.spyOn(ctx, 'complete').mockImplementation(async (request) => {
    if (ctx.requests.length === 2) await deferred.promise;
    return complete(request);
  });
  const settled = vi.fn();
  const pending = plusReviewStep().run(ctx);
  void pending.then(settled, settled);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ctx.requests).toHaveLength(2);
    expect(settled).not.toHaveBeenCalled();
  } finally {
    deferred.resolve();
  }
  await expect(pending).rejects.toBe(error);
});

it('propagates the later batch quota error after the first batch fails with invalid JSON', async () => {
  const quota = new AiError('quota');
  const ctx = reviewContext((_, index) => {
    if (index === 0) return new AiError('too-long');
    return index === 2 ? quota : '{"groups":null}';
  });
  const complete = ctx.complete;
  const firstBatch = Promise.withResolvers<void>();
  let calls = 0;
  vi.spyOn(ctx, 'complete').mockImplementation(async (request) => {
    const reply = complete(request);
    if (++calls === 2) await firstBatch.promise;
    return reply;
  });
  const settled = vi.fn();
  const pending = plusReviewStep().run(ctx);
  void pending.then(settled, settled);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ctx.requests).toHaveLength(3);
    expect(settled).not.toHaveBeenCalled();
  } finally {
    firstBatch.resolve();
  }
  await expect(pending).rejects.toBe(quota);
  expect(ctx.requests).toHaveLength(4);
  expect(ctx.requests[3].user).toBe(ctx.requests[1].user);
});

it('fails the job when the batches also answer with invalid JSON twice', async () => {
  const ctx = reviewContext(() => '{"groups":null}');
  await expect(plusReviewStep().run(ctx)).rejects.toBeInstanceOf(AiJobFailure);
  expect(ctx.requests.map(({ maxOutputTokens }) => maxOutputTokens)).toEqual([8000, 8000, 8000, 8000, 8000, 8000]);
});

it('splits the cast into batches after two invalid replies to the whole cast', async () => {
  const idsIn = (request: AiStepRequest) => request.user.split('\n').map((line) => Number(line.split(' | ', 1)[0]));
  const ctx = reviewContext((request, index) => {
    if (index < 2) return '';
    const [a, b] = idsIn(request);
    return JSON.stringify({ groups: [{ ids: [a, b], from: 1 }], groupIds: [], characterIds: [] });
  });
  const result = await plusReviewStep().run(ctx);
  expect(ctx.requests.map(idsIn)).toEqual([
    [0, 1, 2, 3, 4, 5],
    [0, 1, 2, 3, 4, 5],
    [0, 1, 2],
    [3, 4, 5],
  ]);
  expect(result.groups.map(({ ids }) => ids)).toEqual([
    [0, 1],
    [3, 4],
  ]);
});

function cutShort(output: number, reasoning?: number) {
  const error = new AiError('too-long', 'The reply was cut short even with twice the output allowance');
  error.spent = { input: 30000, output, ...(reasoning !== undefined && { reasoning }) };
  return error;
}

it('stops with a clear failure when the whole-cast reply was cut short while thinking', async () => {
  const ctx = reviewContext(() => cutShort(36288, 36288));
  const failure = await plusReviewStep()
    .run(ctx)
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AiJobFailure);
  expect(failure).toMatchObject({ reason: 'thinking-limit' });
  expect((failure as Error).message).toMatch(/thinking/);
  expect(ctx.requests).toHaveLength(1);
});

it('stops with a clear failure when a fallback batch was cut short while thinking', async () => {
  const ctx = reviewContext((_, index) => {
    if (index === 0) return new AiError('too-long');
    return index === 1 ? cutShort(24192, 23900) : '{"groups":[]}';
  });
  await expect(plusReviewStep().run(ctx)).rejects.toMatchObject({ name: 'AiJobFailure', reason: 'thinking-limit' });
  expect(ctx.requests).toHaveLength(3);
});

it('still splits a cut-short whole-cast reply that reports no reasoning', async () => {
  const ctx = reviewContext((_, index) => (index === 0 ? cutShort(16000) : '{"groups":[]}'));
  await plusReviewStep().run(ctx);
  expect(ctx.requests).toHaveLength(3);
});

it('still splits a cut-short whole-cast reply that was mostly answer', async () => {
  const ctx = reviewContext((_, index) => (index === 0 ? cutShort(16000, 2000) : '{"groups":[]}'));
  await plusReviewStep().run(ctx);
  expect(ctx.requests).toHaveLength(3);
});

it.each([
  ['Ned Stark', 'Eddard Stark', 'Ned', 'Eddard', 'Ned Stark was really Eddard Stark'],
  ['Bob Hale', 'Robert Hale', 'Bob', 'Robert', 'Bob Hale, whose real name was Robert Hale'],
  ['Bill Hale', 'William Hale', 'Bill', 'William', 'Bill Hale and William Hale were one man'],
  ['Jack Hale', 'John Hale', 'Jack', 'John', 'Jack Hale, also known as John Hale'],
])('joins %s and %s at the direct identity reveal', (short, full, shortFirst, fullFirst, reveal) => {
  const { text, merge, id } = reviewFixture(
    [
      [`${short} arrived.`, `${full} stayed away.`],
      [`${short} was ${full}'s neighbor.`, `${reveal}.`],
    ],
    { c1p1: [[short, [shortFirst]]], c1p2: [[full, [fullFirst]]] },
  );
  const ids = [id(short), id(full)];
  const review = applyPlusReview([{ ids, from: 2, modelFrom: 2 }], merge, text);
  expect(review.cast).toHaveLength(1);
  expect(review.joins).toMatchObject([{ chapter: 2, reveal: true, at: { passage: 'c2p2', text: reveal } }]);
});

it('lets a dated alias naming the other endpoint through the family guard', () => {
  const { text, merge, id } = reviewFixture([['Ned Stark arrived.', 'Eddard Stark stayed away.'], ['They called him Ned Stark.']], {
    c1p1: [['Ned Stark', ['Ned']]],
    c1p2: [['Eddard Stark', ['Eddard']]],
  });
  const a = id('Eddard Stark');
  const b = id('Ned Stark');
  const alias = 'Ned Stark';
  merge.aliasEvidence[a] = [
    ...(merge.aliasEvidence[a] ?? merge.entities[a].names),
    { key: nameKey(alias), text: alias, at: { passage: 'c2p1', offset: 'They called him '.length, text: alias } },
  ];
  const review = applyPlusReview([{ ids: [a, b], from: 2, modelFrom: 2 }], merge, text);
  expect(review.cast).toHaveLength(1);
  expect(review.joins).toMatchObject([{ chapter: 2, reveal: true, at: { passage: 'c2p1' } }]);
});

it('lets an attested abbreviation through the family guard', () => {
  const { text, merge, id } = reviewFixture([['Robert Hale arrived.', 'Bob Hale signed as RH.'], ['Robert Hale (RH) signed.']], {
    c1p1: [['Robert Hale', ['Robert']]],
    c1p2: [['RH', ['Bob', 'Bob Hale']]],
    c2p1: [['Robert Hale'], ['RH']],
  });
  const abbreviation = id('RH');
  const expansion = id('Robert Hale');
  expect(merge.abbreviations).toMatchObject([{ abbreviation, expansion }]);
  const review = applyPlusReview([], merge, text);
  expect(review.cast).toMatchObject([{ id: expansion, members: [expansion, abbreviation] }]);
  expect(review.joins).toMatchObject([{ member: abbreviation, chapter: 2, reveal: true }]);
});

it('keeps Calo and Galdo split across surname and collective-term bridges and co-mentions', () => {
  const { text, merge, id } = reviewFixture(
    [['Calo Sanza arrived.', 'Galdo Sanza stayed away.', 'Sanza twins returned.', 'Sanza returned.'], ['Calo Sanza met Galdo Sanza.']],
    { c1p1: [['Calo Sanza', ['Calo']]], c1p2: [['Galdo Sanza', ['Galdo']]], c1p3: [['Sanza twins']], c1p4: [['Sanza']] },
  );
  const a = id('Calo Sanza');
  const b = id('Galdo Sanza');
  const twins = id('Sanza twins');
  const surname = id('Sanza');
  merge.variants = [
    [a, twins],
    [b, twins],
    [a, surname],
    [b, surname],
  ];
  const review = applyPlusReview([{ ids: [a, b], from: 2, modelFrom: 2 }], merge, text);
  const calo = review.cast.find(({ members }) => members.includes(a));
  expect(calo?.members).toContain(twins);
  expect(calo?.members).not.toContain(b);
});

it('matches an unindexed family check on mixed components', () => {
  const family = (names: [string, boolean][]) => {
    const indexed = new Map<string, { words: string[]; namedByFirst: boolean }[]>();
    for (const [name, namedByFirst] of names) {
      const words = name.split(' ');
      const surname = words.at(-1)!;
      indexed.set(surname, [...(indexed.get(surname) ?? []), { words, namedByFirst }]);
    }
    return indexed;
  };
  const components = [
    family([
      ['calo sanza', true],
      ['carl reed', false],
      ['mara reed', true],
    ]),
    family([
      ['galdo sanza', true],
      ['mara vale', true],
    ]),
    family([
      ['mara elin reed', false],
      ['cal sanza', false],
    ]),
    family([
      ['carl reed', false],
      ['sara vale', false],
    ]),
    family([
      ['ellen dale', false],
      ['ira vale', false],
    ]),
    family([]),
  ];
  const unindexed = (a: (typeof components)[number], b: (typeof components)[number]) =>
    [...a.values()]
      .flat()
      .some((x) =>
        [...b.values()]
          .flat()
          .some((y) => (x.namedByFirst || y.namedByFirst) && x.words.at(-1) === y.words.at(-1) && namesConflict(x.words, y.words)),
      );
  for (const a of components) for (const b of components) expect(familyConflicts(a, b)).toBe(unindexed(a, b));
});

it.each([
  ['a reveal', 2],
  ['a group seen from the start', 1],
])('still joins a first name with two surnames for %s', (_, from) => {
  const { text, merge, id } = reviewFixture([['Anna Vale arrived.', 'Anna Reed stayed away.'], ['Anna Vale was really Anna Reed.']], {
    c1p1: [['Anna Vale']],
    c1p2: [['Anna Reed']],
  });
  const review = applyPlusReview([{ ids: [id('Anna Vale'), id('Anna Reed')], from, modelFrom: from }], merge, text);
  expect(review.cast).toHaveLength(1);
  expect(review.joins).toMatchObject([{ chapter: from, reveal: from === 2 }]);
  expect(review.blocked).toEqual([]);
});

it('asks for all three arrays without a rule that stops after the groups', async () => {
  const ctx = reviewContext(() => '{"groups":[]}');
  await plusReviewStep().run(ctx);
  const system = ctx.requests[0].system!;
  expect(system).toContain('Use each id at most once across the groups.');
  expect(system).toContain('return an empty "groups" array. Close the JSON after the last array and stop.');
  expect(system).toContain('Also return groupIds and characterIds');
  expect(system).not.toContain('in the entire answer');
  expect(system).not.toContain('after the last group');
});
