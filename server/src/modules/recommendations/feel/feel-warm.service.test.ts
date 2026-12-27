import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { workKey } from '../pipeline/work-identity';
import { FeelWarmService } from './feel-warm.service';

const book = { title: 'Chrysalis', authors: ['RinoZ'], description: null, genres: [], audibleId: null };
const saved = { profile: null, savedAt: 1, hardcoverAsked: true, aiPending: 'cap' };

afterEach(() => vi.restoreAllMocks());

function service(fill: ReturnType<typeof vi.fn>) {
  const feel = { next: vi.fn(() => Promise.resolve({ book, saved })), fill };
  const cache = { get: vi.fn(), set: vi.fn() };
  return { warm: new FeelWarmService(feel as never, cache as never, { nodeEnv: 'development' } as never), feel, cache };
}

describe('FeelWarmService', () => {
  it('passes the saved profile to fill and leaves the daily AI count to it', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { warm, cache, feel } = service(vi.fn(() => Promise.resolve({ hardcoverAsked: true, aiCalled: true, aiPending: null, profile: null })));
    expect(await warm.warmNext()).toBe('ai');
    expect(feel.fill).toHaveBeenCalledWith(book, true, saved);
    expect(cache.set).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining(`[discover.feel_warm] [end] workKey=${workKey(book)} `));
  });

  it('logs a failed fill with the book', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { warm } = service(vi.fn(() => Promise.reject(new Error('timeout'))));
    expect(await warm.warmNext()).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.feel_warm] [fail] workKey=${workKey(book)} operation=fill`));
  });
});
