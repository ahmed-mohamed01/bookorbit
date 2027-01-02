import { stat } from 'node:fs/promises';

import { buildEpubMediaOverlayPlaylistFromFile } from '../reader/epub/epub-media-overlay';
import { AudiobookEbookProgressSyncService } from './audiobook-ebook-progress-sync.service';

vi.mock('node:fs/promises', () => ({ stat: vi.fn() }));
vi.mock('../reader/epub/epub-media-overlay', () => ({ buildEpubMediaOverlayPlaylistFromFile: vi.fn() }));

const mockStat = vi.mocked(stat);
const mockBuildPlaylist = vi.mocked(buildEpubMediaOverlayPlaylistFromFile);

const SOURCE_TIME = new Date('2026-09-19T12:00:00.000Z');

function makeFiles(audioDuration: number | null = 100) {
  return {
    primaryFileId: 20,
    files: [
      {
        id: 10,
        absolutePath: '/library/audio.mp3',
        format: 'mp3',
        role: 'content',
        fileHash: 'audio-hash',
        sortOrder: 0,
        durationSeconds: audioDuration,
        mediaOverlayAvailable: false,
        mediaOverlayDurationSeconds: null,
      },
      {
        id: 20,
        absolutePath: '/library/standard.epub',
        format: 'epub',
        role: 'content',
        fileHash: 'original-epub-hash',
        sortOrder: 1,
        durationSeconds: null,
        mediaOverlayAvailable: false,
        mediaOverlayDurationSeconds: null,
      },
      {
        id: 30,
        absolutePath: '/library/read-along.epub',
        format: 'epub',
        role: 'content',
        fileHash: 'read-aloud-epub-hash',
        sortOrder: 2,
        durationSeconds: null,
        mediaOverlayAvailable: true,
        mediaOverlayDurationSeconds: 100,
      },
    ],
  };
}

function makePlaylist() {
  return {
    bookId: 5,
    fileId: 30,
    durationSeconds: 100,
    sections: [],
    resources: [{ href: 'OPS/audio.mp3', mediaType: 'audio/mpeg', size: 200 }],
    items: [
      {
        index: 0,
        sectionIndex: 0,
        smilHref: 'OPS/chapter.smil',
        textHref: 'OPS/chapter.xhtml',
        textFragment: 'first',
        audioHref: 'OPS/audio.mp3',
        audioMimeType: 'audio/mpeg',
        clipBeginSeconds: 0,
        clipEndSeconds: 50,
        durationSeconds: 50,
        label: null,
      },
      {
        index: 1,
        sectionIndex: 0,
        smilHref: 'OPS/chapter.smil',
        textHref: 'OPS/chapter.xhtml',
        textFragment: 'second',
        audioHref: 'OPS/audio.mp3',
        audioMimeType: 'audio/mpeg',
        clipBeginSeconds: 50,
        clipEndSeconds: 100,
        durationSeconds: 50,
        label: null,
      },
    ],
  };
}

/**
 * A Storyteller track-boundary clip closes chapter one: it starts at the end of the first track and
 * carries on into the second, so it ends before it begins and its length is unknown. The audiobook
 * timeline runs 0-40 on the first track and 40-100 on the second, the same clock the sections declare.
 */
function makePlaylistWithTrackBoundaryClip() {
  const playlist = makePlaylist();
  return {
    ...playlist,
    sections: [
      { index: 0, href: 'OPS/chapter.xhtml', label: null, smilHref: 'OPS/chapter.smil', startSeconds: 0, durationSeconds: 45 },
      { index: 1, href: 'OPS/chapter-2.xhtml', label: null, smilHref: 'OPS/chapter-2.smil', startSeconds: 45, durationSeconds: 55 },
    ],
    items: [
      { ...playlist.items[0]!, textFragment: 'before', audioHref: 'OPS/a.mp3', clipBeginSeconds: 0, clipEndSeconds: 40, durationSeconds: 40 },
      { ...playlist.items[1]!, textFragment: 'boundary', audioHref: 'OPS/a.mp3', clipBeginSeconds: 40, clipEndSeconds: 0.5, durationSeconds: null },
      {
        ...playlist.items[1]!,
        index: 2,
        sectionIndex: 1,
        smilHref: 'OPS/chapter-2.smil',
        textHref: 'OPS/chapter-2.xhtml',
        textFragment: 'next',
        audioHref: 'OPS/b.mp3',
        clipBeginSeconds: 5,
        clipEndSeconds: 60,
        durationSeconds: 55,
      },
    ],
  };
}

/** The same, with the boundary clip in the middle of its section: sentences follow it before the section ends. */
function makePlaylistWithMidSectionBoundaryClip() {
  const playlist = makePlaylistWithTrackBoundaryClip();
  const [before, boundary, next] = playlist.items;
  return {
    ...playlist,
    sections: [
      { ...playlist.sections[0]!, durationSeconds: 50 },
      { ...playlist.sections[1]!, startSeconds: 50, durationSeconds: 50 },
    ],
    items: [
      before!,
      boundary!,
      { ...before!, index: 2, textFragment: 'after', audioHref: 'OPS/b.mp3', clipBeginSeconds: 5, clipEndSeconds: 10, durationSeconds: 5 },
      { ...next!, index: 3, clipBeginSeconds: 10, clipEndSeconds: 60, durationSeconds: 50 },
    ],
  };
}

function makeFixture(audioDuration = 100, syncFiles: ReturnType<typeof makeFiles> = makeFiles(audioDuration)) {
  const bookRepo = {
    findReadAloudAudioSource: vi.fn().mockResolvedValue(null),
    findRewrittenHashes: vi.fn().mockResolvedValue(new Map()),
    findReadAloudSyncMode: vi.fn().mockResolvedValue('auto'),
    findAudioEbookProgressSyncFiles: vi.fn().mockResolvedValue(syncFiles),
    upsertSyncedEpubProgressIfNewer: vi.fn().mockResolvedValue(true),
    syncKoboReadingStateFromProgress: vi.fn().mockResolvedValue(undefined),
    upsertAudioProgress: vi.fn().mockResolvedValue({ revision: 2 }),
  };
  const positionConverter = {
    fragmentToPositions: vi.fn(({ bookFileId, fragment }: { bookFileId: number; fragment: string }) =>
      Promise.resolve({ status: 'exact', cfi: `epubcfi(${bookFileId}-${fragment})`, koreaderProgress: `/body/${bookFileId}/${fragment}` }),
    ),
    nearestFragmentForPosition: vi.fn().mockResolvedValue({ status: 'exact', fragment: 'second', chapterIndex: 0 }),
  };
  const alignments = {
    findForBook: vi.fn().mockResolvedValue([]),
    timelineOf: vi.fn().mockResolvedValue(null),
    audioAt: vi.fn().mockResolvedValue(null),
  };
  return {
    bookRepo,
    positionConverter,
    alignments,
    service: new AudiobookEbookProgressSyncService(bookRepo as never, positionConverter as never, alignments as never),
  };
}

describe('AudiobookEbookProgressSyncService track-boundary clips (fork)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ mtimeMs: 1234 } as never);
    mockBuildPlaylist.mockResolvedValue(makePlaylist());
  });

  it.each([
    [39, 'before'],
    [45, 'next'],
    [75, 'next'],
    [100, 'next'],
  ])('gives a track-boundary clip the rest of its section when mapping %s seconds', async (positionSeconds, fragment) => {
    const { service, positionConverter } = makeFixture();
    mockBuildPlaylist.mockResolvedValueOnce(makePlaylistWithTrackBoundaryClip());

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds,
        percentage: positionSeconds,
        syncKobo: false,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(positionConverter.fragmentToPositions).toHaveBeenNthCalledWith(1, expect.objectContaining({ fragment }));
  });

  it.each([
    [39, 'before'],
    [46, 'after'],
    [50, 'next'],
    [90, 'next'],
  ])('ends a mid-section track-boundary clip where the section clock says when mapping %s seconds', async (positionSeconds, fragment) => {
    const { service, positionConverter } = makeFixture();
    mockBuildPlaylist.mockResolvedValueOnce(makePlaylistWithMidSectionBoundaryClip());

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds,
        percentage: positionSeconds,
        syncKobo: false,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(positionConverter.fragmentToPositions).toHaveBeenNthCalledWith(1, expect.objectContaining({ fragment }));
  });

  it('starts the section after a track-boundary clip on the same clock in the EPUB-to-audio direction', async () => {
    const { service, bookRepo, positionConverter } = makeFixture();
    mockBuildPlaylist.mockResolvedValueOnce(makePlaylistWithMidSectionBoundaryClip());
    positionConverter.nearestFragmentForPosition.mockResolvedValueOnce({ status: 'exact', fragment: 'next', chapterIndex: 1 });

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 20, percentage: 60, cfi: 'epubcfi(/6/6)', sourceUpdatedAt: SOURCE_TIME }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 50, 50, SOURCE_TIME);
  });

  it.each([
    [40, 40],
    [43, 43],
    [45, 45],
  ])('carries narration at %s seconds through a track-boundary clip into the next track', async (positionSeconds, audioSeconds) => {
    const { service, bookRepo } = makeFixture();
    mockBuildPlaylist.mockResolvedValueOnce(makePlaylistWithTrackBoundaryClip());
    const boundary = positionSeconds < 45;

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 30,
        percentage: positionSeconds,
        positionSeconds,
        mediaOverlayFragment: boundary ? 'OPS/chapter.xhtml#boundary' : 'OPS/chapter-2.xhtml#next',
        mediaOverlaySectionIndex: boundary ? 0 : 1,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, audioSeconds, audioSeconds, SOURCE_TIME);
  });
});
