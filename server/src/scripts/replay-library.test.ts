import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { storeTitle } from '../modules/recommendations/candidates/testing';
import { DISCOVER_CACHE_VERSION } from '../modules/recommendations/discover.constants';
import { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import { TasteJudge } from '../modules/recommendations/picking/taste-judge';
import { fitBook, ownWork, SCALE, savedTaste } from '../modules/recommendations/picking/testing';
import { workHash } from '../modules/recommendations/pipeline/work-identity';
import { readingRow } from '../modules/recommendations/tastes/testing';
import type { TasteBook } from '../modules/recommendations/tastes/taste-books';
import { FileDiscoverCache, keptAnswers } from './discover-file-cache';
import type { HiddenSeries, ReaderPast } from './replay-folds';
import { fillLibrary, libraryLists, volumesOf } from './replay-library';
import { ownBooks, withoutItself } from './replay-owned';
import { SavedAnswers, type SavedData } from './replay-saved';
import { SavedSources } from './replay-sources';
import { offlineAudible } from './replay-ways';

const authors = ['A Writer'];
const work = (title: string) => ({ title, authors });
const at = (key: string) => `${key}@${DISCOVER_CACHE_VERSION}`;
const volume = (title: string) => ({ ...work(title), seriesName: null, seriesIndex: null, audibleId: null, language: 'en' });
const opened = (title: string) => readingRow(title, { authors, status: 'read', finishedAt: new Date('2026-01-01') });
const liked = (title: string): TasteBook => ({
  ...work(title),
  key: ownWork(title, { authors }).key,
  seriesName: null,
  audibleId: null,
  verdict: 1,
  weight: 1,
  volumes: 1,
  top: false,
  row: null,
});

function savedData(change: { rows?: ReaderPast['rows']; dismissed?: ReaderPast['dismissed']; library?: string[]; awards?: string[] } = {}) {
  const { rows = [], dismissed = [], library = [], awards = [] } = change;
  const answers = new SavedAnswers();
  const data = {
    answers,
    reader: { rows, liked: [], dismissed, requests: [] },
    library: library.map(volume),
    config: { audible: { enabled: true, domain: 'com' } },
    awards: { latest: [{ books: awards.map(work) }], identified: [] },
    lists: { browse: [], community: [], current: [], web: [], clubs: [] },
  } as unknown as SavedData;
  const match = (title: string, asin: string, similar: string[] = []) => {
    answers.add('match', 'com', at(workHash(work(title))), JSON.stringify(storeTitle(title, { asin })));
    answers.add('similar', 'com', at(asin), JSON.stringify(similar.map((name, i) => storeTitle(name, { asin: `B1${asin.slice(-1)}000000${i}` }))));
  };
  return { answers, data, match };
}

describe('library lists in the replay', () => {
  it('are made from the saved answers, and a hidden series keeps none of its own', async () => {
    const { data, match, answers } = savedData({ rows: [opened('Had'), opened('Hidden')], library: ['Had', 'Hidden', 'Unopened'] });
    match('Had', 'B00000000A', ['Beside']);
    match('Hidden', 'B00000000B', ['Never']);
    const offline = offlineAudible();
    const titles = new DiscoverTitlesService(offline.client, answers);
    expect(await fillLibrary(data, titles, [])).toEqual({ units: 3, made: 2 });
    expect(offline.missed()).toEqual({ search: 1 });
    const before = { ...data.reader, rows: [opened('Had')] };
    const volumes = volumesOf(data.library, before);
    expect(volumes.map(({ title }) => title)).toEqual(['Had']);
    const lists = await libraryLists(data, titles, volumes).forReader(1, before.rows, [], []);
    expect(lists.map(({ from, books }) => [from.title, books.length])).toEqual([['Had', 1]]);
  });
});

describe('why a hidden series was no candidate', () => {
  const hiddenOf = (title: string) => ({ book: liked(title), startedAt: new Date(), works: [liked(title)] }) as HiddenSeries;
  const before = { rows: [opened('Had')], liked: [], dismissed: [], requests: [] };
  const why = async (title: string, setup: ReturnType<typeof savedData>, hasRecord = false) =>
    new SavedSources(setup.data, 'com').why(hiddenOf(title), before, () => Promise.resolve(hasRecord));

  it('tells the ones nothing names from those named, then or later', async () => {
    const setup = savedData({ awards: ['Winner', 'Titled'] });
    setup.match('Had', 'B00000000A', ['Beside']);
    setup.match('Later', 'B00000000B', ['Beside later']);
    setup.match('Itself', 'B00000000C', ['Itself']);
    setup.answers.add('feel', 'candidates', 'titled', JSON.stringify({ title: storeTitle('Titled') }));
    expect(await why('Nowhere', setup)).toMatchObject({ why: 'none', named: { awards: 0, similar: 0 } });
    expect(await why('Itself', setup)).toMatchObject({ why: 'none', named: { similar: 0, otherSimilar: 0 } });
    expect(await why('Beside', setup)).toMatchObject({ why: 'leftOut', named: { similar: 1 } });
    expect(await why('Beside later', setup)).toMatchObject({ why: 'notThen', named: { otherSimilar: 1 } });
    expect(await why('Winner', setup)).toMatchObject({ why: 'notLookedUp', named: { awards: 1 } });
    expect((await why('Titled', setup)).why).toBe('noRecord');
    expect((await why('Titled', setup, true)).why).toBe('noTaste');
  });
});

describe('a page with the reader’s own books', () => {
  it('marks owned, read and dismissed apart', async () => {
    const { data, answers } = savedData({
      rows: [opened('Read'), opened('Read and dismissed')],
      dismissed: [work('Read and dismissed'), work('Turned down')] as ReaderPast['dismissed'],
      library: ['Read', 'Waiting'],
    });
    const own = await ownBooks(data, new DiscoverTitlesService(offlineAudible().client, answers), []);
    expect(Object.fromEntries(own.map(({ candidate, mark }) => [candidate.title.title, mark]))).toEqual({
      Read: 'read',
      'Read and dismissed': 'dismissed',
      Waiting: 'owned',
      'Turned down': 'dismissed',
    });
  });

  it('judges a book by its taste without it', () => {
    const books = new Map(['A', 'B', 'C'].map((title, i) => [ownWork(title).key, fitBook(title, [0, 10, 80][i])]));
    const taste = savedTaste('east', ['A', 'B', 'C']);
    const judge = new TasteJudge([taste], [], [], books, SCALE);
    const alone = withoutItself(judge, { tastes: [taste], fit: { books, scale: SCALE } } as never);
    const without = new TasteJudge([savedTaste('rest', ['A', 'B'])], [], [], books, SCALE);
    const book = books.get(ownWork('C').key)!;
    const judgement = alone.judge(book)!;
    expect(judgement.fits).toEqual(without.judge(book)!.fits);
    expect(alone.passes(judgement, 0)).toBe(without.passes(without.judge(book)!, 0));
    const other = fitBook('D', 5);
    expect(alone.over(alone.judge(other)!)).toBe(judge.over(judge.judge(other)!));
  });
});

it('reads back every answer kept in a folder', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kept-'));
  try {
    const cache = new FileDiscoverCache(directory);
    await cache.set('match', 'com', 'one', { title: 'One' });
    await cache.set('similar', 'com', 'two', []);
    const kept: unknown[] = [];
    for await (const answer of keptAnswers(directory)) kept.push(answer);
    expect(kept).toHaveLength(2);
    expect(kept).toContainEqual({ kind: 'match', domain: 'com', key: 'one', value: { title: 'One' } });
  } finally {
    await rm(directory, { recursive: true });
  }
});
