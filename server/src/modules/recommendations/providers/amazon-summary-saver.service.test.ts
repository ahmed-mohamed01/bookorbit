import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';

import { AmazonProvider } from '../../metadata-fetch/providers/amazon/amazon.provider';
import { MemoryDiscoverCache } from '../discover-cache';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { AmazonSummarySaverService } from './amazon-summary-saver.service';

const URL_ = 'https://www.amazon.com/dp/B000000001';

describe('AmazonSummarySaverService', () => {
  let module: TestingModule;
  let provider: Pick<AmazonProvider, 'onReviewSummary'>;
  let cache: MemoryDiscoverCache;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    provider = {};
    cache = new MemoryDiscoverCache();
    module = await Test.createTestingModule({
      providers: [AmazonSummarySaverService, { provide: AmazonProvider, useValue: provider }, { provide: DiscoverStoreRepository, useValue: cache }],
    }).compile();
    await module.init();
  });

  afterEach(async () => {
    await module.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const receive = async (text: string, asin = 'b000000001') => {
    provider.onReviewSummary!(asin, URL_, text);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const saved = () => cache.get('feel', 'amazon-summary', 'B000000001');

  it('saves the text, address and time under the upper-case ASIN', async () => {
    await receive('Readers like it.');
    expect(await saved()).toEqual({ text: 'Readers like it.', url: URL_, savedAt: Date.now() });
  });

  it('keeps the saved summary when a later page has none', async () => {
    await receive('Readers like it.');
    await receive('');
    expect(await saved()).toMatchObject({ text: 'Readers like it.' });
  });

  it('writes the same text again only after a day, and changed text at once', async () => {
    const write = vi.spyOn(cache, 'set');
    await receive('Same.');
    vi.advanceTimersByTime(DAY_MS - 1);
    await receive('Same.');
    expect(write).toHaveBeenCalledTimes(1);
    await receive('Changed.');
    expect(write).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(DAY_MS);
    await receive('Changed.');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it.each(['', 'B00000000', 'B0000000001', 'B00000-001'])('ignores the ASIN %j', async (asin) => {
    const write = vi.spyOn(cache, 'set');
    await receive('Text.', asin);
    expect(write).not.toHaveBeenCalled();
  });

  it('logs a failed write without the page text', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(cache, 'set').mockRejectedValue(new RangeError('Invented summary words'));
    await receive('Invented summary words');
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toMatch(
      /^\[discover\.amazon_summary_save\] \[fail\] asin=B000000001 durationMs=\d+ errorClass="RangeError" error="could not store summary" - /,
    );
    expect(String(warn.mock.calls[0][0])).not.toContain('Invented');
  });

  it('stops listening when the module closes', () => {
    module.get(AmazonSummarySaverService).onModuleDestroy();
    expect(provider.onReviewSummary).toBeUndefined();
  });
});
