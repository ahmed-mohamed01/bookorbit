import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudibleSimilarClient } from './audible-similar.client';
import { DiscoverSourceError } from './discover-source';
import similar from './__fixtures__/similar.json';
import series from './__fixtures__/series.json';

const ASIN = 'B003P2WO5E';
const DOMAIN = 'co.uk';

function requestUrl(input: Parameters<typeof fetch>[0]): URL {
  return new URL(input instanceof Request ? input.url : input);
}

describe('AudibleSimilarClient', () => {
  const fetchMock = vi.fn<typeof fetch>();
  let client: AudibleSimilarClient;

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    client = new AudibleSimilarClient();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('maps a similar title with its series', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(similar));

    expect(await client.similar(' b003p2wo5e ', DOMAIN)).toEqual([
      {
        asin: ASIN,
        title: 'The Way of Kings',
        subtitle: 'Book One of the Stormlight Archive',
        authors: ['Brandon Sanderson'],
        language: 'english',
        series: [
          { asin: 'B006K1Q7PO', name: 'The Cosmere', index: null },
          { asin: 'B006K1Q7DO', name: 'The Stormlight Archive', index: '1' },
        ],
        coverUrl: 'https://m.media-amazon.com/images/I/cover.jpg',
        year: 2010,
        description: 'Epic fantasy.',
        adult: false,
        deliveryType: 'SinglePartBook',
        ratingCount: 1200,
      },
    ]);
    const url = requestUrl(fetchMock.mock.calls[0][0]);
    expect(url.origin).toBe('https://api.audible.co.uk');
    expect(url.pathname).toBe('/1.0/catalog/products/B003P2WO5E/sims');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      similarity_type: 'RawSimilarities',
      num_results: '20',
      response_groups: 'product_desc,product_attrs,contributors,media,series,rating',
    });
  });

  it('treats an empty sequence as no index', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(similar));
    expect((await client.similar(ASIN, DOMAIN))[0].series[0].index).toBeNull();
  });

  it.each([{}, { similar_products: null }, { similar_products: {} }])('throws when similar_products is missing or invalid (%j)', async (body) => {
    fetchMock.mockResolvedValueOnce(Response.json(body));
    await expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'lookup' });
  });

  it('treats malformed JSON as a lookup failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{'));
    await expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'lookup' });
  });

  it.each([400, 404])('treats HTTP %i as a lookup failure', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status }));
    await expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'lookup' });
  });

  it.each([500, 429])('throws on %i without including the response body', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response('private response', { status }));
    const failure = client.similar(ASIN, DOMAIN);
    await expect(failure).rejects.toMatchObject({ scope: 'source' });
    await expect(failure).rejects.not.toThrow('private response');
  });

  it.each([new TypeError('Network disconnected'), new DOMException('Timed out', 'TimeoutError')])(
    'treats $name as a source failure',
    async (error) => {
      fetchMock.mockRejectedValueOnce(error);
      await expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'source' });
    },
  );

  it('treats a broken response stream as a source failure', async () => {
    const stream = new ReadableStream({ start: (controller) => controller.error(new TypeError('Connection lost')) });
    fetchMock.mockResolvedValueOnce(new Response(stream));
    await expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'source' });
  });

  it('rejects an ASIN with a slash without fetching', async () => {
    await expect(client.similar('B003/P2WO5E', DOMAIN)).rejects.toBeInstanceOf(DiscoverSourceError);
    await expect(client.products([ASIN, 'B003/P2WO5E'], DOMAIN)).rejects.toBeInstanceOf(DiscoverSourceError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('searches by title and author and skips malformed entries', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ products: [null, { title: 'No ID' }, { asin: ASIN }, { asin: ASIN, title: 'Valid' }] }));

    expect(await client.search('A & B', 'A. Writer', DOMAIN)).toMatchObject([{ asin: ASIN, title: 'Valid' }]);
    const url = requestUrl(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe('/1.0/catalog/products');
    expect(url.searchParams.get('title')).toBe('A & B');
    expect(url.searchParams.get('author')).toBe('A. Writer');
    expect(url.searchParams.get('num_results')).toBe('5');
  });

  it('loads only child series relationships', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(series));

    expect(await client.seriesBooks('B006K1Q7DO', DOMAIN)).toEqual([
      { asin: ASIN, sequence: '1' },
      { asin: 'B003P2WO5F', sequence: '2' },
    ]);
    const url = requestUrl(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe('/1.0/catalog/products/B006K1Q7DO');
    expect(url.searchParams.get('response_groups')).toBe('relationships');
  });

  it('rejects missing relationships and oversized responses', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ product: {} }));
    fetchMock.mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Length': '4194305' } }));

    await expect(client.seriesBooks(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'lookup' });
    const oversized = expect(client.search('Title', 'Author', DOMAIN)).rejects.toMatchObject({ scope: 'lookup' });
    await vi.advanceTimersByTimeAsync(300);
    await oversized;
  });

  it('batches products by 40 and spaces serial requests by 300 ms', async () => {
    let completeFirst!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (completeFirst = resolve)));
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ products: [] })));
    const ids = Array.from({ length: 41 }, (_, i) => `B${String(i).padStart(9, '0')}`);

    const products = client.products(ids, DOMAIN);
    const search = client.search('Title', 'Author', DOMAIN);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    completeFirst(Response.json({ products: [] }));
    await vi.advanceTimersByTimeAsync(299);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300);
    await Promise.all([products, search]);

    const batches = fetchMock.mock.calls.flatMap(([arg]) => requestUrl(arg).searchParams.get('asins')?.split(',') ?? []);
    expect(batches).toEqual(ids);
    expect(requestUrl(fetchMock.mock.calls[0][0]).searchParams.get('asins')?.split(',')).toHaveLength(40);
  });
});
