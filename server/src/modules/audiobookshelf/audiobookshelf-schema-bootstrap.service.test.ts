import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AudiobookshelfSchemaBootstrapService } from './audiobookshelf-schema-bootstrap.service';
import { AUDIOBOOKSHELF_SCHEMA_SQL } from './schema/audiobookshelf-schema';

type RepoMock = {
  findMissingTables: ReturnType<typeof vi.fn>;
  applySchemaStatements: ReturnType<typeof vi.fn>;
};

function createService(): { service: AudiobookshelfSchemaBootstrapService; repo: RepoMock } {
  const repo: RepoMock = {
    findMissingTables: vi.fn().mockResolvedValue([]),
    applySchemaStatements: vi.fn().mockResolvedValue(undefined),
  };
  const service = new AudiobookshelfSchemaBootstrapService(repo as never);
  return { service, repo };
}

describe('AudiobookshelfSchemaBootstrapService', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('checks tables, splits the embedded SQL, and applies each statement', async () => {
    const { service, repo } = createService();

    await service.onApplicationBootstrap();

    expect(repo.findMissingTables).toHaveBeenCalledWith(['audiobookshelf_user_settings', 'audiobookshelf_book_state']);
    expect(repo.applySchemaStatements).toHaveBeenCalledTimes(1);
    const statements = repo.applySchemaStatements.mock.calls[0]![0] as string[];
    const expectedCount = AUDIOBOOKSHELF_SCHEMA_SQL.split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean).length;
    expect(statements).toHaveLength(expectedCount);
    expect(statements.every((statement) => statement.length > 0 && !statement.includes('--> statement-breakpoint'))).toBe(true);
    expect(statements.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "audiobookshelf_user_settings"'))).toBe(true);
    expect(statements.some((statement) => statement.includes('CREATE TABLE IF NOT EXISTS "audiobookshelf_book_state"'))).toBe(true);
    expect(repo.findMissingTables.mock.invocationCallOrder[0]).toBeLessThan(repo.applySchemaStatements.mock.invocationCallOrder[0]!);
  });

  it('is silent when no tables are missing', async () => {
    const { service } = createService();

    await service.onApplicationBootstrap();

    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('only restores the missing upstream Audible ID index after migration 0158', async () => {
    const { service, repo } = createService();
    const migration = readFileSync(new URL('../../db/migrations/0158_add_book_metadata_edition_id_indexes.sql', import.meta.url), 'utf8');
    const upstreamIndex = migration
      .split('--> statement-breakpoint')
      .find((statement) => statement.includes('"bm_audible_id_idx"'))!
      .trim();

    await service.onApplicationBootstrap();

    const statements = repo.applySchemaStatements.mock.calls[0]![0] as string[];
    const indexStatements = statements.filter((statement) => /\bbm_audible_id_idx\b/i.test(statement));
    expect(indexStatements.map((statement) => statement.replace(/^--[^\n]*\n/, ''))).toEqual([
      `DO $$ BEGIN
\tIF EXISTS (
\t\tSELECT 1 FROM pg_indexes
\t\tWHERE schemaname = 'public' AND tablename = 'book_metadata' AND indexname = 'bm_google_books_id_idx'
\t) AND NOT EXISTS (
\t\tSELECT 1 FROM pg_indexes
\t\tWHERE schemaname = 'public' AND tablename = 'book_metadata' AND indexname = 'bm_audible_id_idx'
\t) THEN
\t\t${upstreamIndex}
\tEND IF;
END $$;`,
    ]);
  });

  it.each(['reading_sessions', 'reading_session_deletions'])('widens the source of %s to hold audiobookshelf, once', async (table) => {
    const { service, repo } = createService();

    await service.onApplicationBootstrap();

    const statements = repo.applySchemaStatements.mock.calls[0]![0] as string[];
    const widening = statements.filter((statement) => statement.includes(`ALTER TABLE "${table}" ALTER COLUMN "source"`));
    expect(widening).toHaveLength(1);
    expect(widening[0]).toContain(`table_name = '${table}'`);
    expect(widening[0]).toContain('character_maximum_length < 20');
    expect(widening[0]).toContain('SET DATA TYPE varchar(20)');
  });

  it('files sessions stored before as listening, and touches none that already are', async () => {
    const { service, repo } = createService();

    await service.onApplicationBootstrap();

    const statements = repo.applySchemaStatements.mock.calls[0]![0] as string[];
    expect(statements.at(-1)).toContain(
      `UPDATE "reading_sessions" SET "session_type" = 'listen' WHERE "source" = 'audiobookshelf' AND "session_type" = 'read'`,
    );
  });

  it('logs the number of tables created when tables were missing', async () => {
    const { service, repo } = createService();
    repo.findMissingTables.mockResolvedValue(['audiobookshelf_user_settings', 'audiobookshelf_book_state']);

    await service.onApplicationBootstrap();

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0]![0]).toMatch(/^\[abs\.schema_bootstrap\] \[end\] durationMs=\d+ tablesCreated=2 - schema bootstrap created tables$/);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('logs a fail message and rethrows when applying statements fails', async () => {
    const { service, repo } = createService();
    const failure = new Error('boom "quoted"');
    repo.applySchemaStatements.mockRejectedValue(failure);

    await expect(service.onApplicationBootstrap()).rejects.toThrow(failure);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const message = errorSpy.mock.calls[0]![0] as string;
    expect(message).toContain('[abs.schema_bootstrap] [fail]');
    expect(message).toContain('errorClass=Error');
    expect(message).toContain('error="boom \\"quoted\\""');
    expect(message).toContain('durationMs=');
    expect(logSpy).not.toHaveBeenCalled();
  });
});
