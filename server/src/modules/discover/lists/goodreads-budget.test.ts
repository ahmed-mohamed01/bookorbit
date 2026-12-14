import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GoodreadsBudget, type GoodreadsBudgetState } from './goodreads-budget';
import { GOODREADS_REQUEST_SPACING_MS as GAP } from './list.config';

const HOUR_MS = 60 * 60 * 1000;

describe('GoodreadsBudget', () => {
  let now: number;
  const clock = {
    now: () => now,
    sleep: vi.fn((ms: number) => {
      now += ms;
      return Promise.resolve();
    }),
  };
  const sentAt: number[] = [];
  const send = () => {
    sentAt.push(now);
    return Promise.resolve('page');
  };

  beforeEach(() => {
    now = 1_000_000;
    sentAt.length = 0;
    clock.sleep.mockClear();
  });

  it('sends at once, then a set gap after the last request ended, one at a time', async () => {
    const budget = new GoodreadsBudget(clock);
    const slow = () => {
      sentAt.push(now);
      now += 2000;
      return Promise.reject(new Error('timeout'));
    };
    await Promise.allSettled([budget.run(slow), budget.run(send), budget.run(send)]);
    expect(sentAt).toEqual([1_000_000, 1_002_000 + GAP, 1_002_000 + 2 * GAP]);
  });

  it('sends 150 in any 24 hours', async () => {
    const budget = new GoodreadsBudget(clock);
    await Promise.all(Array.from({ length: 150 }, () => budget.run(send)));
    await expect(budget.run(send)).rejects.toMatchObject({ name: 'DiscoverSourceError', scope: 'source', throttled: true });
    expect(sentAt).toHaveLength(150);

    now = 1_000_000 + 24 * HOUR_MS;
    await expect(budget.run(send)).resolves.toBe('page');
    await expect(budget.run(send)).rejects.toMatchObject({ throttled: true });
  });

  it('lets preview exceed the daily cap while preserving spacing and refusals', async () => {
    const preview = new GoodreadsBudget(clock, undefined, undefined, Infinity);
    await Promise.all(Array.from({ length: 151 }, () => preview.run(send)));
    expect(sentAt).toHaveLength(151);
    expect(sentAt.at(-1)).toBe(sentAt[0] + 150 * GAP);
    preview.stop();
    await expect(preview.run(send)).rejects.toMatchObject({ throttled: true });
  });

  it('stops for 24 hours, requests already waiting included', async () => {
    const budget = new GoodreadsBudget(clock);
    const refused = budget.run(() => {
      budget.stop();
      return send();
    });
    const waiting = budget.run(send);
    await refused;
    await expect(waiting).rejects.toMatchObject({ scope: 'source', throttled: true });
    expect(clock.sleep).not.toHaveBeenCalled();

    now += 24 * HOUR_MS - 1;
    await expect(budget.run(send)).rejects.toMatchObject({ throttled: true });
    now += 1;
    await expect(budget.run(send)).resolves.toBe('page');
  });

  it('keeps a stop and the day count through a restart', async () => {
    const first = new GoodreadsBudget(clock);
    await first.run(send);
    first.stop();
    const saved = first.state();
    expect(saved).toEqual({ sentAt: [1_000_000], refusals: [1_000_000], stoppedUntil: 1_000_000 + 24 * HOUR_MS });
    await expect(new GoodreadsBudget(clock, saved).run(send)).rejects.toMatchObject({ throttled: true });
  });

  it('persists spacing and disables Goodreads for 30 days after a second refusal within a week', async () => {
    let saved: GoodreadsBudgetState | undefined;
    const persistence = {
      withBudget: <T>(update: (state: GoodreadsBudgetState | undefined) => { state: GoodreadsBudgetState; result: T }) => {
        const next = update(saved);
        saved = next.state;
        return Promise.resolve(next.result);
      },
    };
    const fresh = () => new GoodreadsBudget(clock, undefined, persistence);
    const first = fresh();
    await first.run(send);
    await fresh().run(send);
    expect(sentAt).toEqual([1_000_000, 1_000_000 + GAP]);
    const refused = fresh();
    await refused.run(() => {
      refused.stop();
      return send();
    });
    await expect(fresh().run(send)).rejects.toMatchObject({ throttled: true });
    now += 24 * HOUR_MS;
    const refusedAgain = fresh();
    await refusedAgain.run(() => {
      refusedAgain.stop();
      return send();
    });
    expect(saved?.disabledUntil).toBe(now + 30 * 24 * HOUR_MS);
    now += 30 * 24 * HOUR_MS - 1;
    await expect(fresh().run(send)).rejects.toMatchObject({ throttled: true });
    now++;
    await expect(fresh().run(send)).resolves.toBe('page');
  });
});
