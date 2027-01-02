import { ForbiddenException } from '@nestjs/common';
import { existsSync } from 'fs';
import { mkdtemp, readdir, readFile, realpath, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DuplicateBookError, ImportStageError, LibraryAccessLostError } from './web-serials-import.errors';
import { NameRuleSet } from '../name-rules/name-rule-set';
import { WEB_SERIAL_CHAPTER_SIZE_CAP, WebSerialsImportService, type WebSerialUnitImport } from './web-serials-import.service';

vi.mock('../book-dock/book-dock-finalize.service', () => ({ BookDockFinalizeService: class {} }));
vi.mock('../book-dock/book-dock.repository', () => ({ BookDockRepository: class {} }));
vi.mock('../library/library.service', () => ({ LibraryService: class {} }));
vi.mock('../user/user.service', () => ({ UserService: class {} }));
vi.mock('./web-serials-series-unit.service', () => ({ WebSerialsSeriesUnitService: class {} }));

let dir: string;
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'web-serials-import-')));
  dir = join(root, 'dock');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(finalize: Record<string, unknown> = { success: true, bookId: 99 }) {
  const dockRepo = {
    create: vi.fn().mockResolvedValue({ id: 5 }),
    deleteByAbsolutePath: vi.fn().mockResolvedValue(undefined),
    findLibraryFormats: vi.fn().mockResolvedValue({ readOnly: false }),
  };
  const dockFinalize = { finalizeManagedFile: vi.fn().mockResolvedValue(finalize) };
  const config = { getOrThrow: vi.fn((key: string) => (key === 'storage.bookDockPath' ? dir : root)) };
  const seriesUnits = { markChapter: vi.fn().mockResolvedValue(true) };
  const paths = { beginFileWrites: vi.fn().mockImplementation(() => Promise.resolve(new DisposableStack())) };
  const libraryService = { verifyAccessLevel: vi.fn().mockResolvedValue(undefined) };
  const users = { findByIdWithPermissions: vi.fn().mockResolvedValue({ id: 7, isSuperuser: false }) };
  const nameRules = { apply: vi.fn(<T>(names: T) => Promise.resolve(names)) };
  const service = new WebSerialsImportService(
    config as never,
    dockRepo as never,
    dockFinalize as never,
    seriesUnits as never,
    paths as never,
    libraryService as never,
    users as never,
    nameRules as never,
  );
  await service.onApplicationBootstrap();
  return { service, dockRepo, dockFinalize, seriesUnits, paths, libraryService, users, nameRules };
}

function request(overrides: Partial<WebSerialUnitImport> = {}, body: string | Buffer = 'cbz-bytes'): WebSerialUnitImport {
  return {
    jobId: 3,
    itemId: 8,
    userId: 7,
    kind: 'manga',
    download: { stream: Readable.from([Buffer.from(body)]), fileName: 'c.cbz', format: 'cbz', size: null },
    metadata: { title: 'Saga Ch. 1' },
    targetLibraryId: 2,
    targetFolderId: 4,
    ...overrides,
  };
}

describe('WebSerialsImportService', () => {
  it('files a unit under the names remembered merges give, since the dock takes selected names as typed', async () => {
    const { service, dockRepo, nameRules } = await setup();
    const rules = new NameRuleSet(
      [
        { kind: 'author', fromKey: 'old author', toNames: ['New Author'] },
        { kind: 'genre', fromKey: 'sci fi', toNames: ['Science Fiction'] },
        { kind: 'tag', fromKey: 'raw', toNames: ['Clean'] },
        { kind: 'series', fromKey: 'saga', toNames: ['The Saga'] },
      ],
      new Set(),
    );
    nameRules.apply.mockImplementation(<T>(names: T) => Promise.resolve(rules.apply(names as never) as T));

    await service.importUnit(
      request({ metadata: { title: 'Ch. 2', authors: ['Old Author'], genres: ['Sci Fi'], tags: ['Raw'], seriesName: 'Saga' } }),
    );

    expect(dockRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedMetadata: { title: 'Ch. 2', authors: ['New Author'], genres: ['Science Fiction'], tags: ['Clean'], seriesName: 'The Saga' },
      }),
    );
  });

  it('rejects a read-only destination before reading the download', async () => {
    const { service, dockRepo, paths } = await setup();
    dockRepo.findLibraryFormats.mockResolvedValueOnce({ readOnly: true });
    const unit = request();
    const stream = unit.download.stream as Readable;
    const read = vi.spyOn(stream, '_read');

    await expect(service.importUnit(unit)).rejects.toBeInstanceOf(ForbiddenException);
    expect(dockRepo.findLibraryFormats).toHaveBeenCalledWith(2);
    expect(read).not.toHaveBeenCalled();
    expect(stream.destroyed).toBe(true);
    expect(paths.beginFileWrites).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual(['dock']);
  });

  it('acquires the Dock lease after streaming and releases it after failure cleanup', async () => {
    const { service, dockRepo, dockFinalize, paths } = await setup({ success: false });
    const steps: string[] = [];
    paths.beginFileWrites.mockImplementation(() => {
      steps.push('lease');
      const lease = new DisposableStack();
      lease.defer(() => steps.push('release'));
      return Promise.resolve(lease);
    });
    dockRepo.deleteByAbsolutePath.mockImplementation(() => {
      steps.push('discard');
      return Promise.resolve();
    });
    const unit = request();
    (unit.download.stream as Readable).once('end', () => steps.push('download'));

    await expect(service.importUnit(unit)).rejects.toBeInstanceOf(ImportStageError);
    expect(dockFinalize.finalizeManagedFile).toHaveBeenCalled();
    expect(steps).toEqual(['download', 'lease', 'discard', 'discard', 'release']);
    expect(await readdir(dir)).toEqual([]);
    expect(await readdir(await service.prepareUnitWorkDir(3, 8))).toEqual([]);
  });

  it('leaves the dock untouched when its staging paths are protected', async () => {
    const { service, dockRepo, dockFinalize, paths } = await setup();
    paths.beginFileWrites.mockRejectedValueOnce(new ForbiddenException('This library is read-only.'));

    await expect(service.importUnit(request())).rejects.toBeInstanceOf(ForbiddenException);
    expect(dockRepo.create).not.toHaveBeenCalled();
    expect(dockRepo.deleteByAbsolutePath).not.toHaveBeenCalled();
    expect(dockFinalize.finalizeManagedFile).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it('stages a grouped chapter through a part file and cleans the unit folder', async () => {
    const { service } = await setup();
    const workDir = await service.prepareUnitWorkDir(3, 8);
    const finalPath = join(workDir, 'chapter-0001.cbz');

    await expect(
      service.saveWorkDownload({ stream: Readable.from(['chapter']), fileName: 'chapter.cbz', format: 'cbz', size: 7 }, finalPath),
    ).resolves.toBe(7);
    expect(await readFile(finalPath, 'utf8')).toBe('chapter');
    expect(existsSync(`${finalPath}.part`)).toBe(false);

    await service.cleanupUnitWorkDir(3, 8);
    expect(existsSync(workDir)).toBe(false);
  });

  it('files a chapter import as a chapter of its series once the dock has filed it', async () => {
    const { service, seriesUnits } = await setup();

    await expect(service.importUnit(request({ packaging: 'chapter', metadata: { title: 'Saga Ch. 1', seriesName: 'Saga' } }))).resolves.toBe(99);

    expect(seriesUnits.markChapter).toHaveBeenCalledWith(99, 'Saga');
  });

  it('leaves volume imports and series-less chapters unclassified', async () => {
    const { service, seriesUnits } = await setup();

    await service.importUnit(request({ packaging: 'volume', metadata: { title: 'Saga, Volume 1', seriesName: 'Saga' } }));
    await service.importUnit(request({ packaging: 'chapter', metadata: { title: 'Saga Ch. 1' } }));

    expect(seriesUnits.markChapter).not.toHaveBeenCalled();
  });

  it('files the download through the dock and returns the book id', async () => {
    const { service, dockRepo, dockFinalize } = await setup();
    let seenOnDisk = '';
    dockFinalize.finalizeManagedFile.mockImplementation(async () => {
      seenOnDisk = await readFile(join(dir, 'web-serial-3-8.cbz'), 'utf8');
      return { success: true, bookId: 99 };
    });

    await expect(service.importUnit(request())).resolves.toBe(99);

    expect(seenOnDisk).toBe('cbz-bytes');
    expect(dockRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        fileName: 'web-serial-3-8.cbz',
        format: 'cbz',
        fileSize: 9,
        status: 'ready',
        selectedMetadata: { title: 'Saga Ch. 1' },
        targetLibraryId: 2,
        targetFolderId: 4,
        uploadedBy: 7,
        autoFinalizeSuppressed: true,
      }),
    );
    expect(dockFinalize.finalizeManagedFile).toHaveBeenCalledWith(5, { libraryId: 2, folderId: 4 });
    expect(existsSync(join(dir, '.web-serial-3-8.cbz.part'))).toBe(false);
  });

  it('accepts a web stream', async () => {
    const { service } = await setup();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('epub'));
        controller.close();
      },
    });

    await expect(service.importUnit(request({ kind: 'novel', download: { stream, fileName: 'a.epub', format: 'epub', size: 4 } }))).resolves.toBe(99);
  });

  it('refuses a declared size above the cap without writing anything', async () => {
    const { service, dockRepo } = await setup();

    await expect(
      service.importUnit(request({ download: { stream: Readable.from([]), fileName: 'c.cbz', format: 'cbz', size: 2 * 1024 * 1024 * 1024 + 1 } })),
    ).rejects.toThrow('larger than the allowed size');

    expect(dockRepo.create).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it('cleans up when the dock cannot file the book', async () => {
    const { service, dockRepo } = await setup({ success: false, message: 'bad archive' });

    await expect(service.importUnit(request())).rejects.toThrow('bad archive');

    expect(dockRepo.deleteByAbsolutePath).toHaveBeenCalledWith(join(dir, 'web-serial-3-8.cbz'));
    expect(await readdir(dir)).toEqual([]);
  });

  it('reports a duplicate as a conflict', async () => {
    const { service } = await setup({ success: false, isDuplicate: true, newName: 'x' });

    await expect(service.importUnit(request())).rejects.toThrow('already in the library');
  });

  it('removes the partial file when the stream breaks', async () => {
    const { service } = await setup();
    const stream = new Readable({
      read() {
        this.push(Buffer.from('partial'));
        this.destroy(new Error('connection reset'));
      },
    });

    await expect(service.importUnit(request({ download: { stream, fileName: 'c.cbz', format: 'cbz', size: null } }))).rejects.toThrow();

    expect(await readdir(dir)).toEqual([]);
  });

  it('reports an already filed book with the id of the existing one', async () => {
    const { service, dockRepo } = await setup({ success: false, isDuplicate: true, existingBookId: 41 });

    const failure = await service.importUnit(request()).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DuplicateBookError);
    expect((failure as DuplicateBookError).bookId).toBe(41);
    expect(dockRepo.deleteByAbsolutePath).toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it('marks a failure while filing as an import-stage error but leaves stream failures alone', async () => {
    const filing = await setup({ success: false, message: 'Library Dock file not found' });
    await expect(filing.service.importUnit(request())).rejects.toBeInstanceOf(ImportStageError);

    const { service } = await setup();
    const stream = new Readable({
      read() {
        this.destroy(new Error('connection reset'));
      },
    });
    const failure = await service
      .importUnit(request({ download: { stream, fileName: 'c.cbz', format: 'cbz', size: null } }))
      .catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(ImportStageError);
  });

  it('honours a smaller size cap for a single chapter', async () => {
    const { service, dockRepo } = await setup();

    await expect(
      service.importUnit(
        request({
          maxBytes: WEB_SERIAL_CHAPTER_SIZE_CAP,
          download: { stream: Readable.from([]), fileName: 'c.cbz', format: 'cbz', size: WEB_SERIAL_CHAPTER_SIZE_CAP + 1 },
        }),
      ),
    ).rejects.toThrow('larger than the allowed size');
    expect(dockRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a work download above the 500 MB chapter cap', async () => {
    const { service } = await setup();
    const workDir = await service.prepareUnitWorkDir(3, 8);

    await expect(
      service.saveWorkDownload(
        { stream: Readable.from([]), fileName: 'c.cbz', format: 'cbz', size: WEB_SERIAL_CHAPTER_SIZE_CAP + 1 },
        join(workDir, 'chapter-0001.cbz'),
      ),
    ).rejects.toThrow('larger than the allowed size');
  });

  it('lists and removes job work folders', async () => {
    const { service } = await setup();
    await service.prepareUnitWorkDir(3, 8);
    await service.prepareUnitWorkDir(4, 9);

    expect((await service.listWorkJobIds()).sort()).toEqual([3, 4]);
    await service.removeJobWorkDir(3);
    expect(await service.listWorkJobIds()).toEqual([4]);
  });
});

describe('WebSerialsImportService owner access', () => {
  it('files nothing once the owner can no longer edit the library', async () => {
    const { service, dockRepo, dockFinalize, libraryService } = await setup();
    libraryService.verifyAccessLevel.mockRejectedValue(new ForbiddenException('Insufficient library access level'));
    const unit = request();

    await expect(service.importUnit(unit)).rejects.toBeInstanceOf(LibraryAccessLostError);

    expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith({ id: 7, isSuperuser: false }, unit.targetLibraryId, 'editor');
    expect(dockRepo.create).not.toHaveBeenCalled();
    expect(dockFinalize.finalizeManagedFile).not.toHaveBeenCalled();
  });

  it('refuses an owner who is gone, and passes on a failure that says nothing about access', async () => {
    const { service, libraryService, users } = await setup();
    libraryService.verifyAccessLevel.mockRejectedValueOnce(new Error('database is down'));
    await expect(service.assertOwnerMayFile(7, 2)).rejects.toThrow('database is down');

    users.findByIdWithPermissions.mockResolvedValue(null);
    await expect(service.assertOwnerMayFile(7, 2)).rejects.toBeInstanceOf(LibraryAccessLostError);
  });
});
