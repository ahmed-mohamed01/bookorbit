import { describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { ReaderReview } from '../feel/reader-reviews';
import { DiscoverOpinionsService } from './discover-opinions.service';
import type { OpinionBook } from './opinion-sources';

const book: OpinionBook = { title: 'The Glass Orchard', author: 'Ira Vell' };
const long: ReaderReview = {
  id: '1',
  text: 'A long and thoughtful opinion about the people, the place and the long slow middle of this book.',
  rating: 4,
  likes: 3,
};
const short: ReaderReview = { id: '2', text: 'Loved it.', rating: 5, likes: 1 };
const nothing = { hardcover: [], goodreads: [], siteRatings: [], comments: [], alsoLiked: [] };
const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

function harness(
  hardcover: ReaderReview[],
  openResult: () => Promise<'queued' | undefined>,
  enabled: { audible?: boolean; guardian?: boolean } = {},
) {
  const cache = new MemoryDiscoverCache();
  const audible = { get: vi.fn(() => Promise.resolve(null)) };
  const guardian = { enabled: !!enabled.guardian, reviews: vi.fn(() => Promise.resolve([])) };
  const providers = {
    getConfig: vi.fn(() => Promise.resolve({ audible: { enabled: !!enabled.audible, domain: 'com' }, hardcover: { enabled: false } })),
  };
  const summary = {
    configuration: vi.fn(() => Promise.resolve({} as never)),
    choice: vi.fn(() => Promise.resolve({ prices: null } as never)),
    serverChoice: vi.fn(() => Promise.resolve({ prices: null } as never)),
    summarize: vi.fn(() => Promise.resolve({ points: ['One point.'], audibleReviews: 0, criticReviews: 0 } as never)),
  };
  const npr = { forBook: vi.fn(() => Promise.resolve([])) };
  const savedReviews = { forBook: vi.fn(() => Promise.resolve({ ...nothing, hardcover })) };
  const open = { open: vi.fn(openResult) };
  const service = new DiscoverOpinionsService(
    audible as never,
    guardian as never,
    providers as never,
    cache as never,
    summary as never,
    npr as never,
    undefined,
    savedReviews as never,
    undefined,
    undefined,
    open as never,
  );
  return { service, cache, audible, guardian, summary, npr, savedReviews, open };
}

describe('DiscoverOpinionsService Hardcover open', () => {
  it('starts a lookup when a reader asks, and never for the background warm-up', async () => {
    const queued = harness([], () => Promise.resolve(undefined));
    await queued.service.warm(book, false);
    expect(queued.open.open).not.toHaveBeenCalled();

    const asked = harness([], () => Promise.resolve(undefined));
    await asked.service.get(book, 1, true);
    expect(asked.open.open).toHaveBeenCalledTimes(1);
    expect(asked.open.open).toHaveBeenCalledWith(book);
  });

  it('asks Audible and the critics while the Hardcover lookup is still pending', async () => {
    let finish!: (value: 'queued' | undefined) => void;
    const { service, audible, guardian, open } = harness([], () => new Promise((resolve) => (finish = resolve)), {
      audible: true,
      guardian: true,
    });
    const asked = service.get(book, 1, true);
    await flush();
    expect(open.open).toHaveBeenCalledTimes(1);
    expect(audible.get).toHaveBeenCalledTimes(1);
    expect(guardian.reviews).toHaveBeenCalledTimes(1);
    finish(undefined);
    await asked;
  });

  it('reads saved reviews after the lookup has answered, so a first open shows them', async () => {
    let answered = false;
    const { service, savedReviews } = harness([long], () =>
      Promise.resolve().then(() => {
        answered = true;
        return undefined;
      }),
    );
    let readAfter: boolean | undefined;
    savedReviews.forBook.mockImplementation(() => {
      readAfter = answered;
      return Promise.resolve({ ...nothing, hardcover: [long] });
    });
    const response = await service.get(book, 1, true);
    expect(readAfter).toBe(true);
    expect(response.siteReviews).toEqual([{ source: 'hardcover', id: '1', body: long.text, rating: 4, likes: 3 }]);
    expect(response).not.toHaveProperty('hardcover');
  });

  it('says queued only while the lookup runs and no Hardcover review is in the answer', async () => {
    const empty = harness([], () => Promise.resolve('queued'));
    expect(await empty.service.get(book, 1, true)).toHaveProperty('hardcover', 'queued');

    const shown = harness([long], () => Promise.resolve('queued'));
    const response = await shown.service.get(book, 1, true);
    expect(response).not.toHaveProperty('hardcover');
    expect(response.siteReviews).toHaveLength(1);

    const quiet = harness([], () => Promise.resolve(undefined));
    expect(await quiet.service.get(book, 1, true)).not.toHaveProperty('hardcover');
  });

  it('gives the AI the same material with and without short Hardcover reviews', async () => {
    const longOnly = harness([long], () => Promise.resolve(undefined));
    const withShort = harness([long, short], () => Promise.resolve(undefined));
    const one = await longOnly.service.get(book, 1, false);
    const two = await withShort.service.get(book, 1, false);

    expect(longOnly.summary.summarize).toHaveBeenCalledTimes(1);
    expect(withShort.summary.summarize).toHaveBeenCalledTimes(1);
    const material = (call: unknown[]) => {
      const sources = call[1] as { savedAt?: number };
      return [call[0], { ...sources, savedAt: 0 }, call[2], call[3], call[4]];
    };
    expect(material(withShort.summary.summarize.mock.calls[0])).toEqual(material(longOnly.summary.summarize.mock.calls[0]));
    expect((withShort.summary.summarize.mock.calls[0][4] as { hardcover: ReaderReview[] }).hardcover).toEqual([long]);
    expect(one.summary).toEqual(two.summary);
    expect(two.siteReviews).toHaveLength(2);
    expect(two.siteReviews[1]).toMatchObject({ id: '2', body: 'Loved it.' });
  });

  it('does not change what the AI reads when the only Hardcover reviews are short', async () => {
    const shortOnly = harness([short], () => Promise.resolve(undefined));
    const none = harness([], () => Promise.resolve(undefined));
    const withShort = await shortOnly.service.get(book, 1, true);
    const without = await none.service.get(book, 1, true);
    expect(shortOnly.summary.summarize).not.toHaveBeenCalled();
    expect(withShort.summaryState).toBe(without.summaryState);
    expect(withShort).toMatchObject({ summary: without.summary, summaryState: without.summaryState });
  });
});
