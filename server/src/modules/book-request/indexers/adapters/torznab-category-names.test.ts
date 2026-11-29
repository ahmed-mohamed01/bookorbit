import { Logger } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';

import type { ResolvedIndexerConfig } from '../indexer-adapter';
import { TorznabCategoryNames, torznabLanguage } from './torznab-category-names';

describe('TorznabCategoryNames', () => {
  it('shares nested category names by base URL and only sends an API key when provided', async () => {
    const config = { id: 1, baseUrl: 'https://example.com/api', credential: null } as ResolvedIndexerConfig;
    const other = { ...config, baseUrl: 'https://other.example.com/api', credential: 'key' };
    const callXml = vi
      .fn<(config: ResolvedIndexerConfig, params: URLSearchParams, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValue(
        '<caps><categories><category id="1" name="Books"><subcat id="2" name="English translated" /></category></categories></caps>',
      );
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text' });
    const cache = new TorznabCategoryNames(callXml, parser, new Logger('TorznabAdapter'), 25_000);

    const pending = cache.get(config);
    expect(cache.get({ ...config, id: 2 })).toBe(pending);
    expect(await pending).toEqual(
      new Map([
        ['1', 'Books'],
        ['2', 'English translated'],
      ]),
    );
    await cache.get(config);
    await cache.get(other);

    expect(callXml.mock.calls.map(([{ baseUrl }, params]) => [baseUrl, params.toString()])).toEqual([
      [config.baseUrl, 't=caps'],
      [other.baseUrl, 't=caps&apikey=key'],
    ]);
  });

  it('handles attributed category elements and preserves the explicit language', () => {
    const names = new Map([['2', 'English translated']]);
    const item = { category: { '#text': ' 2 ' } };

    expect(torznabLanguage(item, new Map(), names)).toBe('en');
    expect(torznabLanguage(item, new Map([['language', 'ja']]), names)).toBe('ja');
  });
});
