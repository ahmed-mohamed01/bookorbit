vi.mock('./edition-sync-fingerprints', () => ({
  audioFingerprint: vi.fn().mockResolvedValue('a'.repeat(32)),
  chapterFingerprint: vi.fn().mockResolvedValue('b'.repeat(64)),
}));
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Test } from '@nestjs/testing';
import type { EditionSyncProvenance } from '@bookorbit/types';
import { ZipArchive } from 'archiver';
import * as unzipper from 'unzipper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeEpubFixture } from '../../../test/e2e/read-aloud/alignment-epub-fixture';
import { FileLockService, bookOperationLockKey } from '../../common/services/file-lock.service';
import { audioToolsConfig } from '../../config/config';
import { PathService } from '../path/path.service';
import { PositionConverterService } from '../position-converter/position-converter.service';
import { decodeAlignment } from '../read-aloud-alignment/alignment-timeline';
import { ReadAloudAlignmentRepository, type SavedAlignment } from '../read-aloud-alignment/read-aloud-alignment.repository';
import { ReadAloudAlignmentService } from '../read-aloud-alignment/read-aloud-alignment.service';
import { ScannerService } from '../scanner/scanner.service';
import { EditionSyncAlignmentService } from './edition-sync-alignment.service';
import { EditionSyncIndexStoreService } from './edition-sync-index-store.service';
import { EditionSyncRepository } from './edition-sync.repository';
import type { EditionSyncBookFileRef } from './edition-sync.types';

const totals = {
  sentences: 2,
  matchedSentences: 2,
  interpolatedSentences: 0,
  unmatchedSentences: 0,
  droppedSentences: 0,
  seconds: 20,
  matchedSeconds: 20,
  interpolatedSeconds: 0,
  looseSeconds: 0,
  tracks: 2,
  unalignedTracks: 0,
};
// Play order is file 5 then file 3, so a mapping by file id instead of provenance order would show.
const TRACKS = [
  { name: '00001-00001.mp4', source: { file: '0001.mp3', start: 0, end: 10 } },
  { name: '00002-00001.mp4', source: { file: '0002.mp3', start: 0, end: 10 } },
];
const text = (body: string) => `<p>${body}</p>`;

/** The capture needs the entry every real EPUB has and the shared fixture leaves out. */
async function addMimetype(path: string) {
  const entries = await Promise.all((await unzipper.Open.file(path)).files.map(async (file) => ({ name: file.path, content: await file.buffer() })));
  const archive = new ZipArchive();
  const done = pipeline(archive, createWriteStream(path));
  archive.append('application/epub+zip', { name: 'mimetype', store: true });
  for (const entry of entries) archive.append(entry.content, { name: entry.name });
  await archive.finalize();
  await done;
}

type Row = {
  bookId: number;
  status: string;
  provenance: EditionSyncProvenance;
  indexPath: string;
  indexedAt: Date;
  alignmentState: string | null;
  alignmentIndexedAt: Date | null;
  alignmentAttempts: number;
  alignmentAttemptedAt: Date | null;
  indexFileId: number | null;
};

describe('EditionSyncAlignmentService with a real index file', () => {
  let root: string;
  let store: EditionSyncIndexStoreService;
  let service: EditionSyncAlignmentService;
  let locks: FileLockService;
  let files: EditionSyncBookFileRef[];
  let row: Row;
  let saved: (SavedAlignment & { jobId: string | null; chapters: Buffer }) | null;

  const repo = {
    findIndexSource: vi.fn(),
    findIndexRow: vi.fn(),
    findBookFilesByIds: vi.fn(),
    findAlignmentBackfill: vi.fn(),
    findAlignmentJobId: vi.fn(),
    recordAlignment: vi.fn(),
    refreshProvenance: vi.fn(),
    markStale: vi.fn(),
    flagRecheck: vi.fn(),
    updateIndexRow: vi.fn(),
  };
  const alignments = {
    findByBook: vi.fn(() => Promise.resolve(saved ? [saved] : [])),
    findRewrittenHashes: vi.fn(() => Promise.resolve(new Map<number, Set<string>>())),
    replace: vi.fn((values: { epubFileId: number; epubHash: string; jobId: string | null; chapters: Buffer; audio: SavedAlignment['audio'] }) => {
      saved = { ...values, id: (saved?.id ?? 0) + 1, audioFileCount: values.audio.length, createdAt: new Date() };
      return Promise.resolve();
    }),
  };

  async function setup(report: object) {
    root = await mkdtemp(join(tmpdir(), 'edition-sync-alignment-'));
    const workDir = join(root, 'work');
    const processed = join(workDir, 'processed-audio');
    await mkdir(processed, { recursive: true });
    const epubPath = await writeEpubFixture(root, 'book.epub', [
      { file: 'one.xhtml', body: text('One starts.') },
      { file: 'two.xhtml', body: text('Two starts.') },
    ]);
    const aligned = await writeEpubFixture(workDir, 'output.epub', [
      { file: 'one.xhtml', body: '<p><span id="one-1">One starts.</span></p>', clips: [{ id: 'one-1', track: TRACKS[0]!.name, begin: 2, end: 5 }] },
      { file: 'two.xhtml', body: '<p><span id="two-1">Two starts.</span></p>', clips: [{ id: 'two-1', track: TRACKS[1]!.name, begin: 1, end: 4 }] },
    ]);
    await addMimetype(aligned);
    // The fixture's audio entries are empty, so empty chunks stand for them.
    for (const track of TRACKS) await writeFile(join(processed, track.name), '');
    await writeFile(join(workDir, 'report.json'), JSON.stringify(report));

    const ref = async (id: number, path: string, format: string): Promise<EditionSyncBookFileRef> => {
      const info = await stat(path);
      return {
        id,
        bookId: 7,
        absolutePath: path,
        format,
        role: 'content',
        sizeBytes: info.size,
        fileHash: `hash-${id}`,
        mtime: info.mtime,
        durationSeconds: format === 'epub' ? null : 10,
        mediaOverlayAvailable: false,
      };
    };
    for (const id of [5, 3]) await writeFile(join(root, `${id}.mp3`), `audio ${id}`);
    files = [await ref(1, epubPath, 'epub'), await ref(5, join(root, '5.mp3'), 'mp3'), await ref(3, join(root, '3.mp3'), 'mp3')];
    repo.findIndexSource.mockImplementation(() => Promise.resolve({ bookId: 7, libraryId: 3, epub: files[0], audio: [files[2], files[1]] }));
    repo.findBookFilesByIds.mockImplementation((ids: number[]) => Promise.resolve(files.filter((file) => ids.includes(file.id))));
    repo.findAlignmentBackfill.mockResolvedValue([7]);
    repo.findAlignmentJobId.mockImplementation(() => Promise.resolve(saved?.jobId ?? null));
    repo.findIndexRow.mockImplementation(() => Promise.resolve({ ...row }));
    repo.recordAlignment.mockImplementation((_bookId: number, _provenance: unknown, columns: Partial<Row>) => {
      Object.assign(row, columns);
      return Promise.resolve();
    });
    repo.refreshProvenance.mockImplementation((_bookId: number, _previous: unknown, provenance: EditionSyncProvenance) => {
      Object.assign(row, { provenance, alignmentIndexedAt: null });
      return Promise.resolve(true);
    });

    const module = await Test.createTestingModule({
      providers: [
        EditionSyncAlignmentService,
        EditionSyncIndexStoreService,
        ReadAloudAlignmentService,
        FileLockService,
        { provide: ReadAloudAlignmentRepository, useValue: alignments },
        { provide: PositionConverterService, useValue: {} },
        { provide: EditionSyncRepository, useValue: repo },
        { provide: audioToolsConfig.KEY, useValue: { ffmpegPath: 'ffmpeg' } },
        { provide: ScannerService, useValue: { scanBookFolderAsync: vi.fn() } },
        { provide: PathService, useValue: { beginFileWrites: vi.fn(() => Promise.resolve(new DisposableStack())) } },
      ],
    }).compile();
    store = module.get(EditionSyncIndexStoreService);
    service = module.get(EditionSyncAlignmentService);
    const captured = await store.capture({
      bookId: 7,
      workDir,
      request: {
        epubPath,
        audioPaths: [files[1]!.absolutePath, files[2]!.absolutePath],
        language: 'en',
        granularity: 'sentence',
        model: 'quartznet15x5',
        decisions: { chapters: {}, audio: [] },
      },
      sources: { epub: files[0]!, audio: [files[1]!, files[2]!] },
      workerVersion: 'test',
    });
    // Only the index is left, as on a server whose worker is gone.
    await rm(workDir, { recursive: true });
    row = {
      bookId: 7,
      status: 'ready',
      provenance: captured.provenance,
      indexPath: captured.indexPath,
      indexedAt: new Date('2026-12-01T02:00:00Z'),
      alignmentState: null,
      alignmentIndexedAt: null,
      alignmentAttempts: 0,
      alignmentAttemptedAt: null,
      indexFileId: null,
    };
    locks = module.get(FileLockService);
  }

  const report = { version: 4, totals, tracks: TRACKS };

  beforeEach(() => {
    vi.clearAllMocks();
    saved = null;
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('backfills from the index alone, mapping the report audio order onto file ids', async () => {
    await setup(report);
    expect((await unzipper.Open.file(row.indexPath)).files.some((file) => /\.mp4$/.test(file.path))).toBe(false);

    await service.backfill();

    expect(saved).toMatchObject({ epubFileId: 1, epubHash: 'hash-1', jobId: null });
    expect(saved!.audio).toEqual([
      { audioFileId: 5, fileHash: 'hash-5', durationSeconds: 10 },
      { audioFileId: 3, fileHash: 'hash-3', durationSeconds: 10 },
    ]);
    expect(decodeAlignment(saved!.chapters)).toMatchObject([
      { audio: [0], begins: [2000], starts: [0] },
      { audio: [1], begins: [1000], starts: [0] },
    ]);
    expect(row).toMatchObject({ alignmentState: 'saved', alignmentIndexedAt: row.indexedAt, alignmentAttempts: 0 });
  });

  it('settles an index without track sources and leaves it ready for rebuilds and the phone app', async () => {
    await setup({ version: 4, totals });

    await service.backfill();

    expect(saved).toBeNull();
    expect(row).toMatchObject({ alignmentState: 'no_tracks', alignmentIndexedAt: row.indexedAt });
    expect(repo.markStale).not.toHaveBeenCalled();
  });

  it("never overwrites a current alignment from a person's own job", async () => {
    await setup(report);
    await service.backfill();
    const own = { ...saved!, jobId: 'own-job', chapters: Buffer.from('theirs') };
    saved = own;
    row.alignmentIndexedAt = null;

    await service.backfill();

    expect(saved).toBe(own);
    expect(alignments.replace).toHaveBeenCalledTimes(1);
    expect(row.alignmentState).toBe('kept');
  });

  it("replaces a person's alignment once the audio it was made from is not the audio here", async () => {
    await setup(report);
    await service.backfill();
    saved = { ...saved!, jobId: 'own-job', audio: saved!.audio.map((file) => ({ ...file, fileHash: 'old' })) };
    row.alignmentIndexedAt = null;

    await service.backfill();

    expect(saved).toMatchObject({ jobId: null });
    expect(row.alignmentState).toBe('saved');
  });

  it('saves the new hashes after a change to tags only', async () => {
    await setup(report);
    await service.backfill();
    const retagged = files[1]!;
    await writeFile(retagged.absolutePath, 'audio 5 with new tags');
    await utimes(retagged.absolutePath, new Date(), new Date(Date.now() + 5000));
    const info = await stat(retagged.absolutePath);
    Object.assign(retagged, { sizeBytes: info.size, mtime: info.mtime, fileHash: createHash('md5').update('new').digest('hex') });

    await expect(store.checkContent(7, row.provenance)).resolves.toBe('metadata_only');
    expect(row.alignmentIndexedAt).toBeNull();
    await service.backfill();

    expect(saved!.audio[0]).toEqual({ audioFileId: 5, fileHash: retagged.fileHash, durationSeconds: 10 });
    const [alignment] = await new ReadAloudAlignmentService(alignments as never, {} as never).findForBook(7, files, 1);
    expect(alignment!.current).toBe(true);
    expect(repo.markStale).not.toHaveBeenCalled();
  });

  it('counts a failed save, and never lets it escape', async () => {
    await setup(report);
    files[1]!.durationSeconds = null;

    await service.backfill();

    expect(row).toMatchObject({ alignmentState: 'failed', alignmentAttempts: 1 });
    await service.backfill();
    expect(row.alignmentAttempts).toBe(2);
  });

  const neverDisturbed = () => {
    expect(row.status).toBe('ready');
    expect(repo.markStale).not.toHaveBeenCalled();
    expect(repo.flagRecheck).not.toHaveBeenCalled();
  };

  it.each([
    ['missing', (path: string) => rm(path)],
    ['unreadable', (path: string) => writeFile(path, 'not a zip')],
  ])('counts a %s index as a failed attempt and leaves it ready', async (_name, damage) => {
    await setup(report);
    await damage(row.indexPath);

    await service.backfill();

    expect(saved).toBeNull();
    expect(row).toMatchObject({ alignmentState: 'failed', alignmentAttempts: 1 });
    neverDisturbed();
  });

  it('goes through a whole batch of missing indexes without marking any stale, and saves once one is back', async () => {
    await setup(report);
    repo.findAlignmentBackfill.mockResolvedValue([7, 7, 7]);
    await rename(row.indexPath, `${row.indexPath}.away`);

    await service.backfill();

    expect(row).toMatchObject({ alignmentState: 'failed', alignmentAttempts: 3 });
    neverDisturbed();

    await rename(`${row.indexPath}.away`, row.indexPath);
    repo.findAlignmentBackfill.mockResolvedValue([7]);
    await service.backfill();

    expect(row).toMatchObject({ alignmentState: 'saved', alignmentAttempts: 0 });
    expect(saved).not.toBeNull();
  });

  it('ends the batch and uses no attempt while the books cannot be reached', async () => {
    await setup(report);
    repo.findAlignmentBackfill.mockResolvedValue([7, 7]);
    const epub = files[0]!.absolutePath;
    await rename(epub, `${epub}.away`);
    await rename(row.indexPath, `${row.indexPath}.away`);

    await service.backfill();

    expect(repo.findIndexRow).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({ alignmentState: null, alignmentAttempts: 0, alignmentAttemptedAt: expect.any(Date) });
    neverDisturbed();

    await rename(`${epub}.away`, epub);
    await rename(`${row.indexPath}.away`, row.indexPath);
    await service.backfill();

    expect(row.alignmentState).toBe('saved');
  });

  it('leaves an index whose files changed in the library to the routine check', async () => {
    await setup(report);
    files[1]!.sizeBytes!++;

    await service.backfill();

    expect(saved).toBeNull();
    expect(row).toMatchObject({ alignmentState: null, alignmentAttempts: 0, alignmentAttemptedAt: expect.any(Date) });
    neverDisturbed();
  });

  it('follows an index that moved with its book', async () => {
    await setup(report);
    const moved = join(root, 'renamed.bookorbit-timings');
    await rename(row.indexPath, moved);
    row.indexFileId = 9;
    files.push({ ...files[0]!, id: 9, absolutePath: moved });

    await service.backfill();

    expect(row.alignmentState).toBe('saved');
    expect(repo.updateIndexRow).toHaveBeenCalledWith(7, { indexPath: moved });
  });

  it("holds the book's lock from the person's-job check through the save, in the backfill and for the indexer", async () => {
    await setup(report);
    const held: boolean[] = [];
    const note = () => held.push(locks.isLocked(bookOperationLockKey(7)));
    repo.findAlignmentJobId.mockImplementationOnce(() => (note(), Promise.resolve(null)));
    alignments.replace.mockImplementationOnce(() => (note(), Promise.resolve()));
    await service.backfill();

    repo.findAlignmentJobId.mockImplementationOnce(() => (note(), Promise.resolve(null)));
    alignments.replace.mockImplementationOnce(() => (note(), Promise.resolve()));
    await service.save({
      bookId: 7,
      alignedEpubPath: row.indexPath,
      indexPath: row.indexPath,
      sources: { epub: files[0]!, audio: [files[1]!, files[2]!] },
    });

    expect(held).toEqual([true, true, true, true]);
    expect(locks.isLocked(bookOperationLockKey(7))).toBe(false);
  });
});
