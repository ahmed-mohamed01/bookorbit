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
        rating: 4.7,
        genres: [['Science Fiction & Fantasy', 'Fantasy', 'Epic'], ['Literature & Fiction']],
      },
    ]);
    const url = requestUrl(fetchMock.mock.calls[0][0]);
    expect(url.origin).toBe('https://api.audible.co.uk');
    expect(url.pathname).toBe('/1.0/catalog/products/B003P2WO5E/sims');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      similarity_type: 'RawSimilarities',
      num_results: '50',
      response_groups: 'product_desc,product_attrs,contributors,media,series,rating,category_ladders',
    });
  });

  it('keeps the paragraph breaks of a description instead of running its lines together', async () => {
    const product = {
      asin: ASIN,
      title: 'A Title',
      publisher_summary: '<p><b>AWARD WINNER</b></p><p>WINNER OF THE LIBBY</p><p>Review \u2022 People<br>In this tale</p>',
    };
    fetchMock.mockResolvedValueOnce(Response.json({ similar_products: [product] }));

    const [found] = await client.similar(ASIN, DOMAIN);

    expect(found.description).toBe('AWARD WINNER\nWINNER OF THE LIBBY\nReview \u2022 People\nIn this tale');
  });

  it('marks a listing dated far ahead with no cover as a stand-in, and never reports such a year', async () => {
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'));
    const listing = (extra: object) => ({ asin: ASIN, title: 'The Graveyard Shift', ...extra });
    const images = { product_images: { 500: 'https://covers.test/a.jpg' } };
    fetchMock.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          listing({ release_date: '2200-01-01' }),
          listing({ release_date: '2200-01-01', ...images }),
          listing({ release_date: '2028-03-01' }),
        ],
      }),
    );
    const [standIn, covered, upcoming] = await client.similar(ASIN, DOMAIN);
    expect(standIn).toMatchObject({ year: null, placeholder: true });
    expect(covered.year).toBeNull();
    expect(covered).not.toHaveProperty('placeholder');
    expect(upcoming.year).toBe(2028);
    expect(upcoming).not.toHaveProperty('placeholder');
  });

  it('leaves the rating and genres empty when they are missing or unreadable', async () => {
    const product = { asin: ASIN, title: 'A Title' };
    const odd = {
      ...product,
      rating: { overall_distribution: { average_rating: 0, num_ratings: 0 } },
      category_ladders: [null, { ladder: 'Fantasy' }, { ladder: [{ id: '1' }] }],
    };
    fetchMock.mockResolvedValueOnce(Response.json({ similar_products: [product, odd] }));
    expect(await client.similar(ASIN, DOMAIN)).toMatchObject([
      { rating: null, genres: [] },
      { rating: null, genres: [] },
    ]);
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
    fetchMock.mockResolvedValueOnce(Response.json({ products: [] }));
    const wider = client.search('A & B', 'A. Writer', DOMAIN, undefined, 20);
    await vi.advanceTimersByTimeAsync(300);
    await wider;
    expect(requestUrl(fetchMock.mock.calls[1][0]).searchParams.get('num_results')).toBe('20');
  });

  it.each(['similar', 'search'] as const)(
    'treats a %s list that holds nothing readable as a lookup failure, unlike an empty one',
    async (operation) => {
      const call = () => (operation === 'similar' ? client.similar(ASIN, DOMAIN) : client.search('Title', 'Author', DOMAIN));
      const key = operation === 'similar' ? 'similar_products' : 'products';
      fetchMock.mockResolvedValueOnce(Response.json({ [key]: [{ asin: ASIN }, { id: 'renamed', name: 'Renamed' }] }));
      fetchMock.mockResolvedValueOnce(Response.json({ [key]: [] }));
      await expect(call()).rejects.toMatchObject({ scope: 'lookup' });
      const empty = call();
      await vi.advanceTimersByTimeAsync(300);
      await expect(empty).resolves.toEqual([]);
    },
  );

  it('reads a product with only an ID as one the catalog no longer sells, and any other unreadable product as a failure', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ products: [{ asin: ASIN }] }));
    fetchMock.mockResolvedValueOnce(Response.json({ products: [{ id: ASIN, name: 'Renamed' }] }));
    await expect(client.products([ASIN], DOMAIN)).resolves.toEqual([]);
    const unreadable = expect(client.products([ASIN], DOMAIN)).rejects.toMatchObject({ scope: 'lookup' });
    await vi.advanceTimersByTimeAsync(300);
    await unreadable;
  });

  it.each([
    ['1-3', true],
    ['1 – 3', true],
    ['2', undefined],
    ['1.5', undefined],
    ['', undefined],
  ])('marks a title numbered %j in its series as a collection: %s', async (sequence, collection) => {
    const product = { asin: ASIN, title: 'A Title', series: [{ asin: 'B006K1Q7DO', title: 'A Series', sequence }] };
    fetchMock.mockResolvedValueOnce(Response.json({ similar_products: [product] }));
    expect((await client.similar(ASIN, DOMAIN))[0].collection).toBe(collection);
  });

  it('tells a throttled source from one that is unavailable', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'source', throttled: true });
    const unavailable = expect(client.similar(ASIN, DOMAIN)).rejects.toMatchObject({ scope: 'source', throttled: false });
    await vi.advanceTimersByTimeAsync(300);
    await unavailable;
  });

  it('asks for the number of reviews given, ten by default and never more than Audible serves', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ customer_reviews: [] })));
    const counts = [undefined, 20, 80].map((count) => client.reviews(ASIN, DOMAIN, 'MostHelpful', count));
    await vi.advanceTimersByTimeAsync(600);
    await Promise.all(counts);
    expect(fetchMock.mock.calls.map(([url]) => requestUrl(url).searchParams.get('num_results'))).toEqual(['10', '20', '50']);
    expect(requestUrl(fetchMock.mock.calls[0][0]).searchParams.get('sort_by')).toBe('MostHelpful');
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
