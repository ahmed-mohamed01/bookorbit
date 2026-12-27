import { describe, expect, it, vi } from 'vitest';

import { FEEL_AI_DAILY_CAP, FeelAiService } from './feel-ai.service';

const NOW = Date.UTC(2026, 11, 19, 12);

function service(count?: number) {
  const store = new Map<string, unknown>(count === undefined ? [] : [['feel:daily:2026-12-19', { ai: count }]]);
  const cache = {
    get: vi.fn((kind: string, domain: string, key: string) => Promise.resolve(store.get(`${kind}:${domain}:${key}`))),
    set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
      store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    }),
  };
  return { ai: new FeelAiService({} as never, {} as never, cache as never), store, cache };
}

describe('FeelAiService daily cap', () => {
  it('counts a call when it is taken, on the UTC day', async () => {
    const { ai, store } = service();
    expect(await ai.charge(NOW)).toBe(true);
    expect(await ai.charge(NOW)).toBe(true);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 2 });
  });

  it('refuses a call once the day is spent, without counting it', async () => {
    const { ai, store } = service(FEEL_AI_DAILY_CAP);
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: FEEL_AI_DAILY_CAP });
  });

  it('reads a failed count as spent', async () => {
    const { ai, cache } = service(0);
    cache.get.mockRejectedValueOnce(new Error('db down'));
    expect(await ai.underCap(NOW)).toBe(false);
  });

  it('grants exactly three of ten simultaneous charges with three calls left', async () => {
    const { ai, store } = service(FEEL_AI_DAILY_CAP - 3);
    const results = await Promise.all(Array.from({ length: 10 }, () => ai.charge(NOW)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: FEEL_AI_DAILY_CAP });
  });
});
