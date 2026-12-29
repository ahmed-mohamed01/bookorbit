import { Logger, NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import type { MyReviewEvidence, ReviewReader } from '../my-reviews/my-reviews.service';
import { FeelReadError, type QueuedFeelBook } from '../feel/feel.service';
import type { BookRecord } from '../pipeline/book-record';
import { FEEL_PROFILES, FEEL_VERSION, type FeelProfile } from '../pipeline/feel';
import type { ReadingRow } from '../pipeline/seed-selection';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import { BookVectorsService } from './book-vectors.service';
import { CommonnessService } from './commonness.service';
import { ReaderTastesService } from './reader-tastes.service';
import type { SavedTaste } from './taste-identity';
import type { ReaderTastes, StoredTastes } from './taste-store.repository';
import { TASTE_SETTINGS_KEY } from './taste-settings.service';
import { memoryCache, readingRow, record, tasteSettings, TEST_MODEL, textVector } from './testing';

const NOW = new Date('2026-12-28T12:00:00Z');
const PRAISE: Record<string, string[]> = {
  funny: ['dry jokes', 'silly robots', 'warm banter'],
  grim: ['bleak war', 'hard choices', 'no easy win'],
  cosy: ['tea by the fire', 'kind neighbours', 'low stakes'],
};

const rowsOf = (kind: string, count: number, from = 0): ReadingRow[] =>
  Array.from({ length: count }, (_, i) => readingRow(`${kind} ${i + from}`, { rating: 5, ratedAt: NOW }));

async function setup(model = true, reviews?: ReviewReader) {
  const { memory, cache } = memoryCache();
  if (model) await memory.set(...TASTE_SETTINGS_KEY, { enabled: true, connectionId: 1, model: TEST_MODEL });
  const settings = tasteSettings(cache);
  const records = new Map<string, BookRecord>();
  const know = (rows: ReadingRow[]) => {
    for (const row of rows) records.set(workKey(row), record(PRAISE[row.title.split(' ')[0]], [], { about: `About ${row.title.split(' ')[0]}.` }));
  };
  const profile: FeelProfile = { version: FEEL_VERSION, axes: {}, themes: [] };
  const found = <T>(works: WorkRef[], value: (key: string) => T | undefined) =>
    Promise.resolve(new Map(works.flatMap((work) => (value(workKey(work)) ? [[workKey(work), value(workKey(work))!] as const] : []))));
  const feel = {
    records: vi.fn((works: WorkRef[]) => found(works, (key) => records.get(key))),
    profiles: vi.fn((works: WorkRef[]) => found(works, (key) => records.has(key) && profile)),
    queue: vi.fn((books: QueuedFeelBook[]) => Promise.resolve(books.length)),
    matching: vi.fn(() => Promise.resolve(true)),
    recordsStrict: vi.fn((works: WorkRef[]) => feel.records(works)),
    profilesStrict: vi.fn((works: WorkRef[]) => feel.profiles(works)),
  };
  const embed = vi.fn((texts: string[]) => Promise.resolve(texts.map((text) => textVector(text))));
  const names = {
    name: vi.fn((tastes: SavedTaste[]) =>
      Promise.resolve(
        tastes.map((taste) =>
          taste.namedFor ? taste : { ...taste, name: `Named ${taste.core[0].title.split(' ')[0]}`, namedFor: taste.core.map(({ key }) => key) },
        ),
      ),
    ),
  };
  const held = new Map<number, ReaderTastes>();
  const store = {
    find: (userId: number) => Promise.resolve(held.get(userId) ?? null),
    save: vi.fn((userId: number, built: StoredTastes, builtAt: Date) => {
      const before = held.get(userId);
      const resting = [...(before?.tastes ?? []), ...(before?.resting ?? [])].filter(
        (taste) => taste.hidden && !built.tastes.some(({ id }) => id === taste.id),
      );
      held.set(userId, { ...built, resting, builtAt });
      return Promise.resolve(held.get(userId)!);
    }),
    setHidden: (userId: number, id: string, hidden: boolean) => {
      const taste = held.get(userId)?.tastes.find((saved) => saved.id === id);
      return Promise.resolve(taste ? Object.assign(taste, { hidden }) : null);
    },
  };
  const discover = { markDue: vi.fn(() => Promise.resolve()) };
  const vectors = new BookVectorsService(cache, { embed } as never, settings);
  const commonness = new CommonnessService(cache, settings);
  const service = new ReaderTastesService(settings, feel as never, vectors, commonness, names as never, store as never, discover as never, reviews);
  const build = (rows: ReadingRow[], queued: QueuedFeelBook[] = []) => service.build(7, rows, [], [], NOW, queued);
  return { service, build, know, feel, embed, names, store, discover, memory, records, vectors, commonness };
}

/** Vectors as saved, without those of the books in `lost`. */
function without(vectors: BookVectorsService, lost: Set<string>) {
  const load = vectors.load.bind(vectors);
  vi.spyOn(vectors, 'load').mockImplementation(async (books) => new Map([...(await load(books))].filter(([key]) => !lost.has(key))));
  return lost;
}

const titles = (taste: { core: { title: string }[] }) => taste.core.map(({ title }) => title).sort();

describe('ReaderTastesService', () => {
  beforeEach(() => {
    for (const level of ['debug', 'log', 'warn'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('groups what the reader liked, keeps disliked books out, and lists what is not known', async () => {
    const { build, know, service } = await setup();
    const rows = [...rowsOf('funny', 4), ...rowsOf('grim', 4)];
    const disliked = readingRow('funny bad', { status: 'abandoned' });
    know([...rows, disliked]);
    const unread = readingRow('mystery 1', { rating: 5, ratedAt: NOW });
    const built = (await build([...rows, disliked, unread]))!;
    expect(built.tastes.map(titles).sort()).toEqual([
      ['funny 0', 'funny 1', 'funny 2', 'funny 3'],
      ['grim 0', 'grim 1', 'grim 2', 'grim 3'],
    ]);
    expect(built.unknown.map(({ title }) => title)).toEqual(['mystery 1']);
    expect(JSON.stringify(built)).not.toContain('funny bad');
    const listed = await service.list(7);
    expect(listed.builtAt).toBe(NOW.toISOString());
    expect(Object.keys(listed.tastes[0])).toEqual(['id', 'name', 'shares', 'hidden', 'core', 'also']);
    expect(Object.keys(listed.tastes[0].core[0])).toEqual(['workKey', 'title', 'authors']);
    expect(await service.list(8)).toEqual({ tastes: [], alone: [], unknown: [], builtAt: null });
  });

  it('keeps nonfiction out of a fiction taste that is praised alike', async () => {
    const { build, know, feel } = await setup();
    const rows = [...rowsOf('funny', 6), ...rowsOf('grim', 3)];
    know(rows);
    const known = await feel.records(rows);
    feel.records.mockResolvedValue(new Map([...known].map(([key, own], i) => [key, i < 3 || i > 5 ? own : { ...own, kind: 'nonfiction' as const }])));
    expect((await build(rows))!.tastes.map(titles).sort()).toEqual([
      ['funny 0', 'funny 1', 'funny 2'],
      ['funny 3', 'funny 4', 'funny 5'],
      ['grim 0', 'grim 1', 'grim 2'],
    ]);
  });

  it('keeps a taste’s id, name and hidden mark as books are added', async () => {
    const { build, know, service, names } = await setup();
    const rows = [...rowsOf('funny', 3), ...rowsOf('grim', 3)];
    const more = rowsOf('funny', 2, 3);
    know([...rows, ...more]);
    const first = (await build(rows))!;
    const funny = first.tastes.find(({ name }) => name === 'Named funny')!;
    await service.setHidden(7, funny.id, true);
    names.name.mockClear();
    const second = (await build([...rows, ...more]))!;
    const again = second.tastes.find(({ id }) => id === funny.id)!;
    expect(titles(again)).toHaveLength(5);
    expect(again).toMatchObject({ name: 'Named funny', hidden: true });
    expect(names.name.mock.calls[0][0].every(({ namedFor }) => namedFor !== null)).toBe(true);
  });

  it('answers 404 for a taste that is not this reader’s', async () => {
    const { build, know, service } = await setup();
    const rows = rowsOf('funny', 3);
    know(rows);
    const [{ id }] = (await build(rows))!.tastes;
    await expect(service.setHidden(8, id, true)).rejects.toThrow(NotFoundException);
    expect((await service.setHidden(7, id, true)).hidden).toBe(true);
  });

  it('queues books without a record as the reader’s own, liked first, with what the build knew of them', async () => {
    const { build, know, feel } = await setup();
    const rows = rowsOf('funny', 2);
    know(rows);
    const disliked = readingRow('grim bad', { status: 'abandoned' });
    const liked = readingRow('grim 1', { rating: 4, ratedAt: NOW, description: '<p>From the library</p>' });
    const matched = readingRow('grim 2', { rating: 3.5, ratedAt: NOW });
    const queued: QueuedFeelBook = {
      title: 'grim 2',
      authors: matched.authors,
      description: 'From Audible',
      genres: [],
      audibleId: 'B000000001',
      own: true,
    };
    await build([disliked, ...rows, liked, matched], [queued, { ...queued, description: 'Later copy' }]);
    const [books] = feel.queue.mock.calls[0];
    expect(books.map(({ title, description, own }) => [title, description, own])).toEqual([
      ['grim 1', 'From the library', true],
      ['grim 2', 'From Audible', true],
      ['grim bad', null, true],
    ]);
  });

  it('keeps the saved tastes when a step fails or no record can be read', async () => {
    const { build, know, embed, feel, names, store } = await setup();
    const rows = rowsOf('funny', 3);
    const more = rowsOf('grim', 3);
    know([...rows, ...more]);
    const saved = await build(rows);
    store.save.mockClear();
    embed.mockRejectedValueOnce(new Error('model down'));
    expect(await build([...rows, ...more])).toEqual(saved);
    feel.records.mockResolvedValueOnce(new Map());
    expect(await build([...rows, ...more])).toEqual(saved);
    feel.profiles.mockResolvedValueOnce(new Map());
    expect(await build([...rows, ...more])).toEqual(saved);
    names.name.mockRejectedValueOnce(new Error('odd'));
    expect(await build([...rows, ...more])).toEqual(saved);
    expect(store.save).not.toHaveBeenCalled();
    expect((await build([...rows, ...more]))!.tastes.length).toBeGreaterThan(1);
  });

  it('lets a failed feel read through for picks, and keeps the saved tastes without picks', async () => {
    const { build, know, service, feel, store } = await setup();
    const rows = rowsOf('funny', 3);
    know(rows);
    const saved = await build(rows);
    store.save.mockClear();
    const failed = new FeelReadError(new Error('database down'));
    for (const read of [feel.recordsStrict, feel.profilesStrict]) {
      read.mockRejectedValueOnce(failed);
      await expect(service.workOut(7, rows, [], [], NOW, true)).rejects.toBe(failed);
    }
    feel.recordsStrict.mockClear();
    feel.profilesStrict.mockClear();
    feel.records.mockResolvedValueOnce(new Map());
    expect(await build(rows)).toEqual(saved);
    expect(feel.recordsStrict).not.toHaveBeenCalled();
    expect(feel.profilesStrict).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('fails a strict build whose reviews cannot be read, and keeps the saved tastes otherwise', async () => {
    const reviews = { readForUser: vi.fn(() => [] as never[]) };
    const { build, know, service, store } = await setup(true, reviews);
    const rows = rowsOf('funny', 3);
    know(rows);
    const saved = await build(rows);
    store.save.mockClear();
    reviews.readForUser.mockImplementation(() => {
      throw new Error('Could not read review evidence');
    });
    await expect(service.workOut(7, rows, [], [], NOW, true)).rejects.toThrow('Could not read review evidence');
    expect((await service.workOut(7, rows, [], [], NOW))?.tastes).toEqual(saved);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('does not measure a fit from a failed feel read', async () => {
    const { service, feel } = await setup();
    for (const read of [feel.recordsStrict, feel.profilesStrict]) {
      read.mockRejectedValueOnce(new FeelReadError(new Error('database down')));
      await expect(service.fitBooks([])).rejects.toThrow('database down');
    }
  });

  it('gives no answer when the saved tastes cannot be read either, so the saved page is not replaced', async () => {
    const { service, store } = await setup();
    store.find = () => Promise.reject(new Error('database down'));
    await expect(service.workOut(7, [], [], [], NOW)).rejects.toThrow('database down');
  });

  it('keeps the saved tastes when under four in five of the books they were judged on still have a record', async () => {
    const { build, know, records, store } = await setup();
    const rows = [...rowsOf('funny', 5), ...rowsOf('grim', 5)];
    know(rows);
    const saved = (await build(rows))!;
    expect(saved.judged).toHaveLength(10);
    store.save.mockClear();
    for (const row of rows.slice(0, 3)) records.delete(workKey(row));
    expect(await build(rows)).toEqual(saved);
    expect(store.save).not.toHaveBeenCalled();
    expect(vi.mocked(Logger.prototype.log).mock.lastCall![0]).toMatch(/\[discover\.tastes\] \[end\] .* lost=3 - too few records/);
    // The reader no longer likes two of the three, so only one is missing.
    expect((await build(rows.slice(2)))!.judged).toHaveLength(7);
  });

  it('keeps the saved tastes when too many records say only what a book is about, or have no vectors', async () => {
    const { build, know, records, store, vectors } = await setup();
    const rows = [...rowsOf('funny', 5), ...rowsOf('grim', 5)];
    know(rows);
    const saved = structuredClone(await build(rows));
    store.save.mockClear();
    const full = rows.slice(0, 3).map((row) => [workKey(row), records.get(workKey(row))!] as const);
    for (const [key, known] of full) records.set(key, { ...known, known: 'blurb', appeal: [] });
    expect(await build(rows)).toEqual(saved);
    for (const [key, known] of full) records.set(key, known);
    without(vectors, new Set(full.map(([key]) => key)));
    expect(await build(rows)).toEqual(saved);
    expect(store.save).not.toHaveBeenCalled();
    expect(vi.mocked(Logger.prototype.log).mock.lastCall![0]).toContain('lost=3 - too few records');
  });

  it('keeps a saved book in its place while only its vectors are missing', async () => {
    const { build, know, vectors } = await setup();
    const rows = [...rowsOf('funny', 5), ...rowsOf('grim', 5), readingRow('cosy 0', { rating: 5, ratedAt: NOW })];
    know(rows);
    const saved = structuredClone(await build(rows))!;
    const shape = (tastes: SavedTaste[]) => tastes.map((taste) => [taste.id, titles(taste), taste.strength]).sort(([a], [b]) => (a < b ? -1 : 1));
    const lost = without(vectors, new Set([workKey(rows[1])]));
    const second = structuredClone(await build(rows))!;
    expect(shape(second.tastes)).toEqual(shape(saved.tastes));
    expect(second.unknown).toEqual([]);
    expect(second.judged!.toSorted()).toEqual(saved.judged!.toSorted());
    lost.clear();
    expect(shape((await build(rows))!.tastes)).toEqual(shape(saved.tastes));
    // A taste of that one book stays too.
    lost.add(workKey(rows[10]));
    expect(shape((await build(rows))!.tastes)).toEqual(shape(saved.tastes));
  });

  it('saves more tastes than are shown, so a second build moves nothing and hiding one lets the next one up', async () => {
    const { build, records, service } = await setup();
    const kinds = Array.from({ length: 15 }, (_, i) => `kind${i}`);
    const rows = kinds.flatMap((kind) => rowsOf(kind, 2));
    for (const row of rows) {
      const [kind] = row.title.split(' ');
      records.set(workKey(row), record([`${kind} jokes`, `${kind} crew`, `${kind} pace`], [], { about: `About ${kind}.` }));
    }
    const first = structuredClone(await build(rows))!;
    expect(first.tastes).toHaveLength(15);
    const before = await service.list(7);
    expect(before.tastes).toHaveLength(12);
    expect(before.alone).toHaveLength(6);
    const second = (await build(rows))!;
    expect(second).toEqual(first);
    await service.setHidden(7, first.tastes[0].id, true);
    const { tastes, alone } = await service.list(7);
    expect(tastes.filter(({ hidden }) => !hidden).map(({ id }) => id)).toEqual(first.tastes.slice(1, 13).map(({ id }) => id));
    expect(alone).toHaveLength(4);
  });

  it('hides saved tastes while ranking is off and still accepts visibility updates', async () => {
    const { build, know, memory, service } = await setup();
    const rows = rowsOf('funny', 3);
    know(rows);
    const saved = (await build(rows))!;
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: TEST_MODEL });
    expect(await service.list(7)).toEqual({ tastes: [], alone: [], unknown: [], builtAt: null });
    expect(await service.setHidden(7, saved.tastes[0].id, true)).toMatchObject({ hidden: true });
    expect(await service.list(7)).toEqual({ tastes: [], alone: [], unknown: [], builtAt: null });
  });

  it('lists a book once after two saved volumes became one book', async () => {
    const { build, know, store } = await setup();
    const rows = [...rowsOf('funny', 3), ...rowsOf('grim', 4)];
    const volume = readingRow('funny first', { seriesName: 'Tin Men', seriesIndex: '1', rating: 5, ratedAt: NOW });
    know([...rows, volume]);
    const saved = (await build([...rows, volume]))!;
    const holder = ({ core }: SavedTaste) => core.some(({ title }) => title === 'funny first');
    const { core } = saved.tastes.find(holder)!;
    const own = core.find(({ title }) => title === 'funny first')!;
    core.push({ ...own, key: 'later', title: 'funny later' });
    await store.save(7, saved, NOW);
    expect(titles((await build([...rows, volume]))!.tastes.find(holder)!)).toEqual(['funny 0', 'funny 1', 'funny 2', 'funny first']);
  });

  it('works out the tastes though the model will not take one book', async () => {
    const { build, know, embed, records } = await setup();
    const rows = [...rowsOf('funny', 3), ...rowsOf('grim', 3)];
    know(rows);
    records.set(workKey(rows[0]), record(['forbidden', ...PRAISE.funny]));
    embed.mockImplementation((texts: string[]) =>
      texts.includes('forbidden') ? Promise.reject(new AiError('bad-request', 'refused')) : Promise.resolve(texts.map((text) => textVector(text))),
    );
    const built = (await build(rows))!;
    expect(built.tastes.map(titles).sort()).toEqual([
      ['funny 1', 'funny 2'],
      ['grim 0', 'grim 1', 'grim 2'],
    ]);
    expect(built.unknown.map(({ title }) => title)).toEqual(['funny 0']);
  });

  it('saves the same tastes when nothing changed, and still when a book of another kind arrives', async () => {
    const { build, know } = await setup();
    const rows = [...rowsOf('funny', 5), ...rowsOf('grim', 4), ...rowsOf('cosy', 1)];
    const more = rowsOf('cosy', 2, 1);
    know([...rows, ...more]);
    const first = structuredClone(await build(rows))!;
    expect((await build(rows))!.tastes).toEqual(first.tastes);
    const third = (await build([...rows, ...more]))!;
    for (const { id, core } of first.tastes) {
      const again = third.tastes.find((taste) => taste.id === id)!;
      if (!core[0].title.startsWith('cosy')) expect(titles(again)).toEqual(titles({ core }));
    }
  });

  it('finds a saved taste book by its series once an earlier volume speaks for it', async () => {
    const { build, know } = await setup();
    const rows = rowsOf('funny', 4);
    const series = { seriesName: 'Tin Men', rating: 5, ratedAt: NOW };
    const second = readingRow('funny second', { ...series, seriesIndex: '2' });
    const first = readingRow('funny first', { ...series, seriesIndex: '1' });
    know([...rows, second, first, ...rowsOf('grim', 4)]);
    const before = (await build([...rows, second, ...rowsOf('grim', 4)]))!;
    const after = (await build([...rows, second, first, ...rowsOf('grim', 4)]))!;
    const holder = (tastes: SavedTaste[], title: string) => tastes.find(({ core }) => core.some((work) => work.title === title))?.id;
    expect(holder(before.tastes, 'funny second')).toBeDefined();
    expect(holder(after.tastes, 'funny first')).toBe(holder(before.tastes, 'funny second'));
  });

  it('brings a hidden taste back hidden after builds without it', async () => {
    const { build, know, service } = await setup();
    const [funny, rest] = [rowsOf('funny', 3), [...rowsOf('grim', 3), ...rowsOf('cosy', 3)]];
    know([...funny, ...rest]);
    const hidden = (await build([...funny, ...rest]))!.tastes.find(({ name }) => name === 'Named funny')!;
    await service.setHidden(7, hidden.id, true);
    for (let i = 0; i < 2; i++) expect((await build(rest))!.tastes.map(({ name }) => name).sort()).toEqual(['Named cosy', 'Named grim']);
    expect((await build([...funny, ...rest]))!.tastes.find(({ id }) => id === hidden.id)).toMatchObject({ hidden: true, name: 'Named funny' });
  });

  it('reads no sample for a reader who likes nothing', async () => {
    const { build, know, commonness, embed } = await setup();
    const disliked = readingRow('grim bad', { status: 'abandoned' });
    know([disliked]);
    const asked = vi.spyOn(commonness, 'forGrouping');
    expect(await build([disliked])).toMatchObject({ tastes: [], alone: [], unknown: [] });
    expect(asked).not.toHaveBeenCalled();
    expect(embed).not.toHaveBeenCalled();
  });

  it('asks for new picks after a change of a taste only while picks use tastes', async () => {
    const { build, know, service, discover, memory } = await setup();
    const rows = rowsOf('funny', 3);
    know(rows);
    const [{ id }] = (await build(rows))!.tastes;
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: TEST_MODEL });
    await service.setHidden(7, id, true);
    expect(discover.markDue).not.toHaveBeenCalled();
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: true, connectionId: 1, model: 'vendor/embed-8b' });
    await service.setHidden(7, id, false);
    expect(discover.markDue).toHaveBeenCalledExactlyOnceWith(7, expect.any(Date));
  });

  it('groups a reader the same whatever other books are known', async () => {
    const { build, know, memory, vectors } = await setup();
    const rows = [...rowsOf('funny', 30), ...rowsOf('grim', 30)];
    know(rows);
    const shape = (tastes: SavedTaste[]) => tastes.map(({ core, also, strength }) => ({ core, also, strength }));
    const before = shape((await build(rows))!.tastes);
    const others = Array.from({ length: 200 }, (_, i) => {
      const work = { title: `Other ${i}`, authors: ['Someone'] };
      return { work, seriesName: null, record: record(['dry jokes', `only ${i}`, 'bleak war'], [], { about: `Other ${i}.` }) };
    });
    for (const { work, record: saved } of others) await memory.set('feel', FEEL_PROFILES, workKey(work), { record: saved });
    await vectors.fill(others);
    expect(shape((await build(rows))!.tastes)).toEqual(before);
  });

  it('takes a book’s shelves from its record and the library’s genres', async () => {
    const { build, know, records, service, memory } = await setup();
    const rows = Array.from({ length: 60 }, (_, i) => readingRow(`funny ${i}`, { rating: 5, ratedAt: NOW, genres: i ? [] : ['Epic Fantasy'] }));
    know(rows);
    records.set(workKey(rows[1]), { ...records.get(workKey(rows[1]))!, tags: ['heist', 'crime'] });
    for (const [key, known] of records) await memory.set('feel', FEEL_PROFILES, key, { record: known });
    await build(rows);
    const { books } = (await service.fitBooks(rows.map((row) => ({ ...row, key: workKey(row), row }))))!;
    expect(rows.slice(0, 3).map((row) => books.get(workKey(row))!.shelves)).toEqual([new Set(['speculative']), new Set(['thriller']), null]);
  });

  it('builds privately for one reader and reuses the shared objects unchanged for the next reader', async () => {
    const evidence = new Map<number, MyReviewEvidence[]>();
    const enabled = new Set([1, 2]);
    const readForUser = vi.fn((id: number) => (enabled.has(id) ? (evidence.get(id) ?? []) : []));
    const { know, records, service, memory, vectors } = await setup(true, { readForUser });
    const rows = [...rowsOf('funny', 30), ...rowsOf('grim', 30)].map((row, i) => ({ ...row, bookId: i + 1 }));
    know(rows);
    for (const [key, known] of records) await memory.set('feel', FEEL_PROFILES, key, { record: known });
    const fitted = rows.map((row) => ({ ...row, key: workKey(row), row }));
    await vectors.fill(fitted.map((row) => ({ work: row, seriesName: null, record: records.get(row.key)! })));
    const sharedVectors = await vectors.load(fitted.map((row) => ({ work: row, seriesName: null, record: records.get(row.key)! })));
    vi.spyOn(vectors, 'load').mockResolvedValue(sharedVectors);
    const snapshot = structuredClone({ records, sharedVectors });
    const base = await service.fitBooks(fitted);
    const first = fitted[0];
    evidence.set(1, [
      {
        bookId: first.bookId,
        workKey: first.key,
        confirmed: [],
        contradicted: ['dry jokes'],
        named: [{ text: 'silent contests', letter: null }],
        moods: {},
        characters: {},
        vectorModel: { connectionId: 1, model: TEST_MODEL },
        namedVectors: [textVector('silent contests')],
      },
    ]);
    const one = (await service.workOut(1, rows, [], [], NOW))!;
    const personal = await service.fitBooks(fitted, one.sample, one.reviews);
    expect(personal?.books.get(first.key)).not.toEqual(base?.books.get(first.key));
    expect(personal?.books.get(fitted[1].key)).toEqual(base?.books.get(fitted[1].key));
    const two = (await service.workOut(2, rows, [], [], NOW))!;
    expect(await service.fitBooks(fitted, two.sample, two.reviews)).toEqual(base);
    expect({ records, sharedVectors }).toEqual(snapshot);
    const builtWithoutReviews = await service.build(2, rows, [], [], NOW);
    enabled.delete(1);
    const off = (await service.workOut(1, rows, [], [], NOW))!;
    expect(await service.fitBooks(fitted, off.sample, off.reviews)).toEqual(base);
    expect(off.tastes?.tastes.map(titles).sort()).toEqual(builtWithoutReviews?.tastes.map(titles).sort());
    expect(readForUser.mock.calls).toEqual([[1], [2], [2], [1]]);
  });

  it('does nothing without a matching model', async () => {
    const { build, feel, store } = await setup(false);
    expect(await build(rowsOf('funny', 3))).toBeNull();
    expect(feel.records).not.toHaveBeenCalled();
    expect(feel.queue).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });
});

describe('ReaderTastesService while the new engine is off', () => {
  it('marks the books it asks records for, and asks for none once switched off since the tastes were worked out', async () => {
    const made = await setup();
    const rows = rowsOf('funny', 3);
    const missing = rows.map((row) => ({ ...row, key: workKey(row), verdict: 1 })) as never;
    await made.service.queueMissing({ missing }, rows, []);
    expect(made.feel.queue.mock.calls[0][0].map(({ queuedWhileOn }) => queuedWhileOn)).toEqual([true, true, true]);
    made.feel.matching.mockResolvedValue(false);
    await made.service.queueMissing({ missing }, rows, []);
    expect(made.feel.queue).toHaveBeenCalledOnce();
  });

  it('works nothing out and asks for nothing, though a model is chosen', async () => {
    const made = await setup();
    await made.memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: TEST_MODEL });
    expect(await made.build([readingRow('Alpha One', { rating: 5 })])).toBeNull();
    expect(made.embed).not.toHaveBeenCalled();
    expect(made.names.name).not.toHaveBeenCalled();
    expect(made.feel.records).not.toHaveBeenCalled();
    expect(made.feel.queue).not.toHaveBeenCalled();
    expect(made.store.save).not.toHaveBeenCalled();
  });
});
