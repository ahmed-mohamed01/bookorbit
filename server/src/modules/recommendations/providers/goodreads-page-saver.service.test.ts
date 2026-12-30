import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';

import { GoodreadsProvider } from '../../metadata-fetch/providers/goodreads/goodreads.provider';
import { MemoryDiscoverCache } from '../discover-cache';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { ReviewWantedRepository } from '../reviews/review-wanted.repository';
import * as bookPage from './goodreads-book-page';
import { GoodreadsPageSaverService } from './goodreads-page-saver.service';

const REVIEW = 'I enjoyed the quiet detail of the station and the way its people slowly began to trust each other.';

function html(bookId: number): string {
  const apolloState = {
    ROOT_QUERY: { getBookByLegacyId: { __ref: 'Book:main' } },
    'Book:main': { __typename: 'Book', legacyId: bookId, bookGenres: [{ genre: { name: 'Fantasy' } }] },
    'Work:main': { __typename: 'Work', id: 'work', legacyId: 42 },
    'Review:1': { __typename: 'Review', id: 'review', text: REVIEW, rating: 4, likeCount: 2 },
  };
  return `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { apolloState } } })}</script>`;
}

describe('GoodreadsPageSaverService', () => {
  let module: TestingModule;
  let provider: Pick<GoodreadsProvider, 'onBookPage'>;
  let cache: MemoryDiscoverCache;
  const recordMetadataPage = vi.fn<(at: number) => Promise<void>>().mockResolvedValue(undefined);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setImmediate', 'clearImmediate', 'Date'] });
    recordMetadataPage.mockClear();
    provider = {};
    cache = new MemoryDiscoverCache();
    module = await Test.createTestingModule({
      providers: [
        GoodreadsPageSaverService,
        { provide: GoodreadsProvider, useValue: provider },
        { provide: DiscoverStoreRepository, useValue: cache },
        { provide: ReviewWantedRepository, useValue: { recordMetadataPage } },
      ],
    }).compile();
    await module.init();
  });

  afterEach(async () => {
    await module.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function receive(id: number): void {
    provider.onBookPage!(String(id), html(id));
  }

  it('defers parsing and saves the reviews, genres and work ID', async () => {
    const parse = vi.spyOn(bookPage, 'parseGoodreadsBookPage');
    const write = vi.spyOn(cache, 'set');
    expect(receive(7)).toBeUndefined();
    expect(parse).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();
    expect(await bookPage.savedBookPage(cache, '7')).toEqual({
      savedAt: Date.now(),
      genres: ['Fantasy'],
      reviews: [{ id: 'review', text: REVIEW, rating: 4, likes: 2 }],
    });
    expect(await cache.get('goodreads-work', bookPage.GOODREADS_HOST, bookPage.goodreadsWorkKey('7'))).toBe('42');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('reports the external page time before parsing or dropping the page', () => {
    const parse = vi.spyOn(bookPage, 'parseGoodreadsBookPage');
    receive(7);
    expect(recordMetadataPage).toHaveBeenCalledExactlyOnceWith(Date.now());
    expect(parse).not.toHaveBeenCalled();
  });

  it('lets saveBookPage keep only the work ID when the page has a problem', async () => {
    provider.onBookPage!('8', html(7));
    await vi.runAllTimersAsync();

    expect(await bookPage.savedBookPage(cache, '8')).toBeUndefined();
    expect(await cache.get('goodreads-work', bookPage.GOODREADS_HOST, bookPage.goodreadsWorkKey('8'))).toBe('42');
  });

  it('logs each parse or store failure once, omits error text and still saves the next page', async () => {
    vi.spyOn(bookPage, 'parseGoodreadsBookPage').mockImplementationOnce(() => {
      throw new SyntaxError(`Invalid data: ${REVIEW}`);
    });
    vi.spyOn(cache, 'set').mockRejectedValueOnce(new Error(REVIEW));
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(() => [7, 8, 9].forEach(receive)).not.toThrow();
    await vi.runAllTimersAsync();

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(1, expect.stringContaining('[fail] bookId=7'));
    expect(warn).toHaveBeenNthCalledWith(2, expect.stringContaining('[fail] bookId=8'));
    expect(warn.mock.calls.flat().join(' ')).not.toContain(REVIEW);
    expect(await bookPage.savedBookPage(cache, '9')).toMatchObject({ genres: ['Fantasy'] });
  });

  it('holds at most five waiting pages while one save is in progress', async () => {
    let finishFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      finishFirstWrite = resolve;
    });
    const write = vi.spyOn(cache, 'set').mockReturnValueOnce(firstWrite);
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    receive(1);
    await vi.runOnlyPendingTimersAsync();
    [2, 3, 4, 5, 6, 7, 8].forEach(receive);
    await vi.runOnlyPendingTimersAsync();
    expect(write).toHaveBeenCalledTimes(1);

    finishFirstWrite();
    await vi.runAllTimersAsync();

    const saved = await bookPage.savedBookPages(cache, ['1', '2', '3', '4', '5', '6', '7', '8']);
    expect([...saved.keys()]).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('dropped=2'));
  });

  it('skips recent pages and refreshes after exactly 24 hours', async () => {
    const write = vi.spyOn(cache, 'set');
    receive(7);
    await vi.runAllTimersAsync();

    const savedAt = Date.now();
    vi.setSystemTime(savedAt + DAY_MS - 1);
    write.mockClear();
    receive(7);
    await vi.runAllTimersAsync();
    expect(write).not.toHaveBeenCalled();

    vi.setSystemTime(savedAt + DAY_MS);
    receive(7);
    await vi.runAllTimersAsync();
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('records a slug page before deciding whether to save it', () => {
    const parse = vi.spyOn(bookPage, 'parseGoodreadsBookPage');
    provider.onBookPage!('7-the-lantern', html(7));
    expect(recordMetadataPage).toHaveBeenCalledExactlyOnceWith(Date.now());
    expect(parse).not.toHaveBeenCalled();
  });

  it('ignores IDs outside one to twelve digits', async () => {
    const parse = vi.spyOn(bookPage, 'parseGoodreadsBookPage');
    for (const id of ['', 'one', '7.2', '7\n', ' 7', '1234567890123']) provider.onBookPage!(id, html(7));
    await vi.runAllTimersAsync();
    expect(parse).not.toHaveBeenCalled();
  });

  it('clears the listener and discards waiting pages on destroy', async () => {
    const write = vi.spyOn(cache, 'set');
    receive(7);
    module.get(GoodreadsPageSaverService).onModuleDestroy();
    expect(provider.onBookPage).toBeUndefined();
    await vi.runAllTimersAsync();
    expect(write).not.toHaveBeenCalled();
  });
});
