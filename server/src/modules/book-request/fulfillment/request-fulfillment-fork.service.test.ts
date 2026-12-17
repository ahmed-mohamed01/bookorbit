import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import type { BookRequestDownloadRow, BookRequestRow } from '../../../db/schema';
import { type ReleaseCandidate, IndexerSearchException } from '../indexers/indexer-adapter';
import { prepareScoringRequest } from '../indexers/indexer-search.service';
import { torrentMetadataFromFile } from './torrent.utils';
import { interpretRelease } from '../../scanner/lib/release-plan';
import { RequestFulfillmentService, selectionManifest } from './request-fulfillment.service';

const INFO_HASH = 'c9e15763f722f23e98a29decdfae341b98d53056';
const MAGNET = `magnet:?xt=urn:btih:${INFO_HASH}&dn=Dune`;

function bencodeString(value: string): Buffer {
  return Buffer.from(`${Buffer.byteLength(value)}:${value}`, 'utf8');
}

function torrentBytes(name = 'dune.epub'): Buffer {
  return Buffer.concat([Buffer.from('d4:infod4:name'), bencodeString(name), Buffer.from('ee')]);
}

function multiFileTorrent(names: string[]): Buffer {
  const files = names.map((name) => Buffer.concat([Buffer.from('d6:lengthi1e4:pathl'), bencodeString(name), Buffer.from('ee')]));
  return Buffer.concat([Buffer.from('d4:infod5:filesl'), ...files, Buffer.from('e4:name7:releaseee')]);
}

function namedTorrent(name: string, paths: string[]): Buffer {
  const files = paths.map((path) => {
    const parts = path.split('/').map((part) => bencodeString(part));
    return Buffer.concat([Buffer.from('d6:lengthi1e4:pathl'), ...parts, Buffer.from('ee')]);
  });
  return Buffer.concat([Buffer.from('d4:infod5:filesl'), ...files, Buffer.from('e4:name'), bencodeString(name), Buffer.from('ee')]);
}

function user(): RequestUser {
  return { id: 1, name: 'Ann', isSuperuser: false, permissions: [] } as unknown as RequestUser;
}

function joined(overrides: Partial<BookRequestRow> = {}) {
  return {
    request: {
      id: 7,
      userId: 3,
      title: 'Dune',
      mediaKind: 'ebook',
      status: 'approved',
      targetLibraryId: 2,
      createdAt: new Date('2026-08-18T00:00:00Z'),
      updatedAt: new Date('2026-08-18T00:00:00Z'),
      ...overrides,
    } as BookRequestRow,
    requesterUsername: 'bob',
    requesterName: 'Bob',
    decidedByUsername: null,
    decidedByName: null,
    targetLibraryName: 'Books',
  };
}

function makeService(
  overrides: {
    requests?: Record<string, unknown>;
    downloads?: Record<string, unknown>;
    clients?: Record<string, unknown>;
    indexers?: Record<string, unknown>;
    releases?: Record<string, unknown>;
    indexerAdapter?: Record<string, unknown>;
  } = {},
) {
  const requests = {
    findById: vi.fn().mockResolvedValue(joined()),
    claimForGrab: vi.fn().mockResolvedValue('claimed'),
    update: vi.fn().mockResolvedValue(undefined),
    updateIf: vi.fn().mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) => Promise.resolve({ id, ...patch })),
    findSubscribers: vi.fn().mockResolvedValue(new Map()),
    findDismissedRequestIds: vi.fn().mockResolvedValue(new Set()),
    clearDismissals: vi.fn().mockResolvedValue(undefined),
    findInterestedUserIds: vi.fn().mockResolvedValue([3]),
    ...overrides.requests,
  };
  const downloads = {
    create: vi.fn().mockImplementation((data: Record<string, unknown>) => Promise.resolve({ id: 11, ...data } as BookRequestDownloadRow)),
    update: vi.fn().mockResolvedValue(undefined),
    updateIf: vi.fn().mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) => Promise.resolve({ id, ...patch })),
    findLatestForRequests: vi.fn().mockResolvedValue(new Map()),
    findUnsettledByClientKey: vi.fn().mockResolvedValue(undefined),
    setExtendsExisting: vi.fn().mockResolvedValue(undefined),
    ...overrides.downloads,
  };
  const clients = {
    findOne: vi.fn().mockResolvedValue({ id: 4, name: 'qbit', adapterType: 'qbittorrent', enabled: true, pathMappings: [{ id: 1 }] }),
    findPreferredEnabled: vi.fn().mockResolvedValue({ id: 4 }),
    resolveConfig: vi.fn().mockResolvedValue({ id: 4, adapterType: 'qbittorrent' }),
    ...overrides.clients,
  };
  const adapter = { add: vi.fn().mockResolvedValue({ clientKey: INFO_HASH }) };
  const registry = { find: vi.fn().mockReturnValue(undefined), require: vi.fn().mockReturnValue(adapter) };
  const direct = { add: vi.fn().mockResolvedValue({ clientKey: INFO_HASH }) };
  const indexers = {
    resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'tracker', adapterType: 'torznab' }),
    resolveSeedPolicy: vi.fn().mockResolvedValue({
      id: 9,
      adapterType: 'torznab',
      seedsBack: true,
      applyTrackerSeedGoals: true,
      seedRatioGoal: null,
      seedTimeMinutes: null,
    }),
    ...overrides.indexers,
  };
  const indexerAdapter = { fetchTorrentFile: vi.fn(), ...overrides.indexerAdapter } as Record<string, ReturnType<typeof vi.fn>>;
  const indexerRegistry = { require: vi.fn().mockReturnValue(indexerAdapter) };
  const releases = {
    prepareScoringRequest: vi.fn().mockImplementation((request) => Promise.resolve(prepareScoringRequest(request, []))),
    find: vi.fn().mockReturnValue(undefined),
    search: vi.fn(),
    forget: vi.fn(),
    ...overrides.releases,
  } as Record<string, ReturnType<typeof vi.fn>>;
  const notifier = {
    notifyApprovers: vi.fn().mockResolvedValue(undefined),
    notifyInterested: vi.fn().mockResolvedValue(undefined),
    notifyResponsible: vi.fn().mockResolvedValue(undefined),
  };
  const gateway = { emitChanged: vi.fn(), emitProgress: vi.fn() };
  const events = { emit: vi.fn() };

  const batches = {
    findKinds: vi.fn().mockResolvedValue(new Map()),
    summaries: vi.fn().mockResolvedValue(new Map()),
    findImportedUnitIndexes: vi.fn().mockResolvedValue([]),
  };

  const releaseFacts = { upsert: vi.fn().mockResolvedValue(undefined) };

  const service = new RequestFulfillmentService(
    requests as never,
    downloads as never,
    clients as never,
    registry as never,
    direct as never,
    indexers as never,
    indexerRegistry as never,
    releases as never,
    notifier as never,
    gateway as never,
    events as never,
    { canSee: vi.fn().mockResolvedValue(false) } as never,
    batches as never,
    releaseFacts as never,
  );

  return {
    service,
    requests,
    downloads,
    adapter,
    indexerAdapter,
    releases,
    batches,
    releaseFacts,
  };
}

describe('RequestFulfillmentService.grab', () => {
  it('refuses to grab for a batch request', async () => {
    const { service, batches, adapter, requests } = makeService();
    batches.findKinds.mockResolvedValue(new Map([[7, 'batch']]));

    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);

    expect(adapter.add).not.toHaveBeenCalled();
    expect(requests.claimForGrab).not.toHaveBeenCalled();
  });

  it('refuses to list releases for a batch request', async () => {
    const { service, batches, releases } = makeService();
    batches.findKinds.mockResolvedValue(new Map([[7, 'batch']]));

    await expect(service.listReleases(7)).rejects.toThrow(BadRequestException);

    expect(releases.search).not.toHaveBeenCalled();
  });
});

describe('RequestFulfillmentService.grab from a picked release', () => {
  const RELEASE = {
    indexerId: 9,
    guid: 'r-1',
    title: 'Dune - Frank Herbert [EPUB]',
    downloadUrl: 'https://tracker.example.com/download?tid=1',
    sizeBytes: 2_000_000,
    seeders: 31,
    leechers: 2,
    format: 'epub',
    freeleech: true,
    /** Stated by the tracker itself, which is the only source of either goal now. */
    seedRatioGoal: 2,
    seedTimeMinutes: 4320,
  };

  describe('category', () => {
    const categories = {
      id: 4,
      adapterType: 'qbittorrent',
      category: 'bookorbit',
      audiobookCategory: 'bookorbit-audio',
      comicCategory: 'bookorbit-comics',
    };

    function grabbing(release: object, torrent: Buffer, request: Partial<BookRequestRow> = {}, config: object = categories) {
      return makeService({
        requests: { findById: vi.fn().mockResolvedValue(joined(request)) },
        clients: { resolveConfig: vi.fn().mockResolvedValue(config) },
        releases: { find: vi.fn().mockReturnValue(release) },
        indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrent) },
      });
    }

    it('files a batch grab of audiobook units under the audiobook category', async () => {
      const { service, adapter } = grabbing({ ...RELEASE, title: 'Dune [M4B]', format: 'm4b' }, torrentBytes('dune.m4b'));

      await service.grabSelection(
        {
          sourceRequestId: 7,
          batchRequestId: 21,
          indexerId: 9,
          releaseGuid: 'r-1',
          downloadClientId: 4,
          wantedPaths: ['dune.m4b'],
          mediaKind: 'audiobook',
        },
        user(),
      );

      expect(adapter.add).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'bookorbit-audio', wantedPaths: ['dune.m4b'] }),
        expect.anything(),
      );
    });
  });

  it('grab still sends a whole torrent without wantedPaths', async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(adapter.add.mock.calls[0]![0]).not.toHaveProperty('wantedPaths');
  });

  it('grabSelection writes the attempt under the batch request and narrows the add to the wanted files', async () => {
    const { service, downloads, adapter, requests } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grabSelection(
      {
        sourceRequestId: 7,
        batchRequestId: 21,
        indexerId: 9,
        releaseGuid: 'r-1',
        downloadClientId: 4,
        wantedPaths: ['a/one.epub'],
        mediaKind: 'ebook',
      },
      user(),
    );

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ requestId: 21, releaseGuid: 'r-1' }));
    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ wantedPaths: ['a/one.epub'] }), expect.anything());
    expect(requests.updateIf).toHaveBeenCalledWith(21, ['approved'], { status: 'grabbed', statusReason: null });
    expect(requests.claimForGrab).not.toHaveBeenCalled();
  });

  it('grabSelection refuses while an unsettled attempt holds the same torrent on that client', async () => {
    const { service, downloads, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
      downloads: { findUnsettledByClientKey: vi.fn().mockResolvedValue({ id: 3, status: 'downloading' }) },
    });

    await expect(
      service.grabSelection(
        {
          sourceRequestId: 7,
          batchRequestId: 21,
          indexerId: 9,
          releaseGuid: 'r-1',
          downloadClientId: 4,
          wantedPaths: ['a/one.epub'],
          mediaKind: 'ebook',
        },
        user(),
      ),
    ).rejects.toThrow('This torrent is still downloading for another batch. Try again when it finishes.');
    expect(downloads.findUnsettledByClientKey).toHaveBeenCalledWith(4, expect.stringMatching(/^[0-9a-f]{40}$/));
    expect(downloads.create).not.toHaveBeenCalled();
    expect(adapter.add).not.toHaveBeenCalled();
  });

  it('grabSelection records that the download extended a torrent the client already had', async () => {
    const { service, downloads, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });
    adapter.add.mockResolvedValue({ clientKey: INFO_HASH, extended: true });

    await service.grabSelection(
      {
        sourceRequestId: 7,
        batchRequestId: 21,
        indexerId: 9,
        releaseGuid: 'r-1',
        downloadClientId: 4,
        wantedPaths: ['a/one.epub'],
        mediaKind: 'ebook',
      },
      user(),
    );

    expect(downloads.setExtendsExisting).toHaveBeenCalledWith(11);
  });

  it('grabSelection does not mark a retried add as extended', async () => {
    vi.useFakeTimers();
    try {
      const { service, downloads, adapter } = makeService({
        releases: { find: vi.fn().mockReturnValue(RELEASE) },
        indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
      });
      adapter.add
        .mockRejectedValueOnce(new ServiceUnavailableException('client busy'))
        .mockResolvedValueOnce({ clientKey: INFO_HASH, extended: true });

      const pending = service.grabSelection(
        {
          sourceRequestId: 7,
          batchRequestId: 21,
          indexerId: 9,
          releaseGuid: 'r-1',
          downloadClientId: 4,
          wantedPaths: ['a/one.epub'],
          mediaKind: 'ebook',
        },
        null,
      );
      await vi.runAllTimersAsync();
      await pending;

      expect(adapter.add).toHaveBeenCalledTimes(2);
      expect(downloads.setExtendsExisting).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('grabSelection does not mark an ordinary add as extended', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grabSelection(
      {
        sourceRequestId: 7,
        batchRequestId: 21,
        indexerId: 9,
        releaseGuid: 'r-1',
        downloadClientId: 4,
        wantedPaths: ['a/one.epub'],
        mediaKind: 'ebook',
      },
      user(),
    );

    expect(downloads.setExtendsExisting).not.toHaveBeenCalled();
  });

  it('grabSelection maps a lost unique-index race to the batch message', async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
      downloads: { create: vi.fn().mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' })) },
    });

    await expect(
      service.grabSelection(
        {
          sourceRequestId: 7,
          batchRequestId: 21,
          indexerId: 9,
          releaseGuid: 'r-1',
          downloadClientId: 4,
          wantedPaths: ['a/one.epub'],
          mediaKind: 'ebook',
        },
        user(),
      ),
    ).rejects.toThrow('This torrent is still downloading for another batch. Try again when it finishes.');
    expect(adapter.add).not.toHaveBeenCalled();
  });

  it('grabSelection goes ahead when no unsettled attempt holds the torrent', async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grabSelection(
      {
        sourceRequestId: 7,
        batchRequestId: 21,
        indexerId: 9,
        releaseGuid: 'r-1',
        downloadClientId: 4,
        wantedPaths: ['a/one.epub'],
        mediaKind: 'ebook',
      },
      user(),
    );
    expect(adapter.add).toHaveBeenCalled();
  });

  it('assertTorrentFree refuses with the same sentence', async () => {
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
      downloads: { findUnsettledByClientKey: vi.fn().mockResolvedValue({ id: 3 }) },
    });

    await expect(service.assertTorrentFree({ sourceRequestId: 7, indexerId: 9, releaseGuid: 'r-1', downloadClientId: 4 })).rejects.toThrow(
      'This torrent is still downloading for another batch. Try again when it finishes.',
    );
  });

  it.each([1, 3, 4])('returns the inspected ranking for a %s-EPUB Nyaa release', async (count) => {
    const { service, requests } = makeService({
      releases: {
        find: vi.fn().mockReturnValue({ ...RELEASE, title: 'Dune', format: undefined, infoHash: INFO_HASH }),
        prepareScoringRequest: vi.fn().mockResolvedValue({
          scoringRequest: {
            title: 'Dune',
            authors: [],
            isbns: [],
            isbn10: null,
            isbn13: null,
            language: null,
            mediaKind: 'ebook',
            preferredFormats: ['epub'],
            tiers: [{ id: 'epub', name: 'Single EPUB', conditions: { formats: ['epub'], fileLayout: 'single' } }],
          },
        }),
      },
      indexers: { resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'Nyaa', adapterType: 'nyaa' }) },
      indexerAdapter: {
        fetchTorrentFile: vi
          .fn()
          .mockResolvedValue(
            multiFileTorrent(count === 3 ? ['Dune.epub', 'Dune.mobi', 'Dune.azw3'] : Array.from({ length: count }, (_, i) => `Dune ${i + 1}.epub`)),
          ),
      },
    });
    const inspection = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(requests.findById).toHaveBeenCalledTimes(1);
    expect(inspection.ranking?.score).toEqual(expect.any(Number));
    expect(inspection.unitCount).toBe(count === 4 ? 4 : 1);
    expect(inspection).toMatchObject({
      ranking:
        count !== 4
          ? { tier: 0, profileMismatch: null, inspectionWanted: false, fileCount: count, format: 'epub' }
          : {
              tier: null,
              profileMismatch: { failures: [expect.objectContaining({ code: 'fileLayout', actual: 'multi' })] },
              inspectionWanted: false,
              fileCount: 4,
            },
    });
  });

  describe('inspection ranking resilience', () => {
    it.each(['settings', 'ranking'])('returns inspection when %s fails and logs a sanitized error', async (failure) => {
      const { service, releases, requests } = makeService({
        releases: { find: vi.fn<() => ReleaseCandidate>().mockReturnValue({ ...RELEASE, infoHash: INFO_HASH }) },
        indexerAdapter: { fetchTorrentFile: vi.fn<() => Promise<Buffer>>().mockResolvedValue(torrentBytes()) },
      });
      const error = new BadRequestException('bad "ranking"');
      if (failure === 'settings') releases.prepareScoringRequest.mockRejectedValue(error);
      else vi.spyOn(service, 'rankInspected').mockRejectedValue(error);
      const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({ totalFiles: 1, ranking: null });
      expect(requests.findById).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining(
          '[book_request.release_rank] [fail] requestId=7 errorClass=BadRequestException error="bad \\"ranking\\"" - inspection ranking failed',
        ),
      );
      warning.mockRestore();
    });
  });

  it('returns null ranking without a hash or exact metadata, without loading the request', async () => {
    const { service, requests, releases } = makeService();
    const inspection = { totalFiles: null } as import('@bookorbit/types').ReleaseFileInspection;
    expect(await service.rankInspected(7, RELEASE, 'Nyaa', inspection)).toBeNull();
    expect(await service.rankInspected(7, { ...RELEASE, infoHash: INFO_HASH }, 'Nyaa', inspection)).toBeNull();
    expect(requests.findById).not.toHaveBeenCalled();
    expect(releases.prepareScoringRequest).not.toHaveBeenCalled();
  });

  it('writes fresh torrent facts once and does not rewrite cached inspections', async () => {
    const { service, releaseFacts } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, infoHash: INFO_HASH.toUpperCase() }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });
    await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(releaseFacts.upsert).toHaveBeenCalledExactlyOnceWith({
      infoHash: INFO_HASH,
      fileCount: 1,
      unitCount: 1,
      primaryFileCount: 1,
      formats: ['epub'],
    });
  });

  it('keeps inspection successful when saving facts fails', async () => {
    const { service, releaseFacts } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, infoHash: INFO_HASH }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    releaseFacts.upsert.mockRejectedValue(new Error('database "offline"'));
    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({ totalFiles: 1 });
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('[book_request.release_facts] [fail]'));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('error="database \\"offline\\""'));
    warning.mockRestore();
  });

  it('does not save facts for a torrent release without a candidate hash', async () => {
    const { service, releaseFacts } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, infoHash: undefined, magnet: undefined }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });
    await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(releaseFacts.upsert).not.toHaveBeenCalled();
  });

  it('inspection carries a selection manifest for a multi-book torrent', async () => {
    const root = '7th Time Loop [Seven Seas] [Retail]';
    const paths = [1, 2, 3, 4, 5].map((n) => `Light Novels/Vol 0${n}.epub`).concat(['Extras/pack.zip', 'Extras/cover.jpg']);
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(namedTorrent(root, paths)) },
    });

    const inspection = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(inspection.selection?.rootName).toBe(root);
    expect(inspection.selection?.files).toHaveLength(7);
    expect(inspection.selection?.files.slice(0, 5).map((file) => file.unitIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(inspection.selection?.files.find((file) => file.path === 'Extras/pack.zip')?.unitIndex).toBeNull();
    expect(inspection.selection?.files.find((file) => file.path === 'Extras/cover.jpg')?.unitIndex).toBeNull();
    expect(inspection.selection?.units).toHaveLength(5);
  });

  describe('already imported units', () => {
    const paths = [1, 2, 3].map((n) => `Vol 0${n}.epub`);
    function multi() {
      return makeService({
        releases: { find: vi.fn().mockReturnValue(RELEASE) },
        indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(namedTorrent('Pack', paths)) },
      });
    }
    it('scopes the lookup to the viewer own batches', async () => {
      const { service, batches } = multi();
      batches.findImportedUnitIndexes.mockResolvedValue([1]);

      const inspection = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(batches.findImportedUnitIndexes).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{40}$/), 1);
      expect(inspection.selection?.alreadyImported).toEqual([1]);
    });
    it('lets a user who manages book requests see every batch', async () => {
      const { service, batches } = multi();
      const manager = { id: 2, name: 'Mo', isSuperuser: false, permissions: ['manage_book_requests'] } as unknown as RequestUser;

      await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, manager);
      await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, { ...manager, permissions: [], isSuperuser: true } as RequestUser);

      expect(batches.findImportedUnitIndexes).toHaveBeenNthCalledWith(1, expect.stringMatching(/^[0-9a-f]{40}$/), null);
      expect(batches.findImportedUnitIndexes).toHaveBeenNthCalledWith(2, expect.stringMatching(/^[0-9a-f]{40}$/), null);
    });
    it('does not write the viewer part into the cached inspection', async () => {
      const { service, batches } = multi();
      batches.findImportedUnitIndexes.mockResolvedValueOnce([0]).mockResolvedValueOnce([]);

      const first = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
      const second = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(first.selection?.alreadyImported).toEqual([0]);
      expect(second.selection?.alreadyImported).toEqual([]);
    });
  });

  it('inspection has no selection manifest for a single-book torrent', async () => {
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(namedTorrent('Dune', ['Dune.epub', 'cover.jpg'])) },
    });

    const inspection = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(inspection.selection).toBeNull();
  });

  /** A .torrent over the file cap is refused earlier, so the truncated plan is built directly. */
  it('inspection has no selection manifest when the plan is truncated', () => {
    const inputs = Array.from({ length: 2001 }, (_, index) => ({ path: `book-${index}.epub`, sizeBytes: 1 }));
    const plan = interpretRelease(inputs);

    expect(plan.truncated).toBe(true);
    expect(selectionManifest(plan, 'release', inputs)).toBeNull();
  });

  /** Jackett's Nyaa with "Prefer Magnet Links" off publishes both. */
  it('prefers the .torrent over the magnet when the indexer published both, so its files can be listed', async () => {
    const torrent = multiFileTorrent(['v01.epub', 'v02.epub']);
    const magnet = `magnet:?xt=urn:btih:${torrentMetadataFromFile(torrent).infoHash}`;
    const { service, downloads, indexerAdapter } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, magnet }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrent) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({
      source: 'torrent_file',
      totalFiles: 2,
    });
    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(indexerAdapter.fetchTorrentFile).toHaveBeenCalledOnce();
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'torrent_file' }));
  });

  it('keeps the magnet when the .torrent beside it is a different torrent', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, magnet: MAGNET }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes('not-the-release.epub')) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({ source: 'magnet' });
    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'magnet', clientKey: INFO_HASH }));
  });

  it('falls back to the magnet when the .torrent beside it cannot be fetched', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, magnet: MAGNET }) },
      indexerAdapter: {
        fetchTorrentFile: vi.fn().mockRejectedValue(new IndexerSearchException('error', 'The indexer answered 404 for that download link')),
      },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'magnet', clientKey: INFO_HASH }));
  });
});

describe('RequestFulfillmentService.listReleases', () => {
  it('prepares validation before starting and forwards progress to the search', async () => {
    const { service, releases } = makeService();
    const search = await service.prepareReleaseSearch(7);
    expect(releases.search).not.toHaveBeenCalled();
    const onProgress = vi.fn();
    await search(onProgress);
    expect(releases.search).toHaveBeenCalledWith(expect.anything(), { refresh: undefined, overrides: undefined, onProgress, interactive: true });
  });

  it('rejects retired media before starting the search', async () => {
    const { service, releases } = makeService({ requests: { findById: vi.fn().mockResolvedValue(joined({ mediaKind: 'comic' } as never)) } });
    await expect(service.prepareReleaseSearch(7)).rejects.toThrow(BadRequestException);
    expect(releases.search).not.toHaveBeenCalled();
  });

  it('does not apply an automatic source limit to the manual release picker', async () => {
    const { service, releases } = makeService({
      requests: { findById: vi.fn().mockResolvedValue(joined({ sourceIds: [4] } as never)) },
    });

    await service.listReleases(7);

    const options = releases.search.mock.calls[0]![1] as Record<string, unknown>;
    expect(options).not.toHaveProperty('sourceIds');
  });
});
