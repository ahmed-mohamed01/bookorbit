import { Logger, BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { NotificationType, UNSETTLED_BOOK_REQUEST_DOWNLOAD_STATUSES, WORKER_WRITABLE_BOOK_REQUEST_STATUSES } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import type { BookRequestDownloadRow, BookRequestRow } from '../../../db/schema';
import { newznabClientKey } from '../indexers/adapters/newznab.adapter';
import { type ReleaseCandidate, IndexerRetryExhaustedException, IndexerSearchException } from '../indexers/indexer-adapter';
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
    batches as never,
    releaseFacts as never,
  );

  return {
    service,
    requests,
    downloads,
    clients,
    adapter,
    direct,
    registry,
    indexers,
    indexerAdapter,
    indexerRegistry,
    releases,
    notifier,
    gateway,
    events,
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

  it('records the attempt before calling the client, so an add never outlives its row', async () => {
    const { service, downloads, adapter, events } = makeService();

    await service.grab(7, { magnet: MAGNET }, user());

    expect(downloads.create).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 7, source: 'magnet', clientKey: INFO_HASH, status: 'queued', releaseTitle: 'Dune' }),
    );
    expect(downloads.create.mock.invocationCallOrder[0]).toBeLessThan(adapter.add.mock.invocationCallOrder[0]);
    expect(events.emit).toHaveBeenCalledWith('book-request.download.queued');
    expect(events.emit.mock.invocationCallOrder[0]).toBeGreaterThan(downloads.create.mock.invocationCallOrder[0]);
  });

  it('marks who grabbed it, because only an unattended attempt may be retried unattended', async () => {
    const { service, downloads } = makeService();

    await service.grab(7, { magnet: MAGNET }, user());
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ automated: false }));

    await service.grab(7, { magnet: MAGNET }, null);
    expect(downloads.create).toHaveBeenLastCalledWith(expect.objectContaining({ automated: true }));
  });

  /**
   * The infohash is derived from the trimmed link, so the client has to be handed the same one.
   * qBittorrent splits its `urls` field on newlines, and a pasted trailing one is invisible.
   */
  it('hands the client the trimmed magnet the hash was derived from', async () => {
    const { service, adapter } = makeService();
    await service.grab(7, { magnet: `  ${MAGNET}\n` }, user());
    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ magnet: MAGNET, clientKey: INFO_HASH }), expect.anything());
  });

  it('files a hand-pasted magnet under the default category, since nothing says it is a comic', async () => {
    const { service, adapter } = makeService({
      clients: {
        resolveConfig: vi
          .fn()
          .mockResolvedValue({ id: 4, adapterType: 'qbittorrent', category: 'bookorbit', audiobookCategory: null, comicCategory: 'comics' }),
      },
    });

    await service.grab(7, { magnet: MAGNET }, user());

    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit' }), expect.anything());
  });

  it('files a hand-uploaded .torrent of comic archives under the comic category, from its file list', async () => {
    const { service, adapter } = makeService({
      clients: {
        resolveConfig: vi
          .fn()
          .mockResolvedValue({ id: 4, adapterType: 'qbittorrent', category: 'bookorbit', audiobookCategory: null, comicCategory: 'comics' }),
      },
    });

    await service.grab(7, { torrentFileBase64: torrentBytes('saga-01.cbz').toString('base64'), torrentFileName: 'saga.torrent' }, user());

    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'comics' }), expect.anything());
  });

  /** The size of what the release carries; a magnet does not state one, so it stays null. */
  it('records no release size for a magnet', async () => {
    const { service, downloads } = makeService();
    await service.grab(7, { magnet: MAGNET }, user());
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ releaseSizeBytes: null }));
  });

  it('moves the request to grabbed once the client has it', async () => {
    const { service, requests } = makeService();
    await service.grab(7, { magnet: MAGNET }, user());
    expect(requests.updateIf).toHaveBeenCalledWith(7, ['grabbed'], { status: 'grabbed', statusReason: null });
  });

  /** Someone who hid the failure still wants the book, so the retry puts it back on their list. */
  it('un-hides a request that someone had dismissed as failed', async () => {
    const { service, requests } = makeService();
    await service.grab(7, { magnet: MAGNET }, user());
    expect(requests.clearDismissals).toHaveBeenCalledWith(7);
  });

  it('fails the attempt but not the request when the client rejects the add', async () => {
    const { service, downloads, registry, requests } = makeService();
    registry.require.mockReturnValue({ add: vi.fn().mockRejectedValue(new BadRequestException('qBittorrent rejected the torrent')) });

    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);

    expect(downloads.update).toHaveBeenCalledWith(11, expect.objectContaining({ status: 'failed' }));
    // The grab claimed the request before calling out, so the request does get written: back to
    // exactly where it started, which is what keeps the picker offering another release. Only if
    // the claim is still ours, so a cancellation that landed mid-grab is not rolled back over.
    expect(requests.updateIf).toHaveBeenCalledWith(7, ['grabbed'], { status: 'approved' });
    expect(requests.updateIf).not.toHaveBeenCalledWith(7, expect.anything(), expect.objectContaining({ status: 'failed' }));
  });

  it('retries one transient client failure for automation without creating another attempt', async () => {
    vi.useFakeTimers();
    try {
      const { service, downloads, adapter } = makeService();
      adapter.add.mockRejectedValueOnce(new ServiceUnavailableException('qBittorrent is restarting')).mockResolvedValueOnce({ clientKey: INFO_HASH });

      const grabbed = service.grab(7, { magnet: MAGNET }, null);
      await vi.advanceTimersByTimeAsync(500);
      await grabbed;

      expect(adapter.add).toHaveBeenCalledTimes(2);
      expect(downloads.create).toHaveBeenCalledTimes(1);
      expect(downloads.update).not.toHaveBeenCalledWith(11, expect.objectContaining({ status: 'failed' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a transient client failure from a manual grab', async () => {
    const { service, downloads, adapter } = makeService();
    adapter.add.mockRejectedValue(new ServiceUnavailableException('qBittorrent is restarting'));

    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toMatchObject({
      status: 503,
      response: { errorCode: 'GRAB_CLIENT_UNAVAILABLE', errorMeta: { client: 'qbit' } },
    });

    expect(adapter.add).toHaveBeenCalledTimes(1);
    expect(downloads.create).toHaveBeenCalledTimes(1);
  });

  /** Two approvers on one request: whoever loses the claim is told, not silently ignored. */
  it('refuses a second concurrent grab rather than starting two releases for one request', async () => {
    const { service, downloads, requests } = makeService();
    requests.claimForGrab.mockResolvedValue('moved');

    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(ConflictException);
    expect(downloads.create).not.toHaveBeenCalled();
  });

  /**
   * The documented retry path: the work was requested again while this one sat at `failed`, so the
   * new request holds the dedupe claim and re-grabbing the old one collides with it. A coded 409,
   * not the raw Postgres violation the approver used to get as a 500.
   */
  it('refuses a re-grab whose work another live request has taken over', async () => {
    const { service, downloads, requests } = makeService();
    requests.claimForGrab.mockResolvedValue('duplicate');

    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(/already requested this book again/);
    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(ConflictException);
    expect(downloads.create).not.toHaveBeenCalled();
  });

  it('reads the infohash and name out of a .torrent upload', async () => {
    const { service, downloads } = makeService();
    // d4:infod4:name8:dune.epubee - a minimal bencoded dictionary with a name.
    const torrent = Buffer.from('d4:infod4:name9:dune.epubee').toString('base64');

    await service.grab(7, { torrentFileBase64: torrent, torrentFileName: 'upload.torrent' }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'torrent_file', releaseTitle: 'dune.epub' }));
  });

  it('refuses both a magnet and a file at once', async () => {
    const { service } = makeService();
    await expect(service.grab(7, { magnet: MAGNET, torrentFileBase64: 'ZA==' }, user())).rejects.toThrow(BadRequestException);
  });

  it('refuses neither', async () => {
    const { service } = makeService();
    await expect(service.grab(7, {}, user())).rejects.toThrow(BadRequestException);
  });

  /**
   * Finalize resolves its destination from the request row. Without a library the download would
   * run to completion and then stop at "missing destination".
   */
  it('refuses a request with no destination library before anything is downloaded', async () => {
    const { service, adapter } = makeService({ requests: { findById: vi.fn().mockResolvedValue(joined({ targetLibraryId: null })) } });

    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);
    expect(adapter.add).not.toHaveBeenCalled();
  });

  it('refuses to grab a request that is still pending approval', async () => {
    const { service } = makeService({ requests: { findById: vi.fn().mockResolvedValue(joined({ status: 'pending' })) } });
    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);
  });

  it('allows a re-grab after a failed attempt', async () => {
    const { service, adapter } = makeService({ requests: { findById: vi.fn().mockResolvedValue(joined({ status: 'failed' })) } });
    await service.grab(7, { magnet: MAGNET }, user());
    expect(adapter.add).toHaveBeenCalled();
  });

  it('reports a duplicate infohash as a conflict rather than a 500', async () => {
    const { service } = makeService({
      downloads: { create: vi.fn().mockRejectedValue(new Error('Failed query', { cause: Object.assign(new Error('dup'), { code: '23505' }) })) },
    });
    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(ConflictException);
  });

  it('explains that no download client is configured', async () => {
    const { service } = makeService({ clients: { findPreferredEnabled: vi.fn().mockResolvedValue(undefined) } });
    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);
  });

  it('refuses a client the operator has disabled', async () => {
    const { service } = makeService({ clients: { findOne: vi.fn().mockResolvedValue({ id: 4, name: 'qbit', enabled: false }) } });
    await expect(service.grab(7, { downloadClientId: 4, magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);
  });

  /**
   * A client with no mapping declares no directory the import may read out of, so the attempt
   * would seed for hours and then be refused. Rows predating that rule are what reaches this.
   */
  it('refuses a client with no path mapping rather than downloading something it cannot import', async () => {
    const { service, downloads } = makeService({
      clients: { findOne: vi.fn().mockResolvedValue({ id: 4, name: 'qbit', adapterType: 'qbittorrent', enabled: true, pathMappings: [] }) },
    });

    await expect(service.grab(7, { downloadClientId: 4, magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);
    expect(downloads.create).not.toHaveBeenCalled();
  });

  /**
   * A client that stages its own files lands them under a root BookOrbit owns, so it has no import
   * root to declare and is saved without mappings by design. The rule that lets it be saved without
   * one has to let it grab without one too, or the saved config can never be used.
   */
  it('grabs through a staging client that has no path mapping', async () => {
    const { service, downloads, registry } = makeService({
      clients: {
        findOne: vi.fn().mockResolvedValue({ id: 4, name: 'torbox', adapterType: 'torbox', enabled: true, pathMappings: [] }),
        resolveConfig: vi.fn().mockResolvedValue({ id: 4, adapterType: 'torbox' }),
      },
    });
    registry.find.mockReturnValue({ stage: vi.fn() });

    await service.grab(7, { downloadClientId: 4, magnet: MAGNET }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ downloadClientId: 4 }));
  });

  it('404s an unknown request', async () => {
    const { service } = makeService({ requests: { findById: vi.fn().mockResolvedValue(undefined) } });
    await expect(service.grab(7, { magnet: MAGNET }, user())).rejects.toThrow(NotFoundException);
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

  it('resolves the release server-side and snapshots what the indexer said about it', async () => {
    const { service, downloads, indexerAdapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(indexerAdapter.fetchTorrentFile).toHaveBeenCalled();
    expect(downloads.create).toHaveBeenCalledWith(
      expect.objectContaining({
        indexerId: 9,
        releaseGuid: 'r-1',
        releaseTitle: 'Dune - Frank Herbert [EPUB]',
        releaseSeeders: 31,
        releaseFormat: 'epub',
        freeleech: true,
        source: 'torrent_file',
      }),
    );
  });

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

    it('files an audiobook request under the audiobook category', async () => {
      const { service, adapter } = grabbing({ ...RELEASE, title: 'Dune [M4B]', format: 'm4b' }, torrentBytes('dune.m4b'), { mediaKind: 'audiobook' });

      await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit-audio' }), expect.anything());
    });

    it('files a comic archive on an ebook request under the comic category', async () => {
      const { service, adapter } = grabbing({ ...RELEASE, title: 'Saga 01 [CBZ]', format: 'cbz' }, torrentBytes('saga-01.cbz'), {
        mediaKind: 'ebook',
      });

      await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit-comics' }), expect.anything());
    });

    it('trusts the files over the stated format: a CBZ-titled release of EPUBs is not a comic', async () => {
      const { service, adapter } = grabbing({ ...RELEASE, title: 'Saga 01 [CBZ]', format: 'cbz' }, torrentBytes('saga-01.epub'), {
        mediaKind: 'ebook',
      });

      await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit' }), expect.anything());
    });

    it('keeps a release mixing comics and ebooks under the default category', async () => {
      const { service, adapter } = grabbing({ ...RELEASE, format: 'cbz' }, multiFileTorrent(['Saga 01.cbz', 'Saga Companion.epub']), {
        mediaKind: 'ebook',
      });

      await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit' }), expect.anything());
    });

    it('files any other ebook release under the default category', async () => {
      const { service, adapter } = grabbing(RELEASE, torrentBytes(), { mediaKind: 'ebook' });

      await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit' }), expect.anything());
    });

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

    it('falls back to the default category for a medium with no override', async () => {
      const { service, adapter } = grabbing(
        { ...RELEASE, title: 'Dune [M4B]', format: 'm4b' },
        torrentBytes('dune.m4b'),
        { mediaKind: 'audiobook' },
        {
          ...categories,
          audiobookCategory: null,
        },
      );

      await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

      expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ category: 'bookorbit' }), expect.anything());
    });
  });

  it('keeps the release page and the request to review it on the attempt', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, infoUrl: 'https://tracker.example.com/details/1' }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1', holdForReview: true }, user());

    expect(downloads.create).toHaveBeenCalledWith(
      expect.objectContaining({ releaseInfoUrl: 'https://tracker.example.com/details/1', holdForReview: true }),
    );
  });

  it('files a grab on its score unless the sender asked to review it', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ releaseInfoUrl: null, holdForReview: false }));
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

  it('hands a magnet redirect from a Torznab download endpoint to the torrent client', async () => {
    const { service, downloads, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue({ magnet: MAGNET }) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'magnet', clientKey: INFO_HASH }));
    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ magnet: MAGNET, clientKey: INFO_HASH }), expect.anything());
  });

  it('refreshes an expired managed download URL once and keeps the exact release', async () => {
    const fresh = { ...RELEASE, downloadUrl: 'https://prowlarr.example.test/fresh' };
    const { service, releases, indexerAdapter } = makeService({
      releases: {
        find: vi.fn().mockReturnValue(RELEASE),
        refreshCandidate: vi.fn().mockResolvedValue(fresh),
      },
      indexers: {
        resolveConfig: vi.fn().mockResolvedValue({
          id: 9,
          name: 'managed tracker',
          adapterType: 'torznab',
          managerId: 3,
          applyTrackerSeedGoals: true,
          seedRatioGoal: null,
          seedTimeMinutes: null,
        }),
      },
      indexerAdapter: {
        fetchTorrentFile: vi
          .fn()
          .mockRejectedValueOnce(new IndexerSearchException('error', 'The indexer answered 404 for that download link'))
          .mockResolvedValueOnce(torrentBytes()),
      },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(releases.refreshCandidate).toHaveBeenCalledWith(7, 9, RELEASE);
    expect(indexerAdapter.fetchTorrentFile).toHaveBeenNthCalledWith(2, fresh, expect.anything());
  });

  it('reports the original refusal when refreshing a managed release fails', async () => {
    const refusal = new IndexerSearchException('error', 'The indexer answered 404 for that download link');
    const { service, indexerAdapter } = makeService({
      releases: {
        find: vi.fn().mockReturnValue(RELEASE),
        refreshCandidate: vi.fn().mockRejectedValue(new Error('the stored credential could not be read')),
      },
      indexers: {
        resolveConfig: vi.fn().mockResolvedValue({
          id: 9,
          name: 'managed tracker',
          adapterType: 'torznab',
          managerId: 3,
          applyTrackerSeedGoals: true,
          seedRatioGoal: null,
          seedTimeMinutes: null,
        }),
      },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockRejectedValue(refusal) },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toThrow(/404 for that download link/);
    expect(indexerAdapter.fetchTorrentFile).toHaveBeenCalledOnce();
  });

  it('fetches a Newznab release and hands its NZB to an NZBGet client', async () => {
    const nzb = Buffer.from('<?xml version="1.0"?><nzb />');
    const clientKey = newznabClientKey(9, 'r-1');
    const { service, downloads, adapter, indexerAdapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      clients: {
        findOne: vi.fn().mockResolvedValue({ id: 8, name: 'nzbget', adapterType: 'nzbget', enabled: true, pathMappings: [{ id: 1 }] }),
        findPreferredEnabled: vi.fn().mockResolvedValue({ id: 8 }),
        resolveConfig: vi.fn().mockResolvedValue({ id: 8, adapterType: 'nzbget' }),
      },
      indexers: { resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'usenet', adapterType: 'newznab' }) },
      indexerAdapter: { fetchNzbFile: vi.fn().mockResolvedValue(nzb) },
    });
    adapter.add.mockResolvedValue({ clientKey });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(indexerAdapter.fetchNzbFile).toHaveBeenCalledWith(RELEASE, expect.objectContaining({ adapterType: 'newznab' }));
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'nzb_file', clientKey, downloadClientId: 8 }));
    expect(adapter.add).toHaveBeenCalledWith(
      expect.objectContaining({ nzbFile: nzb, nzbFileName: 'Dune - Frank Herbert [EPUB].nzb', clientKey }),
      expect.anything(),
    );
  });

  it.each([true, false])('does not restart an exhausted NZB retry budget (automated=%s)', async (automated) => {
    const exhausted = new IndexerRetryExhaustedException('throttled', 'The indexer is still rate limiting us');
    const fetchNzbFile = vi.fn().mockRejectedValue(exhausted);
    const { service, downloads, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: { resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'usenet', adapterType: 'newznab' }) },
      indexerAdapter: { fetchNzbFile },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, automated ? null : user())).rejects.toMatchObject({
      response: { errorCode: 'GRAB_SOURCE_UNAVAILABLE', statusCode: 503 },
      cause: exhausted,
    });
    expect(fetchNzbFile).toHaveBeenCalledTimes(1);
    expect(downloads.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: 'nzb_file', status: 'failed', automated }));
    expect(adapter.add).not.toHaveBeenCalled();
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

  it('inspects the torrent without creating an attempt and reuses it for the following grab', async () => {
    const { service, downloads, adapter, indexerAdapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({
      source: 'torrent_file',
      status: 'ready',
      totalFiles: 1,
      primaryFileCount: 1,
      files: [{ path: 'dune.epub', bookFile: true }],
    });
    expect(downloads.create).not.toHaveBeenCalled();
    expect(adapter.add).not.toHaveBeenCalled();

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(indexerAdapter.fetchTorrentFile).toHaveBeenCalledTimes(1);
  });

  /**
   * RAR and ZIP packaging is ordinary on private trackers. The layout is genuinely unknowable
   * until the archive is open, so it is reported as unknown and judged after the download rather
   * than refused on a guess.
   */
  it('sends an archived release and reports its contents as unknown until it is extracted', async () => {
    const { service, downloads, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes('wrapped.zip')) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({
      status: 'contents_unknown',
      unitCount: 0,
      containerCount: 1,
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(downloads.create).toHaveBeenCalled();
    expect(adapter.add).toHaveBeenCalled();
  });

  /**
   * The bytes are the expensive part. A release holding several books is sent and the question is
   * asked once it has landed, rather than refused on a guess and downloaded again later.
   */
  it('sends a release holding several books and says how many it holds', async () => {
    const { service, downloads, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(multiFileTorrent(['one.epub', 'two.epub', 'cover.jpg'])) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({
      status: 'multiple_supported_files',
      unitCount: 2,
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(downloads.create).toHaveBeenCalled();
    expect(adapter.add).toHaveBeenCalled();
  });

  /** One book in several parts is a clean import now, so the picker must not call it a problem. */
  it('reports a multipart audiobook as ready rather than as many book files', async () => {
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(multiFileTorrent(['Chapter 1.mp3', 'Chapter 2.mp3', 'cover.jpg'])) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toMatchObject({
      status: 'ready',
      unitCount: 1,
      units: [expect.objectContaining({ mediaKind: 'audiobook', contentFileCount: 2 })],
    });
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

  it('bounds the manifest response even when every listed file is supported', async () => {
    const names = Array.from({ length: 201 }, (_, index) => `book-${index}.epub`);
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(multiFileTorrent(names)) },
    });

    const inspection = await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(inspection).toMatchObject({
      status: 'multiple_supported_files',
      totalFiles: 201,
      primaryFileCount: 201,
      truncated: true,
    });
    expect(inspection.files).toHaveLength(200);
  });

  it('explains that a magnet needs swarm metadata before its files are knowable', async () => {
    const { service, indexerAdapter } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, downloadUrl: undefined, magnet: MAGNET }) },
    });

    await expect(service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).resolves.toEqual({
      source: 'magnet',
      ranking: null,
      status: 'metadata_unavailable',
      files: [],
      totalFiles: null,
      primaryFileCount: null,
      truncated: false,
      units: [],
      unitCount: 0,
      ignoredFileCount: 0,
      containerCount: 0,
      selection: null,
    });
    expect(indexerAdapter.fetchTorrentFile).not.toHaveBeenCalled();
  });

  it('refuses qBittorrent for a direct-file release before recording an attempt', async () => {
    const directRelease = { ...RELEASE, downloadUrl: 'https://www.gutenberg.org/ebooks/2868.epub', format: 'epub' };
    const { service, downloads } = makeService({
      clients: {
        findOne: vi.fn().mockResolvedValue({ id: 4, name: 'qBittorrent', adapterType: 'qbittorrent', enabled: true, pathMappings: [{ id: 1 }] }),
      },
      indexers: {
        resolveConfig: vi.fn().mockResolvedValue({
          id: 9,
          name: 'Project Gutenberg',
          adapterType: 'project-gutenberg',
          seedRatioGoal: null,
        }),
      },
      releases: { find: vi.fn().mockReturnValue(directRelease) },
      indexerAdapter: {
        resolveFile: vi.fn().mockResolvedValue({
          url: directRelease.downloadUrl,
          fileName: '2868.epub',
          sizeBytes: 1234,
          format: 'epub',
        }),
      },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1', downloadClientId: 4 }, user())).rejects.toMatchObject({
      status: 400,
      message: 'Download client "qBittorrent" cannot fetch a direct file',
    });
    expect(downloads.create).not.toHaveBeenCalled();
  });

  it('routes a direct-file release to the built-in downloader when no client is named', async () => {
    const directRelease = { ...RELEASE, downloadUrl: 'https://www.gutenberg.org/ebooks/2868.epub', format: 'epub' };
    const { service, clients, downloads, direct, adapter } = makeService({
      indexers: {
        resolveConfig: vi.fn().mockResolvedValue({
          id: 9,
          name: 'Project Gutenberg',
          adapterType: 'project-gutenberg',
          seedRatioGoal: null,
        }),
      },
      releases: { find: vi.fn().mockReturnValue(directRelease) },
      indexerAdapter: {
        resolveFile: vi.fn().mockResolvedValue({
          url: directRelease.downloadUrl,
          fileName: '2868.epub',
          sizeBytes: 1234,
          format: 'epub',
        }),
      },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    // No client is resolved at all: there is no row for the built-in downloader to be found in.
    expect(clients.findPreferredEnabled).not.toHaveBeenCalled();
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ downloadClientId: null, source: 'direct_url' }));
    expect(direct.add).toHaveBeenCalledWith(expect.objectContaining({ fileUrl: directRelease.downloadUrl, fileName: '2868.epub' }));
    expect(adapter.add).not.toHaveBeenCalled();
  });

  /**
   * A direct source states its format out of band, and its URL often ends in something that is not
   * a filename at all. Staging that answer unchanged is how a release was reported ready, fetched
   * in full, and only then refused by an importer that classifies by extension alone.
   */
  it('stages a nameless direct file under its declared format, and reports it ready', async () => {
    const directRelease = { ...RELEASE, downloadUrl: 'https://archive.org/download/frankenstein/get', format: 'epub' };
    const { service, direct } = makeService({
      indexers: {
        resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'Internet Archive', adapterType: 'internet-archive', seedRatioGoal: null }),
      },
      releases: { find: vi.fn().mockReturnValue(directRelease) },
      indexerAdapter: {
        resolveFile: vi.fn().mockResolvedValue({ url: directRelease.downloadUrl, fileName: 'download', sizeBytes: 1234, format: 'epub' }),
      },
    });

    expect(await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).toMatchObject({
      status: 'ready',
      primaryFileCount: 1,
      files: [expect.objectContaining({ path: 'download.epub', bookFile: true })],
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    expect(direct.add).toHaveBeenCalledWith(expect.objectContaining({ downloadId: 11, fileName: 'download.epub' }));
  });

  /** Refused at inspection, which is before the fetch, rather than after downloading the whole file. */
  it('refuses a direct file whose declared format nothing can import', async () => {
    const directRelease = { ...RELEASE, downloadUrl: 'https://example.com/read/frankenstein', format: 'html' };
    const { service, downloads, direct } = makeService({
      indexers: { resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'Somewhere', adapterType: 'torznab', seedRatioGoal: null }) },
      releases: { find: vi.fn().mockReturnValue(directRelease) },
      indexerAdapter: {
        resolveFile: vi.fn().mockResolvedValue({ url: directRelease.downloadUrl, fileName: 'download', sizeBytes: 1234, format: 'html' }),
      },
    });

    expect(await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).toMatchObject({ status: 'no_supported_file' });

    // Recorded as a refused attempt the way any other unimportable release is, and never fetched.
    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({ status: 400 });
    expect(direct.add).not.toHaveBeenCalled();
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', clientKey: null }));
  });

  /** A `.zip` holding an epub is an archive the importer extracts, and `book.zip.epub` is not. */
  it('leaves a direct file that already carries an extension alone', async () => {
    const directRelease = { ...RELEASE, downloadUrl: 'https://example.com/frankenstein.zip', format: 'epub' };
    const { service, direct } = makeService({
      indexers: { resolveConfig: vi.fn().mockResolvedValue({ id: 9, name: 'Somewhere', adapterType: 'torznab', seedRatioGoal: null }) },
      releases: { find: vi.fn().mockReturnValue(directRelease) },
      indexerAdapter: {
        resolveFile: vi.fn().mockResolvedValue({ url: directRelease.downloadUrl, fileName: 'frankenstein.zip', sizeBytes: 1234, format: 'epub' }),
      },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(direct.add).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'frankenstein.zip' }));
  });

  /** The tracker states both goals and the client enforces them; BookOrbit never stops a seed. */
  it("passes the release's own seed goals to the download client at add time", async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ seedRatioGoal: 2, seedTimeMinutes: 4320 }), expect.anything());
  });

  it('applies manual dimensions independently over tracker fallback', async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: {
        resolveSeedPolicy: vi.fn().mockResolvedValue({
          id: 9,
          adapterType: 'torznab',
          seedsBack: true,
          applyTrackerSeedGoals: true,
          seedRatioGoal: 1.25,
          seedTimeMinutes: null,
        }),
      },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ seedRatioGoal: 1.25, seedTimeMinutes: 4320 }), expect.anything());
  });

  it('disables tracker fallback without disabling manual values', async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: {
        resolveSeedPolicy: vi.fn().mockResolvedValue({
          id: 9,
          adapterType: 'torznab',
          seedsBack: true,
          applyTrackerSeedGoals: false,
          seedRatioGoal: null,
          seedTimeMinutes: 90,
        }),
      },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    const payload = adapter.add.mock.calls[0]?.[0];
    expect(payload).not.toHaveProperty('seedRatioGoal');
    expect(payload).toHaveProperty('seedTimeMinutes', 90);
  });

  it.each([
    { transport: 'torrent', inspected: false },
    { transport: 'torrent', inspected: true },
    { transport: 'magnet', inspected: false },
    { transport: 'magnet', inspected: true },
  ])('omits both tracker limits for a disabled source ($transport, inspected=$inspected)', async ({ transport, inspected }) => {
    const fetchTorrentFile = vi.fn().mockResolvedValue(torrentBytes());
    const resolveSeedPolicy = vi.fn().mockResolvedValue({
      id: 9,
      adapterType: 'torznab',
      seedsBack: true,
      applyTrackerSeedGoals: true,
      seedRatioGoal: null,
      seedTimeMinutes: null,
    });
    const { service, adapter } = makeService({
      releases: {
        find: vi.fn().mockReturnValue({
          ...RELEASE,
          seedRatioGoal: 1,
          seedTimeMinutes: 4320,
          ...(transport === 'magnet' ? { downloadUrl: undefined, magnet: MAGNET } : {}),
        }),
      },
      indexers: { resolveSeedPolicy },
      indexerAdapter: { fetchTorrentFile },
    });

    if (inspected) await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    resolveSeedPolicy.mockResolvedValue({
      id: 9,
      adapterType: 'torznab',
      seedsBack: true,
      applyTrackerSeedGoals: false,
      seedRatioGoal: null,
      seedTimeMinutes: null,
    });
    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(resolveSeedPolicy).toHaveBeenCalledExactlyOnceWith(9);
    expect(adapter.add).toHaveBeenCalledTimes(1);
    expect(adapter.add.mock.calls[0]?.[0]).not.toHaveProperty('seedRatioGoal');
    expect(adapter.add.mock.calls[0]?.[0]).not.toHaveProperty('seedTimeMinutes');
    expect(fetchTorrentFile).toHaveBeenCalledTimes(transport === 'torrent' ? 1 : 0);
  });

  it('uses current policy after an inspection cache hit without fetching bytes again', async () => {
    const fetchTorrentFile = vi.fn().mockResolvedValue(torrentBytes());
    const resolveSeedPolicy = vi.fn().mockResolvedValue({
      id: 9,
      adapterType: 'torznab',
      seedsBack: true,
      applyTrackerSeedGoals: false,
      seedRatioGoal: 3,
      seedTimeMinutes: 45,
    });
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: { resolveSeedPolicy },
      indexerAdapter: { fetchTorrentFile },
    });

    await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(fetchTorrentFile).toHaveBeenCalledTimes(1);
    expect(resolveSeedPolicy).toHaveBeenCalledTimes(1);
    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ seedRatioGoal: 3, seedTimeMinutes: 45 }), expect.anything());
  });

  it.each([
    ['deleted', new NotFoundException('Indexer not found')],
    ['unavailable', new BadRequestException('Unknown indexer type: demo-tracker')],
  ])('refuses a cached release when its source is %s', async (_state, sourceError) => {
    const fetchTorrentFile = vi.fn().mockResolvedValue(torrentBytes());
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: { resolveSeedPolicy: vi.fn().mockRejectedValue(sourceError) },
      indexerAdapter: { fetchTorrentFile },
    });

    await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({
      status: 400,
      response: { errorCode: 'GRAB_RELEASE_REFUSED' },
    });

    expect(fetchTorrentFile).toHaveBeenCalledTimes(1);
    expect(adapter.add).not.toHaveBeenCalled();
  });

  it('refuses a cached release when its configured adapter type changed', async () => {
    const fetchTorrentFile = vi.fn().mockResolvedValue(torrentBytes());
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: {
        resolveSeedPolicy: vi.fn().mockResolvedValue({
          id: 9,
          adapterType: 'other-torrent',
          seedsBack: true,
          applyTrackerSeedGoals: true,
          seedRatioGoal: null,
          seedTimeMinutes: null,
        }),
      },
      indexerAdapter: { fetchTorrentFile },
    });

    await service.inspectRelease(7, { indexerId: 9, releaseGuid: 'r-1' }, user());
    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({
      status: 400,
      response: { errorCode: 'GRAB_RELEASE_REFUSED' },
    });

    expect(fetchTorrentFile).toHaveBeenCalledTimes(1);
    expect(adapter.add).not.toHaveBeenCalled();
  });

  it('propagates a transient policy read failure without misreporting the source as unavailable', async () => {
    const policyError = new Error('database unavailable');
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: { resolveSeedPolicy: vi.fn().mockRejectedValue(policyError) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toBe(policyError);
    expect(adapter.add).not.toHaveBeenCalled();
  });

  it('keeps one policy snapshot across a transient client retry', async () => {
    const resolveSeedPolicy = vi.fn().mockResolvedValue({
      id: 9,
      adapterType: 'torznab',
      seedsBack: true,
      applyTrackerSeedGoals: false,
      seedRatioGoal: 3,
      seedTimeMinutes: null,
    });
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexers: { resolveSeedPolicy },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });
    adapter.add.mockRejectedValueOnce(new ServiceUnavailableException('restarting')).mockResolvedValueOnce({ clientKey: INFO_HASH });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, null);

    expect(resolveSeedPolicy).toHaveBeenCalledTimes(1);
    expect(adapter.add).toHaveBeenCalledTimes(2);
    expect(adapter.add.mock.calls[0]?.[0]).toHaveProperty('seedRatioGoal', 3);
    expect(adapter.add.mock.calls[1]?.[0]).toHaveProperty('seedRatioGoal', 3);
  });

  it('uses manual time for a configured-indexer magnet', async () => {
    const { service, adapter } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, magnet: MAGNET }) },
      indexers: {
        resolveSeedPolicy: vi.fn().mockResolvedValue({
          id: 9,
          adapterType: 'torznab',
          seedsBack: true,
          applyTrackerSeedGoals: false,
          seedRatioGoal: null,
          seedTimeMinutes: 30,
        }),
      },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(adapter.add).toHaveBeenCalledWith(expect.objectContaining({ seedTimeMinutes: 30 }), expect.anything());
  });

  /** Torznab states no format, so what the approver saw came off the release name. Record that. */
  it('snapshots the format the picker showed rather than the empty field the indexer sent', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, format: undefined }) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockResolvedValue(torrentBytes()) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ releaseFormat: 'epub' }));
  });

  it('uses the magnet directly when the indexer published only that', async () => {
    const { service, downloads, indexerAdapter } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, downloadUrl: undefined, magnet: MAGNET }) },
    });

    await service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user());

    expect(indexerAdapter.fetchTorrentFile).not.toHaveBeenCalled();
    expect(downloads.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'magnet', clientKey: INFO_HASH }));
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

  /**
   * The tracker refuses individual releases for reasons only it knows ("VIP torrent and you are
   * not VIP or higher"). Rethrown as-is that reaches the approver as a 500 with no reason at all,
   * when the reason is the one thing that tells them to pick a different release.
   */
  it('reports a tracker refusing the release as a bad request carrying the reason the tracker gave', async () => {
    const { service, adapter, direct } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: {
        fetchTorrentFile: vi.fn().mockRejectedValue(new IndexerSearchException('error', 'tracker answered 406: Download blocked: VIP torrent')),
      },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({
      status: 400,
      message: 'tracker answered 406: Download blocked: VIP torrent',
      response: { errorCode: 'GRAB_SOURCE_REFUSED' },
    });
    // Nothing was handed anywhere; the row that is written is the record of having asked.
    expect(adapter.add).not.toHaveBeenCalled();
    expect(direct.add).not.toHaveBeenCalled();
  });

  /**
   * A request that ends up downloading from its second source looks unremarkable on its own row.
   * The first source having been asked and having refused is only visible if it was recorded.
   */
  it('keeps a refused release as an attempt of its own, with the reason on it', async () => {
    const { service, downloads } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: {
        fetchTorrentFile: vi.fn().mockRejectedValue(new IndexerSearchException('error', 'tracker answered 406: Download blocked: VIP torrent')),
      },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({ status: 400 });

    expect(downloads.create).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 7,
        indexerId: 9,
        status: 'failed',
        // No client took it and no hash exists, which is what tells a refusal from a failed download.
        downloadClientId: null,
        clientKey: null,
        releaseGuid: 'r-1',
        errorMessage: 'tracker answered 406: Download blocked: VIP torrent',
      }),
    );
  });

  /** A hand-pasted magnet came from no source, so there is nothing to attribute a refusal to. */
  it('records nothing for a refusal that was not about a release in the list', async () => {
    const { service, downloads } = makeService({ releases: { find: vi.fn().mockReturnValue(undefined) } });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'gone' }, user())).rejects.toThrow(BadRequestException);

    expect(downloads.create).not.toHaveBeenCalled();
  });

  /**
   * The same refusal on a release the tracker itself flagged as VIP-only is about the VIP
   * releases, not about the tracker: an automatic fallback that skipped the whole source over it
   * would throw away every ordinary release the tracker holds.
   */
  it('marks a refused VIP-only release as a VIP restriction rather than a refused source', async () => {
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue({ ...RELEASE, vipOnly: true }) },
      indexerAdapter: {
        fetchTorrentFile: vi.fn().mockRejectedValue(new IndexerSearchException('error', 'tracker answered 406: VIP torrent')),
      },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({
      status: 400,
      response: { errorCode: 'GRAB_VIP_REQUIRED' },
    });
  });

  /** A tracker that was merely slow says nothing about the release, so it is worth another go. */
  it('reports an unreachable tracker as unavailable rather than as a refused release', async () => {
    const { service } = makeService({
      releases: { find: vi.fn().mockReturnValue(RELEASE) },
      indexerAdapter: { fetchTorrentFile: vi.fn().mockRejectedValue(new IndexerSearchException('timeout', 'tracker did not answer in time')) },
    });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, user())).rejects.toMatchObject({
      status: 503,
      response: { errorCode: 'GRAB_SOURCE_UNAVAILABLE' },
    });
  });

  it('retries one unavailable source resolution for automation before spending another attempt', async () => {
    vi.useFakeTimers();
    try {
      const fetchTorrentFile = vi
        .fn()
        .mockRejectedValueOnce(new IndexerSearchException('timeout', 'tracker did not answer in time'))
        .mockResolvedValueOnce(torrentBytes());
      const { service, downloads } = makeService({
        releases: { find: vi.fn().mockReturnValue(RELEASE) },
        indexerAdapter: { fetchTorrentFile },
      });

      const grabbed = service.grab(7, { indexerId: 9, releaseGuid: 'r-1' }, null);
      await vi.advanceTimersByTimeAsync(500);
      await grabbed;

      expect(fetchTorrentFile).toHaveBeenCalledTimes(2);
      expect(downloads.create).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the release list has expired rather than grabbing something else', async () => {
    const { service, downloads } = makeService({ releases: { find: vi.fn().mockReturnValue(undefined) } });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'gone' }, user())).rejects.toThrow(BadRequestException);
    expect(downloads.create).not.toHaveBeenCalled();
  });

  it('refuses a picked release alongside a hand-pasted magnet', async () => {
    const { service } = makeService({ releases: { find: vi.fn().mockReturnValue(RELEASE) } });

    await expect(service.grab(7, { indexerId: 9, releaseGuid: 'r-1', magnet: MAGNET }, user())).rejects.toThrow(BadRequestException);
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

  it('does not spend a tracker hit on a request that was refused', async () => {
    const { service, releases } = makeService({ requests: { findById: vi.fn().mockResolvedValue(joined({ status: 'rejected' })) } });

    await expect(service.listReleases(7)).rejects.toThrow(BadRequestException);
    expect(releases.search).not.toHaveBeenCalled();
  });

  it('404s an unknown request', async () => {
    const { service } = makeService({ requests: { findById: vi.fn().mockResolvedValue(undefined) } });

    await expect(service.listReleases(7)).rejects.toThrow(NotFoundException);
  });

  it('does not apply an automatic source limit to the manual release picker', async () => {
    const { service, releases } = makeService({
      requests: { findById: vi.fn().mockResolvedValue(joined({ sourceIds: [4] } as never)) },
    });

    await service.listReleases(7);

    const options = releases.search.mock.calls[0]![1] as Record<string, unknown>;
    expect(options).not.toHaveProperty('sourceIds');
  });

  it('normalizes manual search fields and canonicalizes the selected ISBNs', async () => {
    const { service, releases } = makeService();

    await service.listReleases(7, {
      refresh: true,
      overrides: {
        title: '  Dune Messiah  ',
        authors: [' Frank Herbert ', 'Frank Herbert', ''],
        isbn: '0593098234',
        language: 'English',
        preferredFormats: [' EPUB ', 'epub', 'AZW3'],
      },
    });

    expect(releases.search).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        refresh: true,
        overrides: {
          title: 'Dune Messiah',
          authors: ['Frank Herbert'],
          isbn: '9780593098233',
          language: 'en',
          preferredFormats: ['epub', 'azw3'],
        },
      }),
    );
  });

  it('rejects an invalid manual ISBN instead of silently dropping it', async () => {
    const { service, releases } = makeService();

    await expect(service.listReleases(7, { overrides: { isbn: 'not-an-isbn' } })).rejects.toThrow(BadRequestException);
    expect(releases.search).not.toHaveBeenCalled();
  });
});

describe('RequestFulfillmentService.failDownload', () => {
  it('fails the attempt, the request and tells the approvers, all in one place', async () => {
    const { service, downloads, requests, notifier } = makeService();

    await service.failDownload({ id: 11, requestId: 7 } as BookRequestDownloadRow, 'The download client no longer has this torrent');

    expect(downloads.updateIf).toHaveBeenCalledWith(11, UNSETTLED_BOOK_REQUEST_DOWNLOAD_STATUSES, {
      status: 'failed',
      errorMessage: 'The download client no longer has this torrent',
    });
    expect(requests.updateIf).toHaveBeenCalledWith(7, WORKER_WRITABLE_BOOK_REQUEST_STATUSES, {
      status: 'failed',
      statusReason: 'The download client no longer has this torrent',
    });
    expect(notifier.notifyResponsible).toHaveBeenCalledWith(
      { id: 7, selfServe: false },
      NotificationType.BookRequestFailed,
      expect.objectContaining({ meta: { requestId: 7, downloadId: 11 } }),
    );
  });

  /** The prose is still written, so a client that does not know the code keeps showing it. */
  it('records a classified failure with its code and parameters beside the reason', async () => {
    const { service, requests } = makeService();

    await service.failDownload({ id: 11, requestId: 7 } as BookRequestDownloadRow, 'The downloaded content is not readable at /data/torrents/Dune', {
      code: 'DOWNLOAD_UNREADABLE',
      meta: { path: '/data/torrents/Dune' },
    });

    expect(requests.updateIf).toHaveBeenCalledWith(7, WORKER_WRITABLE_BOOK_REQUEST_STATUSES, {
      status: 'failed',
      statusReason: 'The downloaded content is not readable at /data/torrents/Dune',
      failureCode: 'DOWNLOAD_UNREADABLE',
      failureMeta: { path: '/data/torrents/Dune' },
    });
  });

  it('drops a direct source URL when its attempt fails', async () => {
    const { service, downloads } = makeService();

    await service.failDownload({ id: 11, requestId: 7, source: 'direct_url' } as BookRequestDownloadRow, 'stalled');

    expect(downloads.updateIf).toHaveBeenCalledWith(
      11,
      UNSETTLED_BOOK_REQUEST_DOWNLOAD_STATUSES,
      expect.objectContaining({ directUrl: null, directEtag: null, directLastModified: null }),
    );
  });

  it('announces the failure only once the request is marked and the approvers are told', async () => {
    const { service, requests, notifier, events } = makeService();

    events.emit.mockImplementation(() => {
      // Whatever listens here must see a settled failure, not a request still reading as active.
      expect(requests.updateIf).toHaveBeenCalledWith(7, expect.anything(), expect.objectContaining({ status: 'failed' }));
      expect(notifier.notifyResponsible).toHaveBeenCalled();
      return true;
    });

    await service.failDownload({ id: 11, requestId: 7 } as BookRequestDownloadRow, 'stalled');

    expect(events.emit).toHaveBeenCalledWith('book-request.download.failed', 11);
  });

  /**
   * Both callers are sweeps over rows read some time ago: the poll loop and the watchdog. A
   * request somebody cancelled or filed in the meantime must not be reopened as a failure, and
   * nobody should be told about a failure they are no longer waiting on.
   */
  it('leaves a request somebody already settled alone, and tells nobody', async () => {
    const { service, requests, notifier, events } = makeService();
    requests.updateIf.mockResolvedValue(undefined);

    await service.failDownload({ id: 11, requestId: 7 } as BookRequestDownloadRow, 'stalled');

    expect(notifier.notifyResponsible).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  /** An attempt that already settled keeps the reason it settled for, which is the useful one. */
  it('does not rewrite an attempt that settled between the read and the write', async () => {
    const { service, downloads, requests } = makeService();
    downloads.updateIf.mockResolvedValue(undefined);

    await service.failDownload({ id: 11, requestId: 7 } as BookRequestDownloadRow, 'stalled');

    expect(requests.updateIf).not.toHaveBeenCalled();
  });
});
