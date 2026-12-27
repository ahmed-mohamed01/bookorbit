import { createHash } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import type { StoredDiscoveryWork } from '../../../db/schema';
import { DiscoverRepository } from '../../discover/discover.repository';
import { workKey } from '../pipeline/work-identity';
import { ReaderStateRepository } from './reader-state.repository';

const userId = 42;
const book = { workKey: 'a'.repeat(32), title: 'A Book: A Novel', authors: ['Á. Writer'], coverUrl: 'https://example.org/book.jpg' };
const hash = createHash('sha256').update('a book|a writer').digest('hex');
const audibleBook = { ...book, audibleId: 'B08G9PRS1K' };

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const db = drizzle({ client: { query } as never });
  const statement = (index: number) => {
    const [config, args] = query.mock.calls[index];
    return { text: config.text.replace(/\s+/g, ' ').trim(), args };
  };
  return { state: new ReaderStateRepository(db), upstream: new DiscoverRepository(db as never), query, statement };
}

describe('ReaderStateRepository', () => {
  it('saves only in the fork and clears both dismissals when no Audible link can be stored', async () => {
    const { state, query, statement } = setup();
    await state.saveBook(userId, book);
    expect(query.mock.calls.map(([config]) => config.text)).toEqual([
      'begin',
      expect.stringContaining('insert into "discover_saved_books"'),
      expect.stringContaining('delete from "discovery_dismissals"'),
      expect.stringContaining('delete from "discover_dismissals"'),
      'commit',
    ]);
    expect(statement(1).args).toEqual(expect.arrayContaining([userId, book.workKey, hash, book.coverUrl]));
    expect(statement(2).args).toEqual([userId, hash]);
    expect(statement(3).args).toEqual([userId, hash, book.workKey]);
  });

  it('upserts both stores in one transaction with a valid Audible id and keeps the original save time', async () => {
    const { state, statement, query } = setup();
    await state.saveBook(userId, { ...book, audibleId: 'B08G9PRS1K', seriesName: 'A Series', seriesIndex: '2' });
    expect(query.mock.calls.map(([config]) => config.text)).toEqual([
      'begin',
      expect.stringContaining('insert into "discover_saved_books"'),
      expect.stringContaining('insert into "discovery_saved"'),
      expect.stringContaining('delete from "discovery_dismissals"'),
      expect.stringContaining('delete from "discover_dismissals"'),
      'commit',
    ]);
    const upstream = statement(2);
    expect(upstream.text).toContain('on conflict ("user_id","work_hash") do update');
    expect(upstream.text.split('do update')[1]).not.toContain('created_at');
    expect(upstream.args.slice(0, 2)).toEqual([userId, hash]);
    expect(JSON.parse(String(upstream.args[2]))).toEqual({
      workKey: 'a book|a writer',
      title: book.title,
      authors: book.authors,
      coverUrl: null,
      coverShape: 'square',
      links: [{ source: 'audible', id: 'B08G9PRS1K' }],
      seriesName: 'A Series',
      seriesIndex: '2',
    });
  });

  it('rolls back the fork save if the upstream upsert fails', async () => {
    const { state, query } = setup();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('write failed'));
    await expect(state.saveBook(userId, { ...book, audibleId: 'B08G9PRS1K' })).rejects.toThrow();
    expect(query.mock.lastCall?.[0].text).toBe('rollback');
  });

  it.each([undefined, 'B08G9PRS1K'])('hides in both stores with Audible id %s', async (audibleId) => {
    const { state, query, statement } = setup();
    await state.hideBook(userId, { ...book, audibleId });
    expect(query.mock.calls.map(([config]) => config.text)).toEqual([
      'begin',
      expect.stringContaining('insert into "discover_dismissals"'),
      expect.stringContaining('insert into "discovery_dismissals"'),
      expect.stringContaining('delete from "discovery_saved"'),
      expect.stringContaining('delete from "discover_saved_books"'),
      expect.stringContaining('delete from "discover_likes"'),
      'commit',
    ]);
    expect(statement(1).args).toEqual(expect.arrayContaining([userId, book.workKey, hash, book.coverUrl]));
    const args = statement(2).args;
    expect(args.slice(0, 3)).toEqual([userId, hash, 'hidden']);
    if (audibleId) expect(JSON.parse(String(args[3])).links).toEqual([{ source: 'audible', id: audibleId }]);
    else expect(args[3]).toBeNull();
    expect(statement(3).args).toEqual([userId, hash]);
    // A row saved before hashes were stored still goes, by its work key.
    expect(statement(4).args).toEqual([userId, hash, book.workKey]);
  });

  it.each([
    ['a fork dismissal', (state: ReaderStateRepository) => state.hideBook(userId, book)],
    ['an upstream unsave', (_state: ReaderStateRepository, upstream: DiscoverRepository) => upstream.setSaved(userId, hash, null)],
  ] as const)('removes a fork-saved book from Saved after %s', async (_action, remove) => {
    const { state, upstream, query } = setup();
    state.onModuleInit();
    const saved = new Map<string, { workKey: string | null; hash: string }>();
    query.mockImplementation(({ text }, args) => {
      if (text.startsWith('insert into "discover_saved_books"')) saved.set('discover_saved_books', { workKey: book.workKey, hash });
      if (text.startsWith('insert into "discovery_saved"')) saved.set('discovery_saved', { workKey: null, hash });
      const table = /^delete from "(discover_saved_books|discovery_saved)"/.exec(text)?.[1];
      if (table && args[0] === userId && args[1] === hash) saved.delete(table);
      return Promise.resolve({ rows: text.includes('union all') ? [...saved.values()] : [] });
    });
    await state.saveBook(userId, audibleBook);
    expect((await state.savedBooks(userId, [book]))(book)).toBe(true);
    await remove(state, upstream);
    expect((await state.savedBooks(userId, [book]))(book)).toBe(false);
  });

  it('cleans up the matching fork rows when upstream saves, hides, and unhides', async () => {
    const { state, upstream, query } = setup();
    state.onModuleInit();
    const work: StoredDiscoveryWork = {
      workKey: 'a book|a writer',
      title: book.title,
      authors: book.authors,
      coverUrl: null,
      coverShape: 'square',
      links: [{ source: 'audible', id: audibleBook.audibleId }],
    };
    const actions = [
      { write: () => upstream.setSaved(userId, hash, work), table: 'discover_dismissals' },
      { write: () => upstream.setDismissal(userId, hash, { reason: 'hidden', work }), table: 'discover_saved_books' },
      { write: () => upstream.setDismissal(userId, hash, null), table: 'discover_dismissals' },
    ];
    for (const { write, table } of actions) {
      query.mockClear();
      await write();
      expect(query.mock.calls[0]?.[0].text).toBe('begin');
      expect(query.mock.calls.at(-2)).toEqual([
        expect.objectContaining({ text: `delete from "${table}" where ("${table}"."user_id" = $1 and "${table}"."upstream_hash" = $2)` }),
        [userId, hash],
      ]);
      expect(query.mock.lastCall?.[0].text).toBe('commit');
    }
  });

  it.each([
    ['saved', 'discover_saved_books', 'discovery_saved'],
    ['hidden', 'discover_dismissals', 'discovery_dismissals'],
  ] as const)('removes the %s work in both stores using its persisted hash', async (kind, fork, upstream) => {
    const { state, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [[hash, book.title, book.authors]] });
    await state.removeBook(userId, book.workKey, kind);
    expect(statement(1).text).toContain(`from "${fork}"`);
    expect(statement(1).args).toEqual([userId, book.workKey]);
    expect(statement(2).text).toContain(`delete from "${fork}"`);
    expect(statement(2).args).toEqual([userId, book.workKey, hash]);
    expect(statement(3).text).toContain(`delete from "${upstream}"`);
    expect(statement(3).args).toEqual([userId, hash]);
  });

  it('unsaves an upstream-only book when called with the For you work key', async () => {
    const { state, query, statement } = setup();
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [[hash, book]] });
    await state.removeBook(userId, workKey(book), 'saved');
    expect(statement(2).text).toContain('from "discovery_saved"');
    expect(statement(2).args[0]).toBe(userId);
    expect(statement(4).args).toEqual([userId, hash]);
  });

  it('filters upstream dismissals and mutes in one batch and normalizes the key when unmuting', async () => {
    const { state, query, statement } = setup();
    query.mockResolvedValueOnce({
      rows: [
        { kind: 'hidden', key: hash },
        { kind: 'author', key: 'francois' },
        { kind: 'series', key: 'the saga' },
      ],
    });
    const hide = await state.upstreamFilters(userId);
    expect(hide(book)).toBe(true);
    expect(hide({ title: 'Other', authors: ['François'] })).toBe(true);
    expect(hide({ title: 'Other', authors: ['Another', 'François'] })).toBe(true);
    expect(hide({ title: 'Other', authors: ['Another'], seriesName: 'The Saga!' })).toBe(true);
    expect(query).toHaveBeenCalledOnce();
    expect(statement(0).args).toEqual([userId, userId]);
    await state.unmute(userId, 'author', ' François ');
    expect(statement(1).text).toContain('delete from "discovery_mutes" where');
    expect(statement(1).args).toEqual([userId, 'author', 'francois']);
    expect((await state.upstreamFilters(userId))({ title: 'Other', authors: ['François'] })).toBe(false);
  });

  it('paginates by newest across both saved tables after deduplicating by upstream hash', async () => {
    const { state, query, statement } = setup();
    const rows = [{ workKey: hash, title: book.title, authors: book.authors, at: '2026-12-26T12:00:00Z' }];
    query.mockResolvedValueOnce({ rows: [{ page: 2, pageCount: 3, books: rows }] });
    await expect(state.savedPage(userId, 2)).resolves.toEqual({ page: 2, pageCount: 3, books: rows });
    const { text, args } = statement(0);
    expect(text).toContain('from "discover_saved_books" f');
    expect(text).toContain('from "discovery_saved" where user_id');
    expect(text).toContain('select distinct on (hash)');
    expect(text).toContain('max(at) over work_group as newest from combined window work_group as (partition by hash)');
    expect(text).toMatch(/order by newest desc, "workKey" limit \$\d+ offset/);
    expect(args).toEqual([userId, userId, 50, 2, 50, 50]);
  });

  it('maps legacy dismissal keys at read time and omits upstream rows without a title', async () => {
    const { state, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [[book.workKey, book.title, book.authors]] });
    query.mockResolvedValueOnce({ rows: [{ page: 1, pageCount: 1, books: [] }] });
    await state.hiddenPage(userId, 1);
    expect(statement(0).text).toContain('"discover_dismissals"."upstream_hash" is null');
    expect(statement(1).text).toContain("nullif(work->>'title', '') is not null");
    expect(statement(1).args).toContain(JSON.stringify([{ key: book.workKey, hash }]));
  });
});
