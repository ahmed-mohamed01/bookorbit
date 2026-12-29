import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SavedTaste } from './taste-identity';
import { TasteNamesService, type NamedBook } from './taste-names.service';
import { record } from './testing';

const taste = (id: string, titles: string[], change: Partial<SavedTaste> = {}): SavedTaste => ({
  id,
  name: '',
  shares: '',
  strength: 9.75,
  core: titles.map((title) => ({ key: title, title, authors: ['A Writer'], seriesName: null, audibleId: null, nearness: 1.625 })),
  also: [],
  hidden: false,
  namedFor: null,
  ...change,
});
const tastes = [taste('1', ['Dune: Book One', 'Hyperion (Cantos 1)', 'Ringworld']), taste('2', ['Emma'])];
const books = new Map<string, NamedBook>(
  tastes
    .flatMap(({ core }) => core)
    .map(({ key }) => [
      key,
      {
        record: record([`liked in ${key}`], ['hated'], { about: 'About <it>.' }),
        profile: { axes: { tone: { value: 0.1, confidence: 1 }, pace: { value: 0.5, confidence: 1 }, wonder: { value: 0.7, confidence: 1 } } },
      },
    ]),
);

function setup(answer: () => Promise<unknown>, { choice = {} as object | null, charge = true } = {}) {
  const complete = vi.fn((request: { user: string; slot: string; job: null }) => {
    void request;
    return answer().then((json) => ({ json }));
  });
  const feelAi = { serverChoice: () => Promise.resolve(choice), charge: vi.fn(() => Promise.resolve(charge)) };
  return { complete, feelAi, service: new TasteNamesService({ complete } as never, feelAi as never) };
}
const named = (...names: string[]) => Promise.resolve({ tastes: names.map((name, i) => ({ taste: i + 1, name, shares: `Shares ${i + 1}.` })) });

describe('TasteNamesService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('names every taste that needs it in one charged call, and leaves the others', async () => {
    const { service, complete, feelAi } = setup(() => named('Big idea space', 'Sharp manners'));
    const kept = taste('3', ['Ringworld'], { name: 'Kept', namedFor: ['Ringworld'] });
    const result = await service.name([kept, ...tastes], books);
    expect(result.map(({ name, shares, namedFor }) => [name, shares, namedFor])).toEqual([
      ['Kept', '', ['Ringworld']],
      ['Big idea space', 'Shares 1.', ['Dune: Book One', 'Hyperion (Cantos 1)', 'Ringworld']],
      ['Sharp manners', 'Shares 2.', ['Emma']],
    ]);
    expect(complete).toHaveBeenCalledOnce();
    expect(feelAi.charge).toHaveBeenCalledOnce();
    await service.name([kept], books);
    expect(complete).toHaveBeenCalledOnce();
  });

  it('sends titles, what they are about, what readers liked and their feel, and nothing of the reader’s own', async () => {
    const { service, complete } = setup(() => named('One', 'Two'));
    await service.name(tastes, books);
    const { user } = complete.mock.calls[0][0];
    const groups = JSON.parse(user.replace(/^<groups>\n|\n<\/groups>$/g, '')) as { taste: number; books: object[] }[];
    expect(groups[1]).toEqual({
      taste: 2,
      books: [{ title: 'Emma', about: 'About <it>.', enjoyed: ['liked in Emma'], feel: ['tone low', 'wonder high'] }],
    });
    expect(user).not.toContain('<it>');
    expect(user).not.toMatch(/9\.75|1\.625|hated/);
  });

  it.each([
    ['the call fails', () => Promise.reject(new Error('down'))],
    ['the answer is not a list', () => Promise.resolve({ tastes: 'no' })],
    ['a name is empty or too long', () => named(' ', 'n'.repeat(49))],
  ])('calls tastes after their two nearest books when %s, and asks again next time', async (_, answer) => {
    const { service } = setup(answer);
    const result = await service.name(tastes, books);
    expect(result.map(({ name, namedFor }) => [name, namedFor])).toEqual([
      ['Like Dune and Hyperion', null],
      ['Like Emma', null],
    ]);
  });

  it.each([
    ['name', { name: 'Visit quibble.com', shares: 'Shares 1.' }],
    ['shares', { name: 'Sea stories', shares: 'See quibble dot com' }],
  ])('uses the plain name when the %s holds a link', async (_, given) => {
    const { service } = setup(() => Promise.resolve({ tastes: [{ taste: 1, ...given }] }));
    const [first] = await service.name(tastes, books);
    expect(first).toMatchObject({ name: 'Like Dune and Hyperion', namedFor: null });
  });

  it('does not give two tastes one name', async () => {
    const twice = await setup(() => named('Space Opera', 'space opera')).service.name(tastes, books);
    expect(twice.map(({ name }) => name)).toEqual(['Space Opera', 'Like Emma']);
    const kept = taste('3', ['Ringworld'], { name: 'Space opera', namedFor: ['Ringworld'] });
    const taken = await setup(() => named('Space Opera', 'Manners')).service.name([...tastes, kept], books);
    expect(taken.map(({ name }) => name)).toEqual(['Like Dune and Hyperion', 'Manners', 'Space opera']);
  });

  it('asks nothing while the AI is off or today’s calls are spent', async () => {
    const off = setup(() => named('One', 'Two'), { choice: null });
    expect((await off.service.name(tastes, books))[1].name).toBe('Like Emma');
    expect(off.feelAi.charge).not.toHaveBeenCalled();
    const spent = setup(() => named('One', 'Two'), { charge: false });
    expect((await spent.service.name(tastes, books))[1].name).toBe('Like Emma');
    for (const { complete } of [off, spent]) expect(complete).not.toHaveBeenCalled();
  });
});
