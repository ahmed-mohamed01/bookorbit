import type { ForkStoryGuideTie } from '@bookorbit/types';
import type { AiStepRequest } from '../../ai-jobs/ai-feature';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import type { StoryReviewGroup } from '../../story-guides/pipeline/story-guide.types';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { dateTies } from './card/tie-time';
import { createPlusStoryGuidePipeline, expandPlusVersionPrefix } from './create-plus-pipeline';
import type { NonfictionLinksResult } from './nonfiction-links';
import { placePassageTies } from './passage-read';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview } from './plus-review';
import { capConceptLinks, resolveNonfictionLinks } from './plus-ties';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';

function scene(chapters: string[][], entries: Record<string, SyntheticEntry[]>, nonfiction = false) {
  const base = syntheticText(chapters);
  for (const chapter of base.chapters) {
    chapter.lines = base.passages.filter((passage) => passage.chapter === chapter.number).map(({ start, text }) => ({ at: start, text }));
  }
  const text = nonfiction ? { ...base, mode: 'nonfiction' as const } : base;
  const names = syntheticNames(text, entries);
  const merge = mergePlusNames(text.passages, names, storyLexicon('en'), nonfiction);
  const review = applyPlusReview([], merge, text);
  const sections = text.chapters.map(({ s, start, end }) => ({ s, title: null, chars: end - start, start, end, words: 1, h: 'hash' }));
  const read = vi.fn<StoryTextSource['read']>().mockResolvedValue({
    key: 'key',
    sections,
    book: {
      sections: text.chapters.map(({ s, start }) => ({
        index: s,
        text:
          ' '.repeat(start) +
          text.passages
            .filter((passage) => passage.s === s)
            .map(({ text }) => text)
            .join(''),
      })),
    },
  });
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  return {
    id,
    read,
    subject: { text: { sections, words: 2, language: 'en' } as StoryGuideSubject['text'] },
    results: { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } },
  };
}

const step = (id: string) => createPlusStoryGuidePipeline({ read: vi.fn() }).steps.find((item) => item.id === id)!;

function termIds(request: AiStepRequest): Map<string, string> {
  const list = request.user.split('\nTerms:\n')[1] ?? '';
  return new Map([...list.matchAll(/^(t\d+): (.+?) \(/gmu)].map(([, id, name]) => [name, id]));
}

describe('Story Guide Plus nonfiction later names', () => {
  const chapters = [['Tripwire is a stop signal for the brain.'], ['The brain adapts. Oracle systems answer. A genie acts.']];
  const entries: Record<string, SyntheticEntry[]> = {
    c1p1: [['Tripwire', [], 'idea', 'A stop signal']],
    c2p1: [
      ['brain', [], 'idea', 'The organ that adapts'],
      ['Oracle', [], 'idea', 'A system that answers'],
      ['genie', [], 'idea', 'A system that acts'],
    ],
  };

  it('drops a card only for a later name the text has not used, records it, and ignores discarded terms', async () => {
    const { id, results } = scene(chapters, entries, true);
    const kept = ['Tripwire', 'brain', 'Oracle'].map(id);
    const card = 'Tripwire is a stop signal for the brain, unlike a genie or an Oracle.';
    const ctx = fakeStepContext({ ...results, 'keep-terms': { book: kept } }, (request) => {
      const { entries: rows } = JSON.parse(request.user) as { entries: { id: number; name: string }[] };
      return JSON.stringify({ cards: rows.map(({ id: row }) => ({ id: row, entry: card })) });
    });
    const cards = step('cards');
    expect(cards.units(ctx)).toContainEqual({ id: 'c1' });
    const result = (await cards.run(ctx, { id: 'c1' })) as { profiles: unknown[]; dropped: { reason: string; names?: string[] }[] };
    expect(result.profiles).toEqual([]);
    expect(result.dropped).toEqual([expect.objectContaining({ reason: 'names-later-entity', names: ['Oracle'] })]);

    const passing = fakeStepContext({ ...results, 'keep-terms': { book: kept } }, (request) => {
      const { entries: rows } = JSON.parse(request.user) as { entries: { id: number }[] };
      return JSON.stringify({ cards: rows.map(({ id: row }) => ({ id: row, entry: 'Tripwire is a stop signal for the brain, unlike a genie.' })) });
    });
    expect(await cards.run(passing, { id: 'c1' })).toMatchObject({ profiles: [{ name: 'Tripwire' }], dropped: [] });
  });

  it('records the flagged names on a dropped nonfiction people profile', async () => {
    const { id, results } = scene(
      [['Ada Vale studies the brain.'], ['The brain adapts. Oracle systems answer.']],
      {
        c1p1: [['Ada Vale', [], 'character', 'A researcher']],
        c2p1: [
          ['brain', [], 'idea', 'The organ'],
          ['Oracle', [], 'idea', 'A system'],
        ],
      },
      true,
    );
    const profile = 'Ada Vale is a researcher of the brain who built the Oracle.';
    const ctx = fakeStepContext({ ...results, 'keep-terms': { book: ['Ada Vale', 'brain', 'Oracle'].map(id) } }, () =>
      JSON.stringify({ profiles: [{ name: 'Ada Vale', profile }] }),
    );
    const result = (await step('profiles').run(ctx, { id: 'c1' })) as { dropped: { reason: string; names?: string[] }[] };
    expect(ctx.requests).toHaveLength(2);
    expect(ctx.requests[1].user).toContain('names Oracle,');
    expect(ctx.requests[1].user).not.toContain('brain,');
    expect(result.dropped).toEqual([expect.objectContaining({ reason: 'names-later-entity', names: ['Oracle'] })]);
  });
});

describe('Story Guide Plus nonfiction links', () => {
  const chapters = [
    ['AI raises the control problem. The control problem is a risk of AI.'],
    ['AI grows fast. Experts call the control problem a risk of AI.'],
  ];
  const entries: Record<string, SyntheticEntry[]> = {
    c1p1: [
      ['AI', [], 'idea', 'Artificial intelligence'],
      ['control problem', [], 'idea', 'The problem of control'],
    ],
    c2p1: [['AI', [], 'idea', 'Artificial intelligence']],
  };

  it('links kept terms found in the text, including short acronyms, and ships them with labels and passage counts', async () => {
    const { id, read, subject, results } = scene(chapters, entries, true);
    const seed = { ...results, 'keep-terms': { book: [id('AI'), id('control problem')] } };
    const links = step('nf-links');
    const ctx = fakeStepContext(seed, (request) => {
      const ids = termIds(request);
      const quote = request.user.includes('Experts call') ? 'the control problem a risk of AI' : 'The control problem is a risk of AI';
      return JSON.stringify({
        links: [
          { a: ids.get('control problem'), type: 'risk_of', b: ids.get('AI'), quote },
          { a: ids.get('control problem'), type: 'owns', b: ids.get('AI'), quote },
          { a: ids.get('AI'), type: 'leads_to', b: ids.get('control problem'), quote: 'AI causes the control problem' },
          { a: ids.get('AI'), type: 'leads_to', b: ids.get('control problem'), quote: 'grows fast' },
        ],
      });
    });
    expect(links.slot).toBe('fast');
    expect(links.units(ctx)).toEqual([{ id: 'c1p1' }, { id: 'c2p1' }]);
    const first = (await links.run(ctx, { id: 'c1p1' })) as NonfictionLinksResult;
    const second = (await links.run(ctx, { id: 'c2p1' })) as NonfictionLinksResult;
    expect(ctx.requests[1].user).toMatch(/^t\d+: control problem \(idea\)$/mu);
    expect(second.kept).toMatchObject([{ a: 'control problem', type: 'risk_of', b: 'AI' }]);
    expect(first.dropped.map(({ reason }) => reason)).toEqual(['type not on the list', 'quote not in the passage', 'quote not in the passage']);
    expect(second.dropped.map(({ reason }) => reason)).toEqual(['type not on the list', 'quote not in the passage', 'quote names neither side']);

    const build = fakeStepContext({ ...seed, 'nf-links': { c1p1: first, c2p1: second } }, undefined, subject);
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...build, coverage: 1, format: 1 });
    const key = (name: string) => payload.entities.find((entity) => entity.name === name)!.key;
    expect(payload.ties).toEqual([
      expect.objectContaining({
        key: `${key('control problem')}|risk_of|${key('AI')}`,
        type: 'risk_of',
        label: 'a risk of',
        reverseLabel: 'risks',
        count: 2,
        quotes: [expect.anything(), expect.anything()],
      }),
    ]);

    const old = fakeStepContext(seed, undefined, subject);
    expect((await createPlusStoryGuidePipeline({ read }).assemble({ ...old, coverage: 1, format: 1 })).ties).toEqual([]);
  });

  it('keeps the better supported of contradicting links and at most two per pair', () => {
    const tie = (a: string, type: string, b: string, count: number, s = 0): ForkStoryGuideTie => ({
      key: `${a}|${type}|${b}`,
      a,
      type,
      b,
      label: type,
      at: { s, o: 0, q: 'x' },
      quotes: [],
      count,
      fixed: false,
    });
    const ties = [
      tie('x', 'kind_of', 'y', 1),
      tie('y', 'kind_of', 'x', 2),
      tie('x', 'part_of', 'y', 1, 1),
      tie('p', 'leads_to', 'q', 1, 2),
      tie('q', 'leads_to', 'p', 1, 1),
      tie('m', 'leads_to', 'n', 3),
      tie('m', 'requires', 'n', 2),
      tie('m', 'contrasts_with', 'n', 1),
      tie('w', 'proposed_by', 'z', 1),
      tie('w', 'criticized_by', 'z', 2),
    ];
    expect(resolveNonfictionLinks(ties).map(({ key }) => key)).toEqual([
      'y|kind_of|x',
      'q|leads_to|p',
      'm|leads_to|n',
      'm|requires|n',
      'w|criticized_by|z',
    ]);
  });
});

describe('Story Guide Plus concept link cap', () => {
  const tie = (a: string, type: string, b: string, count: number, s: number): ForkStoryGuideTie => ({
    key: `${a}|${type}|${b}`,
    a,
    type,
    b,
    label: type,
    at: { s, o: 0, q: 'x' },
    quotes: [],
    count,
    fixed: false,
  });

  const payload = (passages: Record<string, number>, joins: Record<string, string[]> = {}) =>
    ({
      entities: Object.entries(passages).map(([key, passageCount]) => ({
        key,
        passageCount,
        joins: (joins[key] ?? []).map((join) => ({ key: join })),
      })),
    }) as unknown as Parameters<typeof capConceptLinks>[2];
  const keys = (ties: ForkStoryGuideTie[]) => ties.map(({ key }) => key);

  it('ranks the a and b sides together and keeps six links per entry', () => {
    const ties = [
      ...Array.from({ length: 4 }, (_, i) => tie('h', 'part_of', `o${i}`, 2, i)),
      ...Array.from({ length: 4 }, (_, i) => tie(`i${i}`, 'kind_of', 'h', 1, 10 + i)),
    ];
    const kept = keys(capConceptLinks(ties, () => 0, payload({})));
    expect(kept).toEqual(keys(ties.slice(0, 6)));
  });

  it('keeps a link only when both ends keep it', () => {
    const ties = [
      ...Array.from({ length: 6 }, (_, i) => tie('h', 'leads_to', `o${i}`, 2, i)),
      tie('h', 'leads_to', 'x', 1, 9),
      ...Array.from({ length: 6 }, (_, i) => tie('x', 'requires', `y${i}`, 1, 20 + i)),
    ];
    const kept = keys(capConceptLinks(ties, () => 0, payload({})));
    expect(kept).not.toContain('h|leads_to|x');
    expect(kept).toHaveLength(11);
  });

  it('ranks by the other end passage count after passages and before evidence, a joined key counting as its entity', () => {
    const ties = [
      ...Array.from({ length: 6 }, (_, i) => tie('h', 'example_of', `o${i}`, 1, i)),
      tie('h', 'example_of', 'big', 1, 9),
      tie('h', 'example_of', 'alias', 1, 10),
      tie('h', 'example_of', 'top', 2, 11),
    ];
    const counts = payload({ big: 1, hub: 8, top: 1 }, { hub: ['alias'] });
    const at = (...ends: string[]) => ends.map((end) => `h|example_of|${end}`);
    expect(keys(capConceptLinks(ties, () => 0, counts))).toEqual(at('o0', 'o1', 'o2', 'big', 'alias', 'top'));
    expect(keys(capConceptLinks(ties, ({ key }) => (key === 'h|example_of|o5' ? 3 : 0), counts))).toEqual(
      at('o0', 'o1', 'o5', 'big', 'alias', 'top'),
    );
  });

  it('gives an entry seen in two or more passages its best link back, and a single-passage entry none', () => {
    const crowd = (from: string, s: number) => Array.from({ length: 6 }, (_, i) => tie(from, 'risk_of', `${from}${i}`, 2, s + i));
    const ties = [
      ...crowd('h', 0),
      ...crowd('g', 10),
      tie('lone', 'part_of', 'h', 1, 30),
      tie('two', 'part_of', 'g', 1, 31),
      tie('two', 'kind_of', 'h', 1, 32),
    ];
    const kept = keys(capConceptLinks(ties, () => 0, payload({ lone: 1, two: 2 })));
    expect(kept).not.toContain('lone|part_of|h');
    expect(kept).toContain('two|part_of|g');
    expect(kept).not.toContain('two|kind_of|h');
  });

  it('leaves people and creation links uncapped', () => {
    const ties = [
      ...Array.from({ length: 7 }, (_, i) => tie('h', 'proposed_by', `p${i}`, 1, i)),
      ...Array.from({ length: 7 }, (_, i) => tie('h', 'designed_by', `p${i}`, 1, 10 + i)),
      ...Array.from({ length: 7 }, (_, i) => tie(`w${i}`, 'worked_with', 'h', 1, 20 + i)),
    ];
    expect(keys(capConceptLinks(ties, () => 0, payload({})))).toEqual(keys(ties));
  });
});

describe('Story Guide Plus family joins', () => {
  function cast(chapters: string[][], entries: Record<string, SyntheticEntry[]>, group: (id: (name: string) => number) => StoryReviewGroup) {
    const text = syntheticText(chapters);
    const merge = mergePlusNames(text.passages, syntheticNames(text, entries), storyLexicon('en'));
    const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
    const review = applyPlusReview([group(id)], merge, text);
    return review.cast.map(({ members }) => members.map((member) => merge.entities[member].name).sort());
  }

  it('never joins two people bridged by their shared surname or collective name, but still joins a real alias', () => {
    const twins = cast(
      [['Calo Sanza and Galdo Sanza stole a cart. Calo laughed and Galdo ran.'], ['The Sanza twins came back. Calo Sanza grinned at Galdo Sanza.']],
      {
        c1p1: [
          ['Calo', ['Calo Sanza']],
          ['Galdo', ['Galdo Sanza']],
        ],
        c2p1: [['Sanza twins'], ['Calo', ['Calo Sanza']], ['Galdo', ['Galdo Sanza']]],
      },
      (id) => ({ ids: [id('Calo'), id('Galdo'), id('Sanza twins')], from: 1, modelFrom: 1 }),
    );
    expect(twins.find((names) => names.includes('Calo'))).not.toContain('Galdo');
    const alias = cast(
      [['Patrick Hale crossed the bridge. Pat Hale waved.'], ['Patrick Hale and Pat Hale were one man.']],
      { c1p1: [['Patrick Hale'], ['Pat Hale']], c2p1: [['Patrick Hale'], ['Pat Hale']] },
      (id) => ({ ids: [id('Patrick Hale'), id('Pat Hale')], from: 1, modelFrom: 1 }),
    );
    expect(alias).toContainEqual(['Pat Hale', 'Patrick Hale']);
  });
});

describe('Story Guide Plus pipeline names', () => {
  it('parses old packed names and fits the links step in 40 characters', () => {
    const pipeline = createPlusStoryGuidePipeline({ read: vi.fn() });
    expect.soft(pipeline.name).toBe('x1.w4d4ag4785F424572.ca30.p28');
    expect.soft(createPlusStoryGuidePipeline({ read: vi.fn() }, { cards: false }).name).toBe('x1.w4d4ag4785F424572.p28');
    expect(expandPlusVersionPrefix(pipeline.name)).toBe('x1.te4.na13.gu4.me10.re16.po4.id7.st8.li5.pr41.su4.nf2.ke4.se5.cl7.op2.ca30.p28');
    expect(expandPlusVersionPrefix('x1.w3c47e4785u32421.ca21.p23')).toBe(
      'x1.te3.na12.gu4.me7.re14.po4.id7.st8.li5.pr30.su3.nf2.ke4.se2.cl1.ca21.p23',
    );
    expect(expandPlusVersionPrefix('x1.v030b03070d020306040r020103.ca18.p20')).toBe(
      'x1.te3.na11.gu3.me7.re13.po2.id3.st6.li4.pr27.su2.nf1.ke3.ca18.p20',
    );
    expect(pipeline.name.length).toBeLessThanOrEqual(40);
    expect(expandPlusVersionPrefix(pipeline.name).split('.')).toContain(`nf${pipeline.steps.find(({ id }) => id === 'nf-links')!.version}`);
    expect(expandPlusVersionPrefix('x1.v030a02060c020305030p0201.ca16.p18')).toBe('x1.te3.na10.gu2.me6.re12.po2.id3.st5.li3.pr25.su2.nf1.ca16.p18');
    expect(expandPlusVersionPrefix('x1.v030902060a010205030n02.ca15.p11')).toBe('x1.te3.na9.gu2.me6.re10.po1.id2.st5.li3.pr23.su2.ca15.p11');
  });

  it('sorts the sides of a symmetric Plus type when dating ties', () => {
    const tie: ForkStoryGuideTie = {
      key: 'ada|opposes|zed',
      a: 'ada',
      type: 'opposes',
      b: 'zed',
      label: 'opposes',
      at: { s: 0, o: 0, q: 'x' },
      quotes: [],
      count: 2,
      fixed: false,
    };
    const book = {
      index: { joinOf: new Map(), unitOf: new Map([['c1p1', 0]]) },
      order: new Map(),
      timeline: [{ strand: 'past', earlier: ['past'] }],
    } as unknown as Parameters<typeof dateTies>[2];
    const quote = { passage: 'c1p1', offset: 0, text: 'x' };
    const dated = dateTies(
      [tie],
      [{ kept: [{ aEntity: 1, bEntity: 0, type: 'opposes', quote }] }],
      book,
      new Map([
        [0, 'ada'],
        [1, 'zed'],
      ]),
      { span: () => null } as unknown as Parameters<typeof dateTies>[4],
    );
    expect(dated[0]).toHaveProperty('earlier', true);
  });
});

describe('Story Guide Plus fiction ties', () => {
  it('maps a first-person side to the ledger narrator', () => {
    const quote = 'I have served Captain Hale for years';
    const { id, results } = scene([[`${quote}. The sea was calm.`], ['Wren sails home.']], {
      c1p1: [['Captain Hale']],
      c2p1: [['Wren']],
    });
    const names = { ...results.names, c1p1: { ...results.names.c1p1, relations: [{ a: 'I', type: 'works_for', b: 'Captain Hale', quote }] } };
    const narration = { decisions: [{ passage: 'c1p1', reason: 'named', entity: id('Wren') }] };
    const withLedger = placePassageTies(fakeStepContext({ ...results, names, review: { cast: { ...results.review.cast, narration } } }));
    expect(withLedger.get('c1p1')?.kept).toMatchObject([{ a: 'Wren', type: 'works_for', b: 'Captain Hale', aEntity: id('Wren'), evidence: 'quote' }]);
    const none = { decisions: [{ passage: 'c1p1', reason: 'none' }] };
    const without = placePassageTies(fakeStepContext({ ...results, names, review: { cast: { ...results.review.cast, narration: none } } }));
    expect(without.get('c1p1')?.kept).toEqual([]);
  });

  it('drops a first-person side when the quote holds the first person only in quoted speech', () => {
    const quote = 'I have served Captain Hale for years';
    const { id, results } = scene([[`“${quote},” said Tomas. The sea was calm.`], ['Wren sails home.']], {
      c1p1: [['Captain Hale'], ['Tomas']],
      c2p1: [['Wren']],
    });
    const names = { ...results.names, c1p1: { ...results.names.c1p1, relations: [{ a: 'I', type: 'works_for', b: 'Captain Hale', quote }] } };
    const narration = { decisions: [{ passage: 'c1p1', reason: 'named', entity: id('Wren') }] };
    const ties = placePassageTies(fakeStepContext({ ...results, names, review: { cast: { ...results.review.cast, narration } } })).get('c1p1')!;
    expect(ties.kept).toEqual([]);
    expect(ties.dropped).toMatchObject([{ a: 'Wren', type: 'works_for', b: 'Captain Hale', reason: 'first person only in quoted speech' }]);
  });

  it("does not take a plural or article mention of the narrator's title as the narrator", () => {
    const { id, results } = scene(
      [['There were three SecUnits for DeltFall. A SecUnit guarded DeltFall.'], ['The hills were quiet. SecUnit guarded DeltFall.']],
      {
        c1p1: [
          ['SecUnit', ['SecUnits']],
          ['DeltFall', [], 'group'],
        ],
        c2p1: [['SecUnit'], ['DeltFall', [], 'group']],
      },
    );
    const relation = (quote: string) => ({ a: 'SecUnit', type: 'member_of', b: 'DeltFall', quote });
    const names = {
      c1p1: { ...results.names.c1p1, relations: [relation('There were three SecUnits for DeltFall'), relation('A SecUnit guarded DeltFall')] },
      c2p1: { ...results.names.c2p1, relations: [relation('SecUnit guarded DeltFall')] },
    };
    const narration = { decisions: ['c1p1', 'c2p1'].map((passage) => ({ passage, reason: 'named', entity: id('SecUnit') })) };
    const ties = placePassageTies(fakeStepContext({ ...results, names, review: { cast: { ...results.review.cast, narration } } }));
    expect(ties.get('c1p1')!.kept).toEqual([]);
    expect(ties.get('c1p1')!.dropped.map(({ reason }) => reason)).toEqual([
      'the narrator is named only as a class noun',
      'the narrator is named only as a class noun',
    ]);
    expect(ties.get('c2p1')!.kept).toMatchObject([{ a: 'SecUnit', type: 'member_of', b: 'DeltFall', evidence: 'quote' }]);
  });

  it('accepts a non-family relation named by its paragraph and passage, but not a family one or an unnamed paragraph', () => {
    const text = 'Mara Quill joined them that winter, and they swore her in.\nRain fell on them all.\nThe Ashen Guild met at dusk with Tobin Marsh.';
    const { results } = scene([[text]], { c1p1: [['Mara Quill'], ['Ashen Guild', [], 'group'], ['Tobin Marsh']] });
    const relations = [
      { a: 'Mara Quill', type: 'member_of', b: 'Ashen Guild', quote: 'they swore her in' },
      { a: 'Mara Quill', type: 'sibling_of', b: 'Tobin Marsh', quote: 'they swore her in', literal: true },
      { a: 'Mara Quill', type: 'member_of', b: 'Ashen Guild', quote: 'Rain fell on them all' },
    ];
    const names = { c1p1: { ...results.names.c1p1, relations, literalRelations: true } };
    const ties = placePassageTies(fakeStepContext({ ...results, names })).get('c1p1')!;
    expect(ties.kept).toMatchObject([{ a: 'Mara Quill', type: 'member_of', b: 'Ashen Guild', evidence: 'passage' }]);
    expect(ties.dropped.map(({ type, reason }) => [type, reason])).toEqual([
      ['sibling_of', 'a side is not named near the quote'],
      ['member_of', 'a side is not named near the quote'],
    ]);
  });

  it('ships Plus fiction types with labels, the two-passage floor, kinds and contradictions', async () => {
    const sentences = [
      'Oskar guards Ilse.',
      'Brannoc distrusts the Harbour Guild.',
      'Pell adores the Lighthouse.',
      'Pell hates the Lantern Order.',
      'Sabeth founded the Lantern Order.',
      'The Ashen Riders hunt Tamsin.',
      'Pell adores Ilse.',
    ];
    const cast: SyntheticEntry[] = [
      ['Oskar'],
      ['Ilse'],
      ['Brannoc'],
      ['Harbour Guild', [], 'group'],
      ['Pell'],
      ['Lighthouse', [], 'place'],
      ['Lantern Order', [], 'group'],
      ['Sabeth'],
      ['Ashen Riders', [], 'group'],
      ['Tamsin'],
    ];
    const { read, subject, results } = scene([[sentences.join(' ')], [sentences.join(' ')]], { c1p1: cast, c2p1: cast });
    const both = [
      { a: 'Oskar', type: 'protects', b: 'Ilse', quote: 'Oskar guards Ilse' },
      { a: 'Brannoc', type: 'distrusts', b: 'Harbour Guild', quote: 'Brannoc distrusts the Harbour Guild' },
      { a: 'Pell', type: 'likes', b: 'Lighthouse', quote: 'Pell adores the Lighthouse' },
      { a: 'Pell', type: 'dislikes', b: 'Lantern Order', quote: 'Pell hates the Lantern Order' },
      { a: 'Ashen Riders', type: 'opposes', b: 'Tamsin', quote: 'The Ashen Riders hunt Tamsin' },
      { a: 'Pell', type: 'likes', b: 'Ilse', quote: 'Pell adores Ilse' },
    ];
    const once = [
      { a: 'Lantern Order', type: 'founded_by', b: 'Sabeth', quote: 'Sabeth founded the Lantern Order' },
      { a: 'Tamsin', type: 'friend_of', b: 'Ashen Riders', quote: 'The Ashen Riders hunt Tamsin' },
      { a: 'Brannoc', type: 'opposes', b: 'Oskar', quote: 'Oskar guards Ilse' },
    ];
    const names = {
      c1p1: { ...results.names.c1p1, relations: [...both, ...once] },
      c2p1: { ...results.names.c2p1, relations: both },
    };
    const ctx = fakeStepContext({ ...results, names, strands: { c1: { note: 'Harbour life' }, c2: { strand: 'A' } } }, undefined, subject);
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
    const shown = payload.ties.map(({ a, type, b, label, reverseLabel, count }) => ({ a, type, b, label, reverseLabel, count }));
    expect(shown).toEqual(
      expect.arrayContaining([
        { a: 'oskar', type: 'protects', b: 'ilse', label: 'protects', reverseLabel: 'protected by', count: 2 },
        { a: 'brannoc', type: 'distrusts', b: 'harbour-guild', label: 'distrusts', reverseLabel: 'distrusted by', count: 2 },
        { a: 'pell', type: 'likes', b: 'lighthouse', label: 'likes', reverseLabel: 'liked by', count: 2 },
        { a: 'pell', type: 'dislikes', b: 'lantern-order', label: 'dislikes', reverseLabel: 'disliked by', count: 2 },
        { a: 'ashen-riders', type: 'opposes', b: 'tamsin', label: 'opposes', reverseLabel: undefined, count: 2 },
        { a: 'lantern-order', type: 'founded_by', b: 'sabeth', label: 'founded by', reverseLabel: 'founded', count: 1 },
      ]),
    );
    expect(shown.filter(({ type, b }) => type === 'likes' && b === 'ilse')).toEqual([]);
    expect(shown.filter(({ type }) => type === 'friend_of')).toEqual([]);
    expect(shown.filter(({ type, a }) => type === 'opposes' && a === 'brannoc')).toEqual([]);
  });
});
