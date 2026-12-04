import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeUser } from '../../../common/test-utils/make-user';
import { BookService } from '../../book/book.service';
import { EpubDomService } from '../../position-converter/epub-dom.service';
import { parseChapterDocument } from '../../position-converter/position-converter.core';
import { StoryGuidePeekRepository } from './story-guide-peek.repository';
import { StoryGuidePeekService } from './story-guide-peek.service';

const user = makeUser({ id: 42 });
const chapter = parseChapterDocument('<html><head/><body><p>The door opened. The lantern went out.</p></body></html>');

describe('StoryGuidePeekService', () => {
  const verifyFileAccess = vi.fn();
  const getChapter = vi.fn();
  const lineageFiles = vi.fn();
  let service: StoryGuidePeekService;

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    verifyFileAccess.mockReset().mockImplementation((fileId: number) => {
      if (fileId === 12) return Promise.resolve({ id: 12, bookId: 431, format: 'epub' });
      if (fileId === 20) return Promise.reject(new ForbiddenException());
      if (fileId === 21) return Promise.resolve({ id: 21, bookId: 430, format: 'epub' });
      return Promise.reject(new NotFoundException());
    });
    getChapter.mockReset().mockResolvedValue(chapter);
    lineageFiles.mockReset().mockResolvedValue([]);
    const module = await Test.createTestingModule({
      providers: [
        StoryGuidePeekService,
        { provide: BookService, useValue: { verifyFileAccess } },
        { provide: EpubDomService, useValue: { getChapter } },
        { provide: StoryGuidePeekRepository, useValue: { lineageFiles } },
      ],
    }).compile();
    service = module.get(StoryGuidePeekService);
  });

  it('maps a place in the guide own book to a CFI on the quote', async () => {
    const result = await service.resolve(12, [{ s: 1, o: 17, q: 'The lantern went out.' }], user);
    expect(result).toEqual({ targets: [{ bookId: 431, fileId: 12, format: 'epub', cfi: 'epubcfi(/6/4!/4/2/1:17)', precision: 'exact' }] });
    expect(verifyFileAccess).toHaveBeenCalledExactlyOnceWith(12, user);
    expect(getChapter).toHaveBeenCalledExactlyOnceWith(12, 1);
    expect(lineageFiles).not.toHaveBeenCalled();
  });

  it('opens a section end at the section start', async () => {
    const { targets } = await service.resolve(12, [{ s: 0 }], user);
    expect(targets[0]).toMatchObject({ cfi: 'epubcfi(/6/2!/4/2/1:0)', precision: 'chapter' });
  });

  it('rejects a guide file the user cannot open, before reading anything', async () => {
    await expect(service.resolve(20, [{ s: 0 }], user)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.resolve(99, [{ s: 0 }], user)).rejects.toBeInstanceOf(NotFoundException);
    expect(getChapter).not.toHaveBeenCalled();
    expect(lineageFiles).not.toHaveBeenCalled();
  });

  it('opens an earlier book through the first lineage file the user may open, once per book', async () => {
    lineageFiles.mockResolvedValue([
      { fileId: 20, bookId: 400, format: 'epub' },
      { fileId: 21, bookId: 430, format: 'epub' },
    ]);
    const { targets } = await service.resolve(
      12,
      [
        { book: 1, s: 3, q: 'The door opened.' },
        { book: 1, s: 4, q: 'Not there.' },
      ],
      user,
    );
    expect(targets).toEqual([
      { bookId: 430, fileId: 21, format: 'epub', cfi: 'epubcfi(/6/8!/4/2/1:0)', precision: 'exact' },
      { bookId: 430, fileId: 21, format: 'epub', cfi: 'epubcfi(/6/10!/4/2/1:0)', precision: 'chapter' },
    ]);
    expect(lineageFiles).toHaveBeenCalledExactlyOnceWith(12, 1);
    expect(getChapter.mock.calls).toEqual([
      [21, 3],
      [21, 4],
    ]);
  });

  it('leaves a place unresolved without an openable book, a mapped format or a section', async () => {
    lineageFiles
      .mockResolvedValueOnce([{ fileId: 20, bookId: 400, format: 'epub' }])
      .mockResolvedValueOnce([{ fileId: 22, bookId: 401, format: 'mobi' }]);
    verifyFileAccess.mockImplementation((fileId: number) =>
      fileId === 20 ? Promise.reject(new ForbiddenException()) : Promise.resolve({ id: fileId, bookId: 431, format: 'epub' }),
    );
    getChapter.mockResolvedValueOnce(null);
    const { targets } = await service.resolve(
      12,
      [
        { s: 9, q: 'x' },
        { book: 1, s: 0 },
        { book: 2, s: 0 },
      ],
      user,
    );
    expect(targets).toEqual([null, null, null]);
    expect(getChapter).toHaveBeenCalledOnce();
  });

  it('maps no KEPUB file, the guide own or an earlier book', async () => {
    verifyFileAccess.mockImplementation((fileId: number) => Promise.resolve({ id: fileId, bookId: 431, format: 'kepub' }));
    lineageFiles.mockResolvedValue([{ fileId: 23, bookId: 400, format: 'kepub' }]);
    const { targets } = await service.resolve(
      13,
      [
        { s: 1, q: 'The door opened.' },
        { book: 1, s: 1, q: 'The door opened.' },
      ],
      user,
    );
    expect(targets).toEqual([null, null]);
    expect(getChapter).not.toHaveBeenCalled();
  });

  it('falls through to the next lineage file when the first cannot load the section', async () => {
    lineageFiles.mockResolvedValue([
      { fileId: 30, bookId: 400, format: 'epub' },
      { fileId: 31, bookId: 401, format: 'epub' },
    ]);
    verifyFileAccess.mockImplementation((fileId: number) => Promise.resolve({ id: fileId, bookId: 431, format: 'epub' }));
    getChapter.mockImplementation((fileId: number) => Promise.resolve(fileId === 30 ? null : chapter));
    const { targets } = await service.resolve(12, [{ book: 1, s: 3, q: 'The door opened.' }], user);
    expect(targets).toEqual([{ bookId: 401, fileId: 31, format: 'epub', cfi: 'epubcfi(/6/8!/4/2/1:0)', precision: 'exact' }]);
    expect(getChapter.mock.calls).toEqual([
      [30, 3],
      [31, 3],
    ]);
  });

  it('logs and rethrows unexpected failures', async () => {
    lineageFiles.mockRejectedValue(new Error('relation "fork_story_guide_series_state" does not exist'));
    await expect(service.resolve(12, [{ book: 1, s: 0 }], user)).rejects.toThrow('does not exist');
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('[story_guide.peek] [fail] fileId=12 userId=42 places=1 durationMs='));
  });
});
