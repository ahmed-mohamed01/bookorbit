import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';

import { RECORD_VERSION, type BookRecord } from '../pipeline/book-record';
import { FEEL_VERSION, type FeelProfile } from '../pipeline/feel';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { memoryCache, record } from '../tastes/testing';
import { CANDIDATE_PAGE, CandidateTitles, type CandidateBook } from './candidate-titles.service';
import { AUTHOR, awardYear, storedList, storeTitle } from './testing';

const NOW = new Date('2026-12-28T12:00:00Z');
const work = (title: string): WorkRef => ({ title, authors: [AUTHOR] });

function setup(titles: string[]) {
  const { cache } = memoryCache();
  const records = new Map<string, BookRecord>();
  const profile: FeelProfile = { version: FEEL_VERSION, axes: {}, themes: [] };
  const pick = <T>(works: WorkRef[], value: (key: string) => T | undefined) =>
    Promise.resolve(new Map(works.flatMap((one) => (value(workKey(one)) ? [[workKey(one), value(workKey(one))!] as const] : []))));
  const feel = {
    records: vi.fn((works: WorkRef[]) => pick(works, (key) => records.get(key))),
    profiles: vi.fn((works: WorkRef[]) => pick(works, (key) => (records.has(key) ? profile : undefined))),
    recordsStrict: vi.fn((works: WorkRef[]) => feel.records(works)),
    profilesStrict: vi.fn((works: WorkRef[]) => feel.profiles(works)),
  };
  const awards = {
    latestCatalog: () => Promise.resolve([awardYear('hugo', 2026, titles.slice(0, 1), titles.slice(1))]),
    historyCatalog: vi.fn(() => Promise.resolve([awardYear('nebula', 2025, titles.slice(0, 1))])),
  };
  const lists = { browse: vi.fn(() => Promise.resolve([storedList('npr', titles.slice(0, 1))])) };
  const candidates = new CandidateTitles(awards as never, lists as never, cache, feel as never);
  const know = (title: string) => void records.set(workKey(work(title)), record([`praise of ${title}`]));
  const resolve = (title: string, as: string | null = title) =>
    candidates.save(workKey(work(title)), { title: as === null ? null : storeTitle(as), region: 'com', checkedAt: NOW.getTime() });
  const scan = async () => {
    const pages: CandidateBook[][] = [];
    await candidates.scan((page) => void pages.push(page), NOW);
    return pages;
  };
  return { feel, awards, lists, candidates, know, resolve, scan };
}

const shown = (pages: CandidateBook[][]) => pages.flat().map(({ title }) => title.title);

describe('CandidateTitles', () => {
  beforeEach(() => {
    for (const level of ['debug', 'log', 'warn'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('hands over books with a title and a record, and leaves out the rest', async () => {
    const { know, resolve, scan, awards } = setup(['Ready', 'No Title', 'Not Sold', 'No Record']);
    know('Ready');
    know('No Title');
    for (const title of ['Ready', 'No Record']) await resolve(title);
    await resolve('Not Sold', null);
    const [[book, ...others], ...pages] = await scan();
    expect([others, pages]).toEqual([[], []]);
    expect(book).toMatchObject({
      work: work('Ready'),
      wins: 2,
      nominations: 0,
      sources: 1,
      seriesName: null,
      record: { version: RECORD_VERSION },
      profile: { version: FEEL_VERSION },
    });
    expect(book.title.description).toBe('Blurb of Ready');
    expect(awards.historyCatalog).toHaveBeenCalledWith(undefined, true);
  });

  it('stops the scan when the records or profiles cannot be read', async () => {
    const { know, resolve, scan, feel } = setup(['Ready']);
    know('Ready');
    await resolve('Ready');
    for (const read of [feel.recordsStrict, feel.profilesStrict]) {
      read.mockRejectedValueOnce(new Error('database down'));
      await expect(scan()).rejects.toThrow('database down');
    }
  });

  it('takes the saved lists from a caller that has read them', async () => {
    const { know, resolve, candidates, lists } = setup(['Ready', 'Listed']);
    know('Listed');
    await resolve('Listed');
    const pages: CandidateBook[][] = [];
    await candidates.scan((page) => void pages.push(page), NOW, [storedList('guardian', ['Listed'])]);
    expect(pages[0][0]).toMatchObject({ sources: 1 });
    expect(lists.browse).not.toHaveBeenCalled();
  });

  it('reads and hands over one page at a time, in order', async () => {
    const titles = Array.from({ length: CANDIDATE_PAGE + 5 }, (_, i) => `Book ${String.fromCharCode(97 + (i % 26))}${i}x`);
    const { know, resolve, scan, feel, candidates } = setup(titles);
    for (const title of titles) {
      know(title);
      await resolve(title);
    }
    expect((await scan()).map(({ length }) => length)).toEqual([CANDIDATE_PAGE, 5]);
    expect(shown(await scan())[0]).toBe(titles[0]);
    feel.records.mockClear();
    const read: number[] = [];
    await candidates.scan(async () => {
      await Promise.resolve();
      read.push(feel.records.mock.calls.length);
    }, NOW);
    expect(read).toEqual([1, 2]);
  });

  it('shows a first book once for all its volumes, with what speaks for itself', async () => {
    const { know, resolve, scan } = setup(['Volume Two', 'Volume One']);
    know('Volume One');
    await resolve('Volume One');
    await resolve('Volume Two', 'Volume One');
    const pages = await scan();
    expect(shown(pages)).toEqual(['Volume One']);
    expect(pages[0][0]).toMatchObject({ named: [work('Volume One')], wins: 0, nominations: 1, sources: 0 });
  });
});
