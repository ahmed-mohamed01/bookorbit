import { describe, expect, it } from 'vitest';
import { nameKey } from '../../story-guides/pipeline/name-text';
import type { StoryMergeResult, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';
import { oftenTogether } from './often-together';
import type { PlusStoryGuidePayload } from './passage-count';
import type { PlusJoin } from './plus-review';

const filler = (count: number) => Array.from({ length: count }, (_, i) => `Nothing happens ${i}.`).join(' ');
const slug = (name: string) => name.toLowerCase();
const dense = (a: string, b: string) => `${a} met ${b}. ${a} and ${b} fought. ${a} fled ${b}.`;

function build(
  texts: string[],
  names: string[],
  {
    groups = [],
    joins = [],
    narrator,
    aliases = {},
  }: { groups?: number[][]; joins?: PlusJoin[]; narrator?: number; aliases?: Record<number, string[]> } = {},
) {
  const passages: StoryPassage[] = texts.map((text, index) => ({
    id: `c${index + 1}p1`,
    chapter: index + 1,
    part: 1,
    s: index,
    start: 0,
    end: text.length,
    text,
  }));
  const entities = names.map((name, id) => ({
    id,
    name,
    first: passages[0].id,
    names: [name, ...(aliases[id] ?? [])].map((text) => ({ key: nameKey(text), text, at: { passage: passages[0].id, offset: 0, text } })),
    kinds: [],
    what: [],
    passages: [],
  }));
  const placement = Object.fromEntries(
    passages.map(({ id, text }) => [
      id,
      Object.fromEntries(
        entities.flatMap((entity) => entity.names.filter(({ text: name }) => text.includes(name)).map(({ key }) => [key, entity.id])),
      ),
    ]),
  );
  const grouped = new Set(groups.flat());
  const cast = [...groups, ...names.map((_, id) => [id]).filter(([id]) => !grouped.has(id))].map((members) => ({
    id: members[0],
    name: names[members[0]],
    kind: 'character' as const,
    members,
  }));
  const merge = { entities, placement } as StoryMergeResult;
  const narration =
    narrator === undefined
      ? undefined
      : { decisions: passages.map(({ id }) => ({ passage: id, reason: 'forward-fill' as const, entity: narrator })) };
  const review = { groups: [], joins, blocked: [], cast, ...(narration && { narration }) } as StoryReviewResult;
  const payload = {
    entities: cast.map(({ members }) => ({
      key: slug(names[members[0]]),
      name: names[members[0]],
      joins: members.slice(1).map((id) => ({ key: slug(names[id]), name: names[id] })),
    })),
  } as unknown as PlusStoryGuidePayload;
  const anchors = {
    span: ({ passage, offset, text }: { passage: string; offset: number; text: string }) => ({
      s: Number(passage.slice(1, -2)) - 1,
      o: offset,
      q: text,
    }),
  };
  return oftenTogether({ text: { passages }, merge, review, payload, anchors });
}

describe('oftenTogether', () => {
  it('dates a pair at the end of the passage where it first qualifies', () => {
    const { links } = build([`Ada met Bo. ${filler(30)}`, `Ada and Bo talked. ${filler(5)}`, 'Ada saw Bo again.'], ['Ada', 'Bo']);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ a: 'ada', b: 'bo', count: 2, at: { s: 1 } });
    expect((links[0].at as { q: string }).q).toBe(filler(5).split(' ').slice(-12).join(' '));
    expect(links[0].until).toBeUndefined();
  });

  it('caps the links of one entry and keeps scores in (0, 1]', () => {
    const partners = Array.from({ length: 20 }, (_, i) => `Name${i}`);
    const { links } = build(
      partners.map((partner) => `${dense('Ada', partner)} ${filler(30)}`),
      ['Ada', ...partners],
    );
    expect(links).toHaveLength(15);
    expect(links.every(({ a, b }) => a === 'ada' || b === 'ada')).toBe(true);
    expect(links.every(({ score }) => score > 0 && score <= 1)).toBe(true);
  });

  it('counts a joined name for its own entry until the join and never links an entity to itself', () => {
    const join: PlusJoin = { member: 1, into: 0, chapter: 2, at: { passage: 'c2p1', offset: 0, text: 'Mask' }, reveal: true };
    const { links } = build(
      [
        `${dense('Mask', 'Bo')} Hal and Mask spoke. Hal and Mask spoke. Hal and Mask spoke. ${filler(30)}`,
        `Mask is Hal. ${filler(30)}`,
        dense('Mask', 'Cy'),
      ],
      ['Hal', 'Mask', 'Bo', 'Cy'],
      { groups: [[0, 1]], joins: [join] },
    );
    const pairs = links.map(({ a, b }) => `${a}|${b}`);
    expect(pairs).toContain('bo|mask');
    expect(pairs).toContain('cy|hal');
    expect(pairs).not.toContain('cy|mask');
    expect(pairs).not.toContain('hal|mask');
  });

  it('holds an end-of-chapter join until the next chapter', () => {
    const join: PlusJoin = { member: 1, into: 0, chapter: 2, at: { passage: 'c2p1', offset: 0, text: 'Mask' }, reveal: true, endOfChapter: true };
    const { links } = build([`Hal waits. ${filler(30)}`, dense('Mask', 'Cy')], ['Hal', 'Mask', 'Cy'], { groups: [[0, 1]], joins: [join] });
    expect(links.map(({ a, b }) => `${a}|${b}`)).toEqual(['cy|mask']);
  });

  it('returns nothing when no pair qualifies', () => {
    expect(build([`Ada met Bo. ${filler(30)}`, 'Ada slept.'], ['Ada', 'Bo']).links).toEqual([]);
  });

  it("counts the narrator's own first person outside quoted speech", () => {
    const narrated = Array.from({ length: 3 }, () => `I met Bo. I and Bo fought. ${filler(30)}`);
    const { links } = build(narrated, ['Ada', 'Bo'], { narrator: 0 });
    expect(links).toMatchObject([{ a: 'ada', b: 'bo' }]);
  });

  it("counts a narrator's title only when it is singular and bare", () => {
    const options = { narrator: 0, aliases: { 0: ['Units'] } };
    const bare = Array.from({ length: 3 }, () => `Unit met Bo. Unit and Bo fought. ${filler(30)}`);
    expect(build(bare, ['Unit', 'Bo'], options).links).toMatchObject([{ a: 'bo', b: 'unit' }]);
    const classNouns = Array.from({ length: 3 }, () => `A Unit met Bo. Three Units and Bo fought. Our Unit fled Bo. ${filler(30)}`);
    expect(build(classNouns, ['Unit', 'Bo'], options).links).toEqual([]);
  });

  it('leaves a first person inside quoted speech to its speaker', () => {
    const quoted = Array.from({ length: 3 }, () => `“I met Bo,” she said. “I and Bo fought.” ${filler(30)}`);
    expect(build(quoted, ['Ada', 'Bo'], { narrator: 0 }).links).toEqual([]);
  });
});
