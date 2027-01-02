import { describe, expect, it } from 'vitest';

import { answerDue, canReadTarget, DAY_MS, HOUR_MS, mergeTopUp, unreadReviewTargets, type SavedAnswer } from './reddit-review-lookup';

const saved: SavedAnswer = { version: 1, at: 1, retryAt: 1000, comments: 3, threads: ['first'], tries: 0, commentIds: ['a', 'b'] };
const strong = { id: 'strong', fallback: false, rank: 1 };
const release = { id: 'release', fallback: false, rank: 2 };
const fallback = { id: 'fallback', fallback: true, rank: 0 };

describe('Reddit lookup decisions', () => {
  it('allows only an opened top-up before the regular due date and observes the separate backoff', () => {
    expect(answerDue(saved, false, 50)).toBeUndefined();
    expect(answerDue(saved, true, 50)).toBe('topUp');
    expect(answerDue({ ...saved, full: true }, true, 50)).toBeUndefined();
    expect(answerDue({ ...saved, tries: 1 }, true, 50)).toBeUndefined();
    const failed = { ...saved, topUp: { tries: 1, retryAt: 100 } };
    expect(answerDue(failed, true, 99)).toBeUndefined();
    expect(answerDue(failed, true, 100)).toBe('topUp');
    expect(answerDue(failed, true, 1000)).toBe('refresh');
  });

  it('shortens failure waits from older rows and honors a recorded earlier retry', () => {
    const oldFailure = { ...saved, tries: 4, retryAt: saved.at + 30 * DAY_MS };
    expect(answerDue(oldFailure, true, saved.at + HOUR_MS - 1)).toBeUndefined();
    expect(answerDue(oldFailure, true, saved.at + HOUR_MS)).toBe('retry');
    expect(answerDue(oldFailure, false, saved.at + HOUR_MS - 1)).toBeUndefined();
    expect(answerDue(oldFailure, false, saved.at + HOUR_MS)).toBe('retry');
    expect(answerDue({ ...oldFailure, retryAt: 50 }, true, 50)).toBe('retry');

    const failedAt = saved.at + 2 * DAY_MS;
    const topUp = { tries: 4, at: failedAt, retryAt: failedAt + 30 * DAY_MS };
    const oldTopUp = { ...saved, retryAt: saved.at + 30 * DAY_MS, topUp };
    expect(answerDue(oldTopUp, true, failedAt + HOUR_MS - 1)).toBeUndefined();
    expect(answerDue(oldTopUp, true, failedAt + HOUR_MS)).toBe('topUp');
    expect(answerDue({ ...oldTopUp, topUp: { ...topUp, at: undefined } }, true, failedAt)).toBe('topUp');
  });

  it('refreshes legacy finished answers after 30 days when the known list is empty', () => {
    expect(answerDue({ ...saved, threads: [], next: [] }, false, saved.retryAt)).toBe('refresh');
  });

  it('uses the original fallback rules for the first two attempts and omits weak unread targets', () => {
    expect(canReadTarget(fallback, 0, false, false)).toBe(true);
    expect(canReadTarget(fallback, 1, false, false)).toBe(false);
    expect(canReadTarget(fallback, 1, true, false)).toBe(true);
    expect(canReadTarget(fallback, 1, true, true)).toBe(false);
    expect(canReadTarget(release, 1, false, false)).toBe(true);
    expect(canReadTarget(release, 2, false, false)).toBe(false);
    expect(canReadTarget(strong, 2, false, false)).toBe(true);
    expect(unreadReviewTargets([release, fallback, strong, ...Array.from({ length: 7 }, (_, i) => ({ ...strong, id: String(i) }))])).toEqual([
      'strong',
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ]);
  });

  it('unions IDs without discarding legacy comment counts or extending the refresh date', () => {
    expect(mergeTopUp(saved, { at: 50, threads: ['first', 'next'], commentIds: ['b', 'c'], attempts: 3, next: [] })).toEqual({
      ...saved,
      at: 50,
      full: true,
      threads: ['first', 'next'],
      commentIds: ['a', 'b', 'c'],
      comments: 4,
      attempts: 3,
      next: [],
    });
  });
});
