import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, expect, it, vi } from 'vitest';

import { changeTestReviews } from './test-reviews';

const { connect, end, query, release } = vi.hoisted(() => ({ connect: vi.fn(), end: vi.fn(), query: vi.fn(), release: vi.fn() }));
vi.mock('pg', () => ({
  Pool: class {
    connect = connect;
    end = end;
  },
}));
const URL = 'postgres://localhost:5432/bookorbit_discover_replay';

beforeEach(() => {
  vi.resetAllMocks();
  connect.mockResolvedValue({ query, release });
  end.mockResolvedValue(undefined);
});

it('verifies the configured and connected database before writing', async () => {
  await expect(changeTestReviews(['remove', '7'], 'postgres://localhost:5432/bookorbit')).rejects.toThrow('reads only the test copy');
  expect(connect).not.toHaveBeenCalled();
  query.mockResolvedValueOnce({ rows: [{ name: 'bookorbit', read_only: 'on' }] });
  await expect(changeTestReviews(['remove', '7'], URL)).rejects.toThrow('Could not update invented notes');
  expect(query).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it('writes only prefixed notes, skips existing rows and deletes by reader and marker', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'test-reviews-'));
  const path = join(folder, '[TEST] notes.json');
  try {
    writeFileSync(path, JSON.stringify([{ bookId: 18, text: 'The bells woke up the clock.' }]));
    let tagged = 0;
    const writes: string[] = [];
    query.mockImplementation((statement: string | { text: string }, params: unknown[]) => {
      const sql = typeof statement === 'string' ? statement : statement.text;
      if (sql.includes('current_database')) return Promise.resolve({ rows: [{ name: 'bookorbit_discover_replay', read_only: 'on' }] });
      if (sql.startsWith('select count')) {
        if (params[0] !== 7 || params[1] !== '[TEST] %') throw new Error('Unscoped count');
        return Promise.resolve({ rows: [[tagged]] });
      }
      if (sql.startsWith('insert')) {
        if (!sql.includes('on conflict do nothing') || params[0] !== 7 || params[1] !== 18 || !String(params[2]).startsWith('[TEST] ')) {
          throw new Error('Unsafe insert');
        }
        tagged = 1;
        writes.push('add');
      }
      if (sql.startsWith('delete')) {
        if (params[0] !== 7 || params[1] !== '[TEST] %') throw new Error('Unscoped delete');
        tagged = 0;
        writes.push('remove');
      }
      return Promise.resolve({ rows: [] });
    });
    await expect(changeTestReviews(['add', '7', path], URL)).resolves.toEqual({ before: 0, after: 1 });
    await expect(changeTestReviews(['add', '7', path], URL)).resolves.toEqual({ before: 1, after: 1 });
    await expect(changeTestReviews(['remove', '7'], URL)).resolves.toEqual({ before: 1, after: 0 });
    expect(writes).toEqual(['add', 'add', 'remove']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
