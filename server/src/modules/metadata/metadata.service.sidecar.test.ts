import { readIssuePath } from '@bookorbit/types';

import { MetadataService } from './metadata.service';

function build() {
  const where = Object.assign(Promise.resolve([]), { limit: vi.fn().mockResolvedValue([]) });
  const from = { where: () => where, leftJoin: () => from, innerJoin: () => from };
  const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
  const db: Record<string, unknown> = {
    select: () => ({ from: () => from }),
    update: () => ({ set }),
    delete: () => ({ where: vi.fn().mockResolvedValue(undefined) }),
    insert: () => ({ values: () => ({ onConflictDoNothing: vi.fn().mockResolvedValue(undefined) }) }),
  };
  db.transaction = (run: (tx: unknown) => unknown) => Promise.resolve(run(db));
  const extraction = { supports: () => true, extract: vi.fn() };
  const locks = {
    isFieldLocked: vi.fn().mockResolvedValue(false),
    filterAutomatedBookUpdate: vi.fn((_bookId: number, dto: unknown) => Promise.resolve({ dto, skippedFields: [] })),
  };
  const coverStore = {
    chooseSidecarMedium: vi.fn().mockResolvedValue('ebook'),
    faceMediumFor: vi.fn().mockResolvedValue('ebook'),
    saveExtracted: vi.fn().mockResolvedValue(true),
    clearPlaceholder: vi.fn().mockResolvedValue(true),
  };
  const seriesMemberships = {
    syncPrimaryFromMetadata: vi.fn().mockResolvedValue([]),
    syncOrderDates: vi.fn().mockResolvedValue(undefined),
    replaceForBook: vi.fn().mockResolvedValue(undefined),
    findByBookId: vi.fn().mockResolvedValue([]),
  };
  const bytes = Buffer.from('cover');
  const service = new MetadataService(
    db as never,
    extraction as never,
    { calculateAndSave: vi.fn().mockResolvedValue(undefined) } as never,
    { replaceForBook: vi.fn().mockResolvedValue(undefined) } as never,
    { upsert: vi.fn() } as never,
    locks as never,
    coverStore as never,
    { applyFileChapters: vi.fn(), fileChapterHints: vi.fn() } as never,
    { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', scanReader: 'builtin' },
    undefined as never,
    undefined,
    undefined,
    seriesMemberships as never,
    undefined,
    undefined,
    [{ kind: 'sidecar', resolve: () => Promise.resolve(bytes) }],
  );
  return { service, extraction, locks, coverStore, seriesMemberships, set, bytes };
}

describe('an Audiobookshelf sidecar in a library of magazines', () => {
  const sidecar = {
    title: 'Layout 1',
    authors: [],
    genres: [],
    cover: null,
    seriesMemberships: [{ seriesName: 'Edge books', seriesIndex: '1' }],
  };
  const sources = [{ key: 'sidecar', absolutePath: '/path/to/library/Edge/metadata.json', format: 'json' }];

  it('files the issue its path names, not the series the sidecar names', async () => {
    const { service, extraction, seriesMemberships, set } = build();
    extraction.extract.mockResolvedValue(sidecar);
    const issue = readIssuePath('Edge/Edge July 1993 No. 4');

    await service.extractAndSaveWithRegex(9, sources, { title: issue.title, seriesName: 'Edge', issue }, ['sidecar']);

    expect(seriesMemberships.replaceForBook).not.toHaveBeenCalled();
    expect(seriesMemberships.syncPrimaryFromMetadata).toHaveBeenCalledWith(9, expect.anything(), 'periodical');
    expect(Object.assign({}, ...set.mock.calls.map(([patch]) => patch as object))).toMatchObject({ seriesName: 'Edge', publishedDate: '1993-07-01' });
  });

  it('still takes every series the sidecar names for a book', async () => {
    const { service, extraction, seriesMemberships } = build();
    extraction.extract.mockResolvedValue(sidecar);

    await service.extractAndSaveWithRegex(9, sources, { title: 'A title' }, ['sidecar']);

    expect(seriesMemberships.replaceForBook).toHaveBeenCalled();
  });
});

describe('MetadataService.applyCoverSource', () => {
  const source = { kind: 'sidecar', absolutePath: '/path/to/library/book/cover.jpg' };

  it('replaces a custom cover and clears the placeholder when regenerating', async () => {
    const { service, coverStore, bytes } = build();

    await expect(service.applyCoverSource(9, source, { medium: 'ebook', replaceCustom: true })).resolves.toBe('saved');
    expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'ebook', bytes, { origin: 'opf', overwrite: true });
    expect(coverStore.clearPlaceholder).toHaveBeenCalledWith(9, 'ebook');
  });

  it.each([{ medium: 'audio' as const, replaceCustom: true }, { replaceCustom: true }])(
    'writes nothing when the image belongs to another slot than the one regenerated: %o',
    async (regenerate) => {
      const { service, coverStore } = build();
      coverStore.faceMediumFor.mockResolvedValue('audio');

      await expect(service.applyCoverSource(9, source, regenerate)).resolves.toBe('failed');
      expect(coverStore.saveExtracted).not.toHaveBeenCalled();
    },
  );

  it('keeps a custom cover and the placeholder during a scan', async () => {
    const { service, coverStore, bytes } = build();

    await expect(service.applyCoverSource(9, source)).resolves.toBe('saved');
    expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'ebook', bytes, { origin: 'opf', overwrite: false });
    expect(coverStore.clearPlaceholder).not.toHaveBeenCalled();
  });
});
