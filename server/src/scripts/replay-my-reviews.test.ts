import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import type { MyReviewEvidence } from '../modules/recommendations/my-reviews/my-reviews.service';
import { workKey } from '../modules/recommendations/pipeline/work-identity';
import { readingRow, record } from '../modules/recommendations/tastes/testing';
import { readReviewFile, replayReviews } from './replay-my-reviews';

it('uses an invented review and its saved answer in memory, skipping entries without an answer by number', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'replay-reviews-'));
  try {
    const path = join(folder, '[TEST] pipework reviews.json');
    const row = readingRow('Pipework Parade', { bookId: 81, authors: ['[TEST] Zetta Cogs'] });
    const other = { title: 'Bells and Bends', author: '[TEST] Rin Buttons', text: 'Several bells make a peculiar noise.' };
    const good = {
      title: row.title,
      author: row.authors[0],
      text: 'The lead actually planned ahead this time.',
      extraction: {
        confirmed: [{ index: 0, quote: 'actually planned ahead' }],
        contradicted: [],
        named: [],
        moods: {},
        characters: { clever: { value: 0.9, confidence: 0.8 } },
        moodQuotes: [],
        characterQuotes: ['The lead actually planned'],
      },
    };
    const bad = { ...good, extraction: { confirmed: 'private detail' } };
    writeFileSync(path, JSON.stringify([good, other, bad]));
    const records = vi.fn(() => Promise.resolve(new Map([[workKey(row), record(['clever plans'])]])));
    const message = vi.fn();
    const reader = await replayReviews(readReviewFile(path), [row], { records }, 7, message);
    const evidence = async (id: number) => {
      const read: MyReviewEvidence[] = [];
      for await (const item of reader.readForUser(id)) read.push(item);
      return read;
    };
    expect(await evidence(7)).toMatchObject([{ confirmed: ['clever plans'], characters: good.extraction.characters }]);
    expect(await evidence(9)).toEqual([]);
    expect(records).toHaveBeenCalledExactlyOnceWith([row]);
    expect(message.mock.calls).toEqual([['Review entry 2 skipped: no saved extraction.'], ['Review entry 3 skipped: invalid saved extraction.']]);
    writeFileSync(path, '{ "full review": broken ');
    expect(() => readReviewFile(path)).toThrow(/^Could not read the review file as a JSON array\.$/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
