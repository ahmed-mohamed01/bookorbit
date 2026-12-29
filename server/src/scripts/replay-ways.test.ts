import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { indexAwardMentions } from '../modules/recommendations/awards/award-mentions.service';
import type { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { FEEL_VERSION } from '../modules/recommendations/pipeline/feel';
import { workKey } from '../modules/recommendations/pipeline/work-identity';
import { BookVectorsService } from '../modules/recommendations/tastes/book-vectors.service';
import { readingRow, record, TEST_MODEL, tasteSettings, textVector } from '../modules/recommendations/tastes/testing';
import { SavedAnswers, type SavedData } from './replay-saved';
import { ReplayWays } from './replay-ways';

const NOW = new Date('2026-06-01T00:00:00Z');

async function savedData(titles: string[]): Promise<SavedData> {
  const answers = new SavedAnswers();
  const put = (kind: 'feel', domain: string, key: string, value: unknown) => {
    answers.add(kind, domain, key, JSON.stringify(value));
    return Promise.resolve();
  };
  await put('feel', 'settings', 'taste-ranking', { enabled: true, connectionId: 1, model: TEST_MODEL });
  const rows = titles.map((title, index) => readingRow(title, { bookId: index + 1, rating: 5, finishedAt: NOW, ratedAt: NOW }));
  const books = rows.map((work, index) => ({
    work,
    record: record([`theme ${index % 3}`, `mood ${index % 5}`, `detail ${index}`, `moment ${index}`, `voice ${index}`]),
    seriesName: null,
  }));
  for (const { work, record: saved } of books)
    await put('feel', 'v1', workKey(work), {
      profile: { version: FEEL_VERSION, axes: { tone: { value: 0.8, confidence: 1 } }, themes: [] },
      savedAt: NOW.getTime(),
      hardcoverAsked: true,
      record: saved,
    });
  const cache = {
    getManyEmptied: answers.getManyEmptied.bind(answers),
    setMany: async (kind: 'feel', domain: string, values: Map<string, unknown>) => {
      for (const [key, value] of values) await put(kind, domain, key, value);
    },
  } as unknown as DiscoverStoreRepository;
  const client = { embed: (texts: string[]) => Promise.resolve(texts.map((text) => textVector(text))) };
  await new BookVectorsService(cache, client as never, tasteSettings(answers as unknown as DiscoverStoreRepository)).fill(books);
  return {
    reader: { rows, liked: [], dismissed: [], requests: [] },
    config: { audible: { enabled: true, domain: 'com' }, goodreads: { enabled: false } },
    answers,
    tastes: null,
    lists: { current: [], browse: [], community: [], web: [], clubs: [] },
    awards: { latest: [], identified: [], mentions: indexAwardMentions([]) },
    tiers: null,
    library: [],
  } as unknown as SavedData;
}

afterEach(() => vi.restoreAllMocks());

describe('ReplayWays', () => {
  it('builds a page by taste with no step failing', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    // Enough books for a commonness sample, so the tastes can be measured against.
    const saved = await savedData(Array.from({ length: 60 }, (_, index) => `Harbour ${index}`));
    await new ReplayWays(7, saved).build('tastes carried forward', saved.reader, NOW, null);
    expect(warn.mock.calls.flat().filter((line) => String(line).includes('[discover.taste_picks]'))).toEqual([]);
    // Both gathering and placing ran to their end: nothing here is left to suggest, so no rows come of it.
    expect(log.mock.calls.flat()).toContainEqual(expect.stringContaining('[discover.taste_picks] [end]'));
  });
});
