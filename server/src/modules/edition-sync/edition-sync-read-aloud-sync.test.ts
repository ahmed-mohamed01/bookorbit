import { DatabaseSync } from 'node:sqlite';
import { getTableName, sql, type SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BookRepository } from '../book/book.repository';
import { resolveEditionSyncDecision, resolveEditionSyncOverrideForToggle, resolveEditionSyncSettings } from './edition-sync-policy';
import { EditionSyncRepository } from './edition-sync.repository';

type Case = {
  user: 'none' | 'off' | 'all' | 'selected';
  override: 'included' | 'excluded' | null;
  stored: 'auto' | 'disabled' | null;
  permission: boolean;
  readAlong: boolean;
};

const CASES: Case[] = (['none', 'off', 'all', 'selected'] as const).flatMap((user) =>
  ([null, 'included', 'excluded'] as const).flatMap((override) =>
    ([null, 'auto', 'disabled'] as const).flatMap((stored) =>
      [true, false].flatMap((permission) => [true, false].map((readAlong) => ({ user, override, stored, permission, readAlong }))),
    ),
  ),
);

const dialect = new PgDialect();
// node:sqlite stands in for Postgres: the two statements use only what both read the same way.
const toSqlite = (query: SQL) => {
  const { sql: text, params } = dialect.sqlToQuery(query);
  const bindings = Object.fromEntries(params.map((param, index) => [`$${index + 1}`, typeof param === 'boolean' ? Number(param) : param]));
  return { sql: text, bindings: bindings as Record<string, string | number | null> };
};

describe('who syncs: the single-book path and the book list', () => {
  let db: DatabaseSync;
  beforeAll(() => {
    db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE users (id INTEGER, is_superuser INTEGER);
      CREATE TABLE user_permissions (user_id INTEGER, permission_name TEXT);
      CREATE TABLE edition_sync_user_settings (user_id INTEGER, enabled INTEGER, book_sync_mode TEXT);
      CREATE TABLE edition_sync_book_overrides (user_id INTEGER, book_id INTEGER, sync_override TEXT);
      CREATE TABLE book_files (book_id INTEGER, role TEXT, format TEXT, media_overlay_available INTEGER);
      CREATE TABLE user_book_read_aloud_sync_settings (user_id INTEGER, book_id INTEGER, mode TEXT);
      CREATE TABLE books (id INTEGER);
    `);
  });
  afterAll(() => db.close());

  function arrange(state: Case) {
    for (const table of [
      'users',
      'user_permissions',
      'edition_sync_user_settings',
      'edition_sync_book_overrides',
      'book_files',
      'user_book_read_aloud_sync_settings',
      'books',
    ])
      db.exec(`DELETE FROM ${table}`);
    db.exec('INSERT INTO users VALUES (7, 0)');
    db.exec('INSERT INTO books VALUES (10)');
    if (state.permission) db.exec("INSERT INTO user_permissions VALUES (7, 'edition_sync')");
    if (state.user !== 'none')
      db.prepare('INSERT INTO edition_sync_user_settings VALUES (7, ?, ?)').run(
        state.user === 'off' ? 0 : 1,
        state.user === 'selected' ? 'selected_only' : 'all_eligible',
      );
    if (state.override) db.prepare('INSERT INTO edition_sync_book_overrides VALUES (7, 10, ?)').run(state.override);
    if (state.stored) db.prepare('INSERT INTO user_book_read_aloud_sync_settings VALUES (7, 10, ?)').run(state.stored);
    db.prepare("INSERT INTO book_files VALUES (10, 'content', 'epub', ?)").run(state.readAlong ? 1 : 0);
  }

  function repository(state: Case) {
    const execute = vi.fn((query: SQL) => {
      const { sql, bindings } = toSqlite(query);
      return Promise.resolve({ rows: db.prepare(sql).all(bindings) });
    });
    const limit = () => Promise.resolve(state.stored ? [{ mode: state.stored }] : []);
    const select = () => ({ from: () => ({ where: () => ({ limit }) }) });
    return new EditionSyncRepository({ execute, select } as never);
  }

  /** The `enabled` column of the list statement, evaluated on the same rows. */
  async function listEnabled(state: Case) {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const settings = resolved(state);
    await new EditionSyncRepository({ execute } as never).listBooks(
      { id: 7, isSuperuser: false } as never,
      null,
      { effectiveEnabled: settings.effectiveEnabled, bookSyncMode: settings.bookSyncMode } as never,
      'all',
      undefined,
      0,
    );
    const query = execute.mock.calls.map(([sql]) => toSqlite(sql as SQL)).find(({ sql }) => sql.includes('IS TRUE AS enabled'))!;
    const column = /\n\s*(\([\s\S]*?\) IS TRUE) AS enabled,/.exec(query.sql)![1]!;
    const used = Object.fromEntries(Object.entries(query.bindings).filter(([name]) => new RegExp(`\\${name}(?!\\d)`).test(column)));
    const row = db
      .prepare(
        `SELECT ${column} AS enabled FROM books b
         LEFT JOIN edition_sync_book_overrides o ON o.book_id = b.id AND o.user_id = 7
         LEFT JOIN user_book_read_aloud_sync_settings r ON r.book_id = b.id AND r.user_id = 7`,
      )
      .get(used) as { enabled: number };
    return row.enabled === 1;
  }

  function resolved(state: Case) {
    return resolveEditionSyncSettings({
      serverEnabled: true,
      hasPermission: state.permission,
      enabled: state.user !== 'off',
      bookSyncMode: state.user === 'selected' ? 'selected_only' : 'all_eligible',
    });
  }

  const optedOut = (state: Case) =>
    !state.readAlong && (state.user === 'off' || state.override === 'excluded' || (state.user === 'selected' && state.override !== 'included'));

  it('defaults to off only for an explicit opt-out, and a stored choice always wins', async () => {
    for (const state of CASES) {
      arrange(state);
      const expected = state.stored ?? (optedOut(state) ? 'disabled' : 'auto');
      await expect(repository(state).findReadAloudMode(7, 10), JSON.stringify(state)).resolves.toBe(expected);
    }
  });

  it("is what upstream's own lookup answers, which falls back to auto without the provider", async () => {
    for (const state of CASES) {
      arrange(state);
      const edition = repository(state);
      const limit = () => Promise.resolve(state.stored ? [{ mode: state.stored }] : []);
      const books = { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) };
      await expect(new BookRepository(books as never, undefined, undefined, edition).findReadAloudSyncMode(7, 10)).resolves.toBe(
        await edition.findReadAloudMode(7, 10),
      );
      await expect(new BookRepository(books as never).findReadAloudSyncMode(7, 10)).resolves.toBe(state.stored ?? 'auto');
    }
  });

  it('gives the book list and the single book the same answer', async () => {
    // Read-along books are not edition sync books, so neither path lists them.
    for (const state of CASES.filter((entry) => !entry.readAlong)) {
      arrange(state);
      const decision = resolveEditionSyncDecision({
        settings: resolved(state),
        eligible: true,
        override: state.override,
        readAloudMode: await repository(state).findReadAloudMode(7, 10),
      });
      expect(await listEnabled(state), JSON.stringify(state)).toBe(decision.syncEnabled);
    }
  });

  /** Runs the switch's own writes against the same rows the default reads. */
  function switchable() {
    const run = (query: SQL) => {
      const { sql, bindings } = toSqlite(query);
      return db.prepare(sql).all(bindings);
    };
    const where = (table: Table, condition: SQL) => run(sql`DELETE FROM ${sql.identifier(getTableName(table))} WHERE ${condition}`);
    const put = (table: Table, value: Record<string, unknown>) => {
      const name = getTableName(table);
      const column = name === 'edition_sync_book_overrides' ? 'sync_override' : 'mode';
      db.prepare(`DELETE FROM ${name} WHERE user_id = ? AND book_id = ?`).run(value.userId as number, value.bookId as number);
      db.prepare(`INSERT INTO ${name} (user_id, book_id, ${column}) VALUES (?, ?, ?)`).run(
        value.userId as number,
        value.bookId as number,
        (value.syncOverride ?? value.mode) as string,
      );
    };
    const tx = {
      delete: (table: Table) => ({ where: (condition: SQL) => Promise.resolve(where(table, condition)) }),
      insert: (table: Table) => ({ values: (value: Record<string, unknown>) => ({ onConflictDoUpdate: () => Promise.resolve(put(table, value)) }) }),
    };
    const select = () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(db.prepare('SELECT mode FROM user_book_read_aloud_sync_settings WHERE user_id = 7 AND book_id = 10').all()),
        }),
      }),
    });
    const execute = (query: SQL) => Promise.resolve({ rows: run(query) });
    return new EditionSyncRepository({ execute, select, transaction: (work: (inner: typeof tx) => Promise<void>) => work(tx) } as never);
  }

  const fresh: Case = { user: 'all', override: null, stored: null, permission: true, readAlong: false };
  const account = (enabled: number, mode: string) =>
    db.prepare('UPDATE edition_sync_user_settings SET enabled = ?, book_sync_mode = ?').run(enabled, mode);
  async function toggle(repo: EditionSyncRepository, syncEnabled: boolean, bookSyncMode: 'all_eligible' | 'selected_only') {
    await repo.setSyncChoice(7, 10, resolveEditionSyncOverrideForToggle(bookSyncMode, syncEnabled), syncEnabled);
  }

  it.each([
    ['an account-wide off', 0, 'all_eligible'],
    ['a switch to selected books only', 1, 'selected_only'],
  ])('lets %s reach a book that was switched on earlier', async (_name, enabled, mode) => {
    arrange(fresh);
    const repo = switchable();
    await toggle(repo, true, 'all_eligible');
    await expect(repo.findReadAloudMode(7, 10)).resolves.toBe('auto');

    account(enabled, mode);

    await expect(repo.findReadAloudMode(7, 10)).resolves.toBe('disabled');
  });

  it.each<[string, Partial<Case>, 'all_eligible' | 'selected_only']>([
    ['among selected books', { user: 'selected' }, 'selected_only'],
    ['among all books', {}, 'all_eligible'],
    ['with a read-along EPUB', { readAlong: true }, 'all_eligible'],
  ])('switches a book %s off and on again', async (_name, state, mode) => {
    arrange({ ...fresh, ...state });
    const repo = switchable();

    await toggle(repo, false, mode);
    await expect(repo.findReadAloudMode(7, 10)).resolves.toBe('disabled');
    await toggle(repo, true, mode);
    await expect(repo.findReadAloudMode(7, 10)).resolves.toBe('auto');
  });

  it("keeps the mode a reader sets through upstream's own switch over the default", async () => {
    arrange({ ...fresh, user: 'off', permission: false });
    const repo = switchable();
    await expect(repo.findReadAloudMode(7, 10)).resolves.toBe('disabled');

    db.exec("INSERT INTO user_book_read_aloud_sync_settings VALUES (7, 10, 'auto')");

    await expect(repo.findReadAloudMode(7, 10)).resolves.toBe('auto');
  });
});
