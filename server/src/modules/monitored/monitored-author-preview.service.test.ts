import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonitoredWork } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { MonitoredAuthorPreviewService } from './monitored-author-preview.service';
import { CatalogFetchError } from './monitored-fetch-error';

const USER = { id: 7, isSuperuser: false } as RequestUser;
const VISIBLE = sql`visible`;
const CONFIGURED = { hardcover: { enabled: true, apiKey: 'key' } };

type Answer = { works: MonitoredWork[]; partial: boolean };

function work(id: string, patch: Partial<MonitoredWork> = {}): MonitoredWork {
  return {
    id,
    title: id,
    verdict: 'verified',
    flags: [],
    monitorState: 'monitoring',
    matchedBookId: null,
    matchedBookIds: {},
    ownedFormats: [],
    ...patch,
  } as MonitoredWork;
}

function make(works: MonitoredWork[] = [work('one'), work('two')]) {
  const catalog = {
    previewCatalog: vi.fn().mockResolvedValue({ works, partial: false }),
    // The library holds "one" as an ebook (book 11) and an audiobook (book 12).
    matchPreviewWorks: vi.fn((list: MonitoredWork[]) => {
      const one = list.find((w) => w.id === 'one');
      if (one) Object.assign(one, { matchedBookId: 11, matchedBookIds: { ebook: 11, audiobook: 12 }, ownedFormats: ['ebook', 'audiobook'] });
      return Promise.resolve();
    }),
  };
  const store = { visibleBooksCondition: vi.fn().mockResolvedValue(VISIBLE) };
  const configs = { forUser: vi.fn().mockResolvedValue(CONFIGURED) };
  const authors = { findIdByNormalizedName: vi.fn().mockResolvedValue(3) };
  const service = new MonitoredAuthorPreviewService(catalog as never, store as never, configs as never, authors as never);
  return { service, catalog, store, configs, authors };
}

describe('MonitoredAuthorPreviewService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('answers the books with what the library holds, and asks the providers once a day', async () => {
    const { service, catalog } = make();
    const first = await service.preview(USER, ' Casual  Farmer ', 3);
    expect(first).toMatchObject({ authorName: 'Casual Farmer', fetchState: 'idle', errorKind: null });
    expect(first.works.map((w) => [w.id, w.ownedFormats])).toEqual([
      ['one', ['ebook', 'audiobook']],
      ['two', []],
    ]);
    await service.preview(USER, 'casual farmer', 3);
    expect(catalog.previewCatalog).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(25 * 60 * 60 * 1000);
    await service.preview(USER, 'Casual Farmer', 3);
    expect(catalog.previewCatalog).toHaveBeenCalledTimes(2);
  });

  it('matches among the books the reader may see, on a copy of the shared list', async () => {
    const shared = [work('one')];
    const { service, catalog, store } = make(shared);
    await service.preview(USER, 'A');
    expect(store.visibleBooksCondition).toHaveBeenCalledWith(USER);
    expect(catalog.matchPreviewWorks).toHaveBeenCalledWith(expect.anything(), 3, VISIBLE);
    expect(shared[0].ownedFormats).toEqual([]);
  });

  it("keeps one reader's failure from another, whose own keys are tried", async () => {
    const { service, catalog } = make();
    let fail!: (error: Error) => void;
    catalog.previewCatalog.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const other = { ...USER, id: 8 };
    const asks = [service.preview(USER, 'A'), service.preview(other, 'A')];
    await vi.advanceTimersByTimeAsync(10);
    fail(new CatalogFetchError('auth_failed', null, new Error('401')));
    expect((await Promise.all(asks)).map((a) => a.fetchState)).toEqual(['failed', 'fetching']);
    expect(await service.preview(USER, 'A')).toMatchObject({ errorKind: 'auth_failed' });
    expect(catalog.previewCatalog).toHaveBeenCalledTimes(1);
    expect(await service.preview(other, 'A')).toMatchObject({ fetchState: 'idle' });
    expect(catalog.previewCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ ownerUserId: 8 }), CONFIGURED, expect.anything());
  });

  it('asks again within the hour when a source could not answer', async () => {
    const { service, catalog } = make();
    catalog.previewCatalog.mockResolvedValueOnce({ works: [work('one')], partial: true });
    expect((await service.preview(USER, 'A')).works).toHaveLength(1);
    vi.advanceTimersByTime(61 * 60 * 1000);
    await service.preview(USER, 'A');
    expect(catalog.previewCatalog).toHaveBeenCalledTimes(2);
  });

  it('leaves out works the reconciler doubts', async () => {
    const { service } = make([work('one'), work('junk', { verdict: 'suspect' })]);
    expect((await service.preview(USER, 'A')).works.map((w) => w.id)).toEqual(['one']);
  });

  it('looks the library author up by name when none was given', async () => {
    const { service, catalog, authors } = make();
    await service.preview(USER, 'A');
    expect(authors.findIdByNormalizedName).toHaveBeenCalledWith('A');
    expect(catalog.matchPreviewWorks).toHaveBeenCalledWith(expect.anything(), 3, VISIBLE);
  });

  it('answers "fetching" for a slow list, joins the running fetch and then has it', async () => {
    const { service, catalog } = make();
    let finish!: (answer: Answer) => void;
    catalog.previewCatalog.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = service.preview(USER, 'A');
    await vi.advanceTimersByTimeAsync(8000);
    expect(await first).toMatchObject({ fetchState: 'fetching', works: [] });
    const second = service.preview(USER, 'A');
    await vi.advanceTimersByTimeAsync(100);
    finish({ works: [work('one')], partial: false });
    expect((await second).works).toHaveLength(1);
    expect(catalog.previewCatalog).toHaveBeenCalledTimes(1);
  });

  it('says why a fetch failed, then lets a later ask try again', async () => {
    const { service, catalog } = make();
    catalog.previewCatalog.mockRejectedValueOnce(new CatalogFetchError('rate_limited', null, new Error('429')));
    expect(await service.preview(USER, 'A')).toMatchObject({ fetchState: 'failed', errorKind: 'rate_limited' });
    vi.advanceTimersByTime(16_000);
    expect(await service.preview(USER, 'A')).toMatchObject({ fetchState: 'idle' });
  });

  it('asks nobody without a Hardcover key', async () => {
    const { service, catalog, configs } = make();
    configs.forUser.mockResolvedValue({ hardcover: { enabled: false, apiKey: '' } });
    expect(await service.preview(USER, 'A')).toMatchObject({ fetchState: 'failed', errorKind: 'not_configured' });
    expect(catalog.previewCatalog).not.toHaveBeenCalled();
  });

  it('runs two fetches at a time and hands a freed slot to the next', async () => {
    const { service, catalog } = make();
    const finishes: Array<(answer: Answer) => void> = [];
    catalog.previewCatalog.mockImplementation(() => new Promise((resolve) => finishes.push(resolve)));
    const asks = ['A', 'B', 'C'].map((name) => service.preview(USER, name));
    await vi.advanceTimersByTimeAsync(10);
    expect(finishes).toHaveLength(2);
    finishes[0]({ works: [work('one')], partial: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(finishes).toHaveLength(3);
    finishes.slice(1).forEach((finish) => finish({ works: [work('one')], partial: false }));
    expect((await Promise.all(asks)).map((a) => a.fetchState)).toEqual(['idle', 'idle', 'idle']);
  });
});
