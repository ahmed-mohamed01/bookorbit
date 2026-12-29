import { MetadataProviderKey, type MetadataCandidate, type MetadataField } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { from, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestExecutor } from '../../metadata-cache/test-helpers';
import { MetadataFetchService, type MetadataSearchEvent } from '../../metadata-fetch/metadata-fetch.service';
import { ProviderRegistry } from '../../metadata-fetch/provider-registry';
import { ProviderThrottleTracker } from '../../metadata-fetch/provider-throttle.tracker';
import type { MetadataProvider } from '../../metadata-fetch/providers/metadata-provider';
import { MetadataPreferenceResolver } from '../../metadata-preferences/metadata-preference-resolver';
import { workKey } from '../pipeline/work-identity';
import { AwardMatcherService, unmatchedItem } from './award-matcher.service';
import type { AwardBook } from './award-parser';

const { AMAZON, AUDIBLE, COMICVINE, GOODREADS, GOOGLE, HARDCOVER, ITUNES, KOBO, OPEN_LIBRARY } = MetadataProviderKey;
const BOOK: AwardBook = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' };

function found(provider: MetadataProviderKey, fields: Partial<MetadataCandidate> = {}): MetadataSearchEvent {
  return { kind: 'candidate', candidate: { provider, providerId: '1', title: BOOK.title, authors: BOOK.authors, ...fields } };
}

function setup(events: MetadataSearchEvent[], order: Partial<Record<MetadataField, MetadataProviderKey[]>> = {}) {
  const preferences = new MetadataPreferenceResolver().getDefaultPreferences();
  for (const [field, providers] of Object.entries(order)) preferences.fields[field as MetadataField].providers = providers;
  const search = vi.fn<MetadataFetchService['search']>(() => from(events));
  return { search, matcher: new AwardMatcherService({ search }, { getGlobal: () => Promise.resolve(preferences) }) };
}

describe('AwardMatcherService', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('finds the first book of a named series by one of its authors, never a later one', async () => {
    const candidate = (title: string, seriesName: string, seriesIndex: string, authors = ['David Farland']): MetadataSearchEvent => ({
      kind: 'candidate',
      candidate: { provider: AUDIBLE, providerId: title, title, authors, seriesName, seriesIndex } as MetadataCandidate,
    });
    const { matcher } = setup([
      candidate('Sons of the Oak', 'The Runelords', '5'),
      candidate('Runelords Fan Guide', 'The Runelords', '1', ['Someone Else']),
      candidate('The Sum of All Men', 'Runelords', '1'),
    ]);
    expect(await matcher.firstInSeries('The Runelords', ['David Farland'])).toBe('The Sum of All Men');
    const { matcher: none } = setup([candidate('Sons of the Oak', 'The Runelords', '5')]);
    expect(await none.firstInSeries('The Runelords', ['David Farland'])).toBeNull();
  });

  const web = { kind: 'list', listTitle: 'A book list', otherListCount: 0 } as const;

  it('accepts an authorless exact title with matching series evidence, or one consistent author', async () => {
    const book = { title: 'Platform Decay', authors: [] };
    const correct = found(AUDIBLE, { title: book.title, authors: ['Martha Wells'], seriesName: 'Murderbot' });
    const wrong = found(GOOGLE, { title: book.title, authors: ['Another Writer'], seriesName: 'Something Else' });
    const { matcher } = setup([correct, wrong]);
    await expect(matcher.matchTitle(book, unmatchedItem(book, web), [], { series: 'The Murderbot series' })).resolves.toMatchObject({
      candidate: { title: book.title, authors: ['Martha Wells'] },
    });
    await expect(matcher.matchTitle(book, unmatchedItem(book, web), [], {})).resolves.toMatchObject({ matched: false });
    const { matcher: consistent } = setup([correct, found(GOOGLE, { title: book.title, authors: ['Martha Wells'] })]);
    await expect(consistent.matchTitle(book, unmatchedItem(book, web), [], {})).resolves.toMatchObject({ matched: true });
    await expect(consistent.matchTitle(book, unmatchedItem(book, web))).resolves.toMatchObject({ matched: false });
  });

  it('does not accept an authorless common one-word title or the wrong series', async () => {
    const book = { title: 'Home', authors: [] };
    const { matcher } = setup([found(AUDIBLE, { title: book.title, authors: ['One Writer'], seriesName: 'Elsewhere' })]);
    await expect(matcher.matchTitle(book, unmatchedItem(book, web), [], { series: 'Wanted' })).resolves.toMatchObject({ matched: false });
  });

  it.each([
    ['Everybody Loves Large Chests', 'Nobody101', 'Neven Iliev'],
    ['He Who Fights With Monsters', 'Jason Cheyne', 'Shirtaloon'],
  ])('uses shared author evidence across volumes for %s', async (series, wrongAuthor, author) => {
    const first = found(AUDIBLE, { title: 'The First Volume', authors: [author], seriesName: series, seriesIndex: '1', providerId: 'first' });
    const later = found(GOOGLE, { title: 'The Second Volume', authors: [author], seriesName: series, seriesIndex: '2', providerId: 'second' });
    const conflicting = found(GOOGLE, { title: 'The Third Volume', authors: ['Different Writer'], seriesName: series, seriesIndex: '3' });
    for (const [events, expected] of [
      [[first, later], true],
      [[first], false],
      [[later], false],
      [[first, later, conflicting], false],
    ] as const) {
      const { matcher } = setup([...events]);
      const result = await matcher.firstInSeries(series, [wrongAuthor], { entryTitle: series });
      expect(result.matched).toBe(expected);
      if (expected) expect(result.item).toMatchObject({ title: 'The First Volume', authors: [author], seriesName: series, seriesIndex: '1' });
    }
  });

  it('keeps the first Dragon Heart candidate even when later volumes have the same title', async () => {
    const series = 'Dragon Heart';
    const author = 'Kirill Klevanski';
    const volumes = ['2', '4', '6', '7', '1'].map((seriesIndex) =>
      found(GOOGLE, {
        providerId: seriesIndex,
        title: series,
        authors: [author],
        seriesName: series,
        seriesIndex,
        description: `Volume ${seriesIndex}`,
      }),
    );
    const { matcher, search } = setup(volumes);
    await expect(matcher.firstInSeries(series, [author], { entryTitle: series })).resolves.toMatchObject({
      matched: true,
      item: { seriesName: series, seriesIndex: '1', description: 'Volume 1' },
    });
    expect(search).toHaveBeenCalledOnce();
  });

  it.each([
    ['Winterwood', 'Shea Earnshaw', 'Winterwood', 'Shea Ernshaw', true],
    ['Winterwood', 'Shea Earnshaw', 'Winterwood', 'Bea Burnshaw', false],
    ['Winterwood', 'A Li', 'Winterwood', 'A Lu', false],
    ['The Last Soldier of Sava', 'Test Author', 'The Last Soldier of Nava', 'Test Author', true],
    ['The Last Soldier of Sava', 'Test Author', 'The Last Soldier of Nava', 'Other Writer', false],
    ['Sava', 'Test Author', 'Nava', 'Test Author', false],
    ['Encyclopedia of Magic A', 'Test Author', 'Encyclopedia of Magic B', 'Test Author', false],
    ['The Invisible Man', 'Test Author', 'The Invisible Men', 'Test Author', false],
    ['The Invisible Woman', 'Test Author', 'The Invisible Women', 'Test Author', false],
    ['The Invisible Stars', 'Test Author', 'The Invisible Star', 'Test Author', false],
    ['The Last Soldier of War', 'Test Author', 'The Last Soldier of Bar', 'Test Author', false],
    ['The Northern Sea 2', 'Test Author', 'The Northern Sea 3', 'Test Author', false],
    ['The Last Soldier Book One', 'Test Author', 'The Last Soldier Book Oner', 'Test Author', false],
    ['The Last Soldier: The Outpost', 'Test Author', 'The Last Soldier', 'Test Author', false],
  ])('matches the web-list citation %s by %s only with sufficient evidence', async (title, author, candidateTitle, candidateAuthor, expected) => {
    const book = { title, authors: [author] };
    const { matcher } = setup([found(AUDIBLE, { title: candidateTitle, authors: [candidateAuthor] })]);
    await expect(matcher.matchTitle(book, unmatchedItem(book, web), [], {})).resolves.toMatchObject({ matched: expected });
  });

  it('sends only the title and first author, to every provider', async () => {
    const { matcher, search } = setup([]);
    await matcher.match({ ...BOOK, authors: ['T. Kingfisher', 'Ursula Vernon'] });

    expect(search).toHaveBeenCalledExactlyOnceWith({
      title: 'The Everlasting',
      author: 'T. Kingfisher',
      mediaKind: 'ebook',
      includeAudiobookProviders: true,
    });
  });

  it('ranks a Google cover after every other provider, whatever the cover preference says', async () => {
    const { matcher } = setup(
      [found(GOOGLE, { coverUrl: 'https://google.test/c.jpg' }), found(OPEN_LIBRARY, { coverUrl: 'https://ol.test/c.jpg' })],
      { cover: [GOOGLE, OPEN_LIBRARY] },
    );
    expect((await matcher.match(BOOK)).item.coverUrl).toBe('https://ol.test/c.jpg');
  });

  describe('a Google Books cover', () => {
    const GOOGLE_COVER = 'https://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1';
    const withCheck = (verdict: 'real' | 'placeholder' | 'unknown', events = [found(GOOGLE, { coverUrl: GOOGLE_COVER })]) => {
      const search = vi.fn<MetadataFetchService['search']>(() => from(events));
      const preferences = new MetadataPreferenceResolver().getDefaultPreferences();
      const covers = { verdict: vi.fn().mockResolvedValue(verdict) };
      return { covers, matcher: new AwardMatcherService({ search }, { getGlobal: () => Promise.resolve(preferences) }, undefined, covers) };
    };

    it('is dropped when it is a text page, leaving no cover', async () => {
      const { matcher, covers } = withCheck('placeholder');
      expect((await matcher.match(BOOK)).item.coverUrl).toBeNull();
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(GOOGLE_COVER);
    });

    it('is kept when it is real, or when the check is indefinite', async () => {
      expect(await withCheck('real').matcher.match(BOOK)).toMatchObject({ item: { coverUrl: GOOGLE_COVER }, coverChecked: 3 });
      expect(await withCheck('unknown').matcher.match(BOOK)).not.toHaveProperty('coverChecked');
      expect((await withCheck('unknown').matcher.match(BOOK)).item.coverUrl).toBe(GOOGLE_COVER);
    });

    it("comes after another provider's cover", async () => {
      const { matcher, covers } = withCheck('real', [
        found(GOOGLE, { coverUrl: GOOGLE_COVER }),
        found(AUDIBLE, { coverUrl: 'https://audible.test/c.jpg' }),
      ]);
      expect((await matcher.match(BOOK)).item.coverUrl).toBe('https://audible.test/c.jpg');
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith('https://audible.test/c.jpg');
    });
  });

  describe('any cover', () => {
    const THUMB = 'https://audible.test/thumb.jpg';
    const withCovers = (verdicts: Record<string, 'real' | 'placeholder' | 'unknown'>, events: ReturnType<typeof found>[]) => {
      const search = vi.fn<MetadataFetchService['search']>(() => from(events));
      const preferences = new MetadataPreferenceResolver().getDefaultPreferences();
      const covers = { verdict: vi.fn((url: string) => Promise.resolve(verdicts[url] ?? 'real')) };
      return { covers, matcher: new AwardMatcherService({ search }, { getGlobal: () => Promise.resolve(preferences) }, undefined, covers) };
    };

    it("skips a thumbnail too small for a card and takes the next provider's cover", async () => {
      const { matcher } = withCovers({ [THUMB]: 'placeholder' }, [
        found(AUDIBLE, { coverUrl: THUMB }),
        found(OPEN_LIBRARY, { coverUrl: 'https://ol.test/c.jpg' }),
      ]);
      expect(await matcher.match(BOOK)).toMatchObject({ item: { coverUrl: 'https://ol.test/c.jpg' }, coverChecked: 3 });
    });

    it('passes over a cover already rejected for the book without judging it again', async () => {
      const { matcher, covers } = withCovers({}, [found(AUDIBLE, { coverUrl: THUMB }), found(OPEN_LIBRARY, { coverUrl: 'https://ol.test/c.jpg' })]);
      const { coverUrl } = (await matcher.match(BOOK)).item;
      const [other] = [THUMB, 'https://ol.test/c.jpg'].filter((url) => url !== coverUrl);
      covers.verdict.mockClear();
      expect((await matcher.match(BOOK, [coverUrl!])).item.coverUrl).toBe(other);
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(other);
    });

    it('takes no year from a listing dated far ahead', async () => {
      const { matcher } = withCovers({}, [found(AUDIBLE, { publishedYear: 2200 })]);
      expect((await matcher.match(BOOK)).item.year).toBeNull();
      const { matcher: both } = withCovers({}, [found(AUDIBLE, { publishedYear: 2200 }), found(OPEN_LIBRARY, { publishedYear: 2025 })]);
      expect((await both.match(BOOK)).item.year).toBe(2025);
    });

    it("tries the list's own cover first, and passes over it when it is too small", async () => {
      const own = 'https://apps.npr.org/best-books/assets/synced/covers/2025/1.jpg';
      const events = [found(AUDIBLE, { coverUrl: 'https://audible.test/c.jpg' })];
      const fallback = { ...unmatchedItem(BOOK, { kind: 'award', result: BOOK.result }), coverUrl: own };
      expect((await withCovers({}, events).matcher.matchTitle(BOOK, fallback)).item.coverUrl).toBe(own);
      expect((await withCovers({ [own]: 'placeholder' }, events).matcher.matchTitle(BOOK, fallback)).item.coverUrl).toBe(
        'https://audible.test/c.jpg',
      );
    });
  });

  it('limits award search to registered providers outside the Discover Goodreads budget', async () => {
    const search = vi.fn<MetadataFetchService['search']>(() => from([]));
    const preferences = new MetadataPreferenceResolver().getDefaultPreferences();
    const providers = [{ key: GOODREADS }, { key: AUDIBLE }, { key: GOOGLE }] as MetadataProvider[];
    const matcher = new AwardMatcherService({ search }, { getGlobal: () => Promise.resolve(preferences) }, { all: () => providers });
    await matcher.match(BOOK);
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: BOOK.title }), [AUDIBLE, GOOGLE]);
  });

  it('asks the same installed providers for a list book, so any of them may give its cover', async () => {
    const search = vi.fn<MetadataFetchService['search']>(() => from([]));
    const preferences = new MetadataPreferenceResolver().getDefaultPreferences();
    const providers = [{ key: GOODREADS }, { key: AUDIBLE }, { key: 'hardcover' }, { key: GOOGLE }] as MetadataProvider[];
    const matcher = new AwardMatcherService({ search }, { getGlobal: () => Promise.resolve(preferences) }, { all: () => providers });
    await matcher.matchTitle(BOOK, unmatchedItem(BOOK, { kind: 'list', listTitle: 'NPR', otherListCount: 0 }));
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: BOOK.title }), [AUDIBLE, 'hardcover', GOOGLE]);
  });

  describe('the slow and tightly limited providers', () => {
    const complete = { coverUrl: 'https://audible.test/c.jpg', description: 'A knight.', audibleId: 'B0DXYZ1234' };
    const withProviders = (fast: MetadataSearchEvent[], slow: MetadataSearchEvent[]) => {
      const search = vi.fn<MetadataFetchService['search']>((_params, keys) => from(keys?.includes(AMAZON) ? slow : fast));
      const preferences = new MetadataPreferenceResolver().getDefaultPreferences();
      const providers = { all: () => [AUDIBLE, AMAZON, ITUNES, KOBO, GOOGLE].map((key) => ({ key })) } as unknown as ProviderRegistry;
      return { search, matcher: new AwardMatcherService({ search }, { getGlobal: () => Promise.resolve(preferences) }, providers) };
    };

    it('are not asked once the others gave a cover, a description and an ID', async () => {
      const { search, matcher } = withProviders([found(AUDIBLE, complete)], [found(AMAZON)]);
      expect(await matcher.match(BOOK)).toMatchObject({ matched: true, failed: false, item: { coverUrl: complete.coverUrl } });
      expect(search.mock.calls.map(([, keys]) => keys)).toEqual([[AUDIBLE, GOOGLE]]);
    });

    it.each([
      ['no match', []],
      ['no cover', [found(AUDIBLE, { ...complete, coverUrl: undefined })]],
      ["only Google's cover", [found(GOOGLE, { ...complete, coverUrl: 'https://books.google.com/books/content?id=abc' })]],
      ['no description', [found(AUDIBLE, { ...complete, description: undefined })]],
      ['no ID', [found(AUDIBLE, { ...complete, audibleId: undefined })]],
    ])('fill the gap when the others gave %s', async (_gap, fast) => {
      const amazon = { coverUrl: 'https://amazon.test/c.jpg', description: 'From Amazon.', isbn13: '9780316565042' };
      const { search, matcher } = withProviders(fast, [found(AMAZON, amazon)]);
      const { item, matched } = await matcher.match(BOOK);
      expect(search.mock.calls.map(([, keys]) => keys)).toEqual([
        [AUDIBLE, GOOGLE],
        [AMAZON, ITUNES, KOBO],
      ]);
      expect(matched).toBe(true);
      expect(item.coverUrl).toMatch(/audible|amazon/);
      expect(item.description).toBeTruthy();
      expect(item.audibleId ?? item.isbn13).toBeTruthy();
    });

    it('are asked for one book at a time, and again after one failed', async () => {
      const { search, matcher } = withProviders([], []);
      const answers: Subject<MetadataSearchEvent>[] = [];
      search.mockImplementation((_params, keys) => {
        if (!keys?.includes(AMAZON)) return from([]);
        answers.push(new Subject());
        return answers.at(-1)!;
      });
      const first = matcher.match(BOOK);
      const other = matcher.match({ ...BOOK, title: 'Shroud' });
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      await new Promise((resolve) => setImmediate(resolve));
      expect(answers).toHaveLength(1);
      answers[0].error(new Error('Amazon is down'));
      await expect(first).rejects.toThrow('Amazon is down');
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1].complete();
      await expect(other).resolves.toMatchObject({ matched: false });
    });
  });

  it('merges two providers under the title and authors of the award page', async () => {
    const { matcher } = setup([
      found(AUDIBLE, {
        title: 'The Everlasting: A Novel',
        authors: ['Alix E. Harrow', 'Someone Else'],
        audibleId: 'b0everlast',
        coverUrl: 'https://audible.test/cover.jpg',
        description: 'From Audible',
        publishedYear: 2026,
      }),
      found(GOODREADS, {
        coverUrl: 'https://goodreads.test/cover.jpg',
        description: '<p>From <b>Goodreads</b></p>',
        isbn10: '0-306-40615-2',
        seriesName: 'A Series',
        seriesIndex: '2',
        publishedYear: 2025,
      }),
    ]);

    expect(await matcher.match(BOOK)).toEqual({
      item: {
        workKey: workKey(BOOK),
        title: 'The Everlasting',
        subtitle: null,
        authors: ['Alix E. Harrow'],
        seriesName: 'A Series',
        seriesIndex: '2',
        coverUrl: 'https://goodreads.test/cover.jpg',
        year: 2025,
        description: 'From Goodreads',
        audibleId: 'B0EVERLAST',
        isbn13: '9780306406157',
        language: 'en',
        reason: { kind: 'award', result: 'winner' },
      },
      matched: true,
      failed: false,
      candidate: { title: 'The Everlasting', authors: ['Alix E. Harrow'], exact: true },
    });
  });

  it("follows each field's provider order, then puts the others last", async () => {
    const fields = (name: string) => ({ coverUrl: `https://${name}.test/cover.jpg`, description: name });
    const events = [found(HARDCOVER, fields('hardcover')), found(GOOGLE, fields('google')), found(AMAZON, fields('amazon'))];

    const { matcher } = setup(events, { cover: [AMAZON, GOOGLE], description: [GOOGLE, AMAZON] });
    expect((await matcher.match(BOOK)).item).toMatchObject({ coverUrl: 'https://amazon.test/cover.jpg', description: 'google' });

    // Google's cover is the last resort, so an unlisted provider's comes first.
    const unlisted = setup(events, { cover: [OPEN_LIBRARY, GOOGLE] });
    expect((await unlisted.matcher.match(BOOK)).item.coverUrl).toBe('https://amazon.test/cover.jpg');
  });

  it.each([
    { title: 'The Everlasting: Study Guide' },
    { title: 'The Everlasting - Summary and Analysis' },
    { title: 'The Everlasting: The Graphic Novel' },
    { title: 'The Everlasting (Sneak Peek)' },
    { title: 'The Everlasting', subtitle: 'A Reader’s Workbook' },
  ])('rejects a companion that lists the real author: $title $subtitle', async (fields) => {
    const { matcher } = setup([found(GOOGLE, { ...fields, isbn13: '9780306406157' })]);
    expect(await matcher.match(BOOK)).toMatchObject({ matched: false, item: { isbn13: null } });
  });

  it('accepts an award title that itself uses a companion word', async () => {
    const book = { ...BOOK, title: 'Analysis of a Murder' };
    const { matcher } = setup([found(GOOGLE, { title: book.title })]);
    expect((await matcher.match(book)).matched).toBe(true);
  });

  it('prefers the exact title to one that only starts with it, whatever the provider order', async () => {
    const { matcher } = setup(
      [
        found(AMAZON, { title: 'The Everlasting: Book Two', isbn13: '9780306406157' }),
        found(GOOGLE, { title: 'The Everlasting: A Novel', isbn13: '9781250799081' }),
      ],
      { isbn: [AMAZON, GOOGLE], title: [AMAZON, GOOGLE] },
    );
    const result = await matcher.match(BOOK);
    expect(result.item.isbn13).toBe('9781250799081');
    expect(result.candidate).toEqual({ title: 'The Everlasting: A Novel', authors: BOOK.authors, exact: true });
  });

  it("prefers the work's first year to an edition's", async () => {
    const { matcher } = setup([found(GOODREADS, { publishedYear: 2026 }), found(OPEN_LIBRARY, { originalPublishedYear: 2025 })]);
    expect((await matcher.match(BOOK)).item.year).toBe(2025);
  });

  it('takes the series name and number from one provider', async () => {
    const { matcher } = setup([found(GOODREADS, { seriesName: 'Standalone' }), found(AMAZON, { seriesName: 'Other', seriesIndex: '3' })]);
    expect((await matcher.match(BOOK)).item).toMatchObject({ seriesName: 'Standalone', seriesIndex: null });
  });

  it.each([
    ['another author', { authors: ['Someone Else'] }],
    ['no author', { authors: undefined }],
    ['no title', { title: undefined }],
    ['a study guide', { title: 'Study Guide: The Everlasting', authors: ['BookRags', 'Alix E. Harrow'] }],
    ['a box set', { title: 'The Everlasting (Boxed Set)' }],
    ['a dramatized edition', { title: 'The Everlasting (Dramatized Adaptation)' }],
    ['a comic', { mediaKind: 'comic' as const }],
    ['a ComicVine record', { provider: COMICVINE }],
    ['an edition in another language', { language: 'Spanish' }],
    ['an edition with another language code', { language: 'spa' }],
  ])('rejects %s and still gives the book', async (_name, fields) => {
    const { matcher } = setup([
      found(GOODREADS, { coverUrl: 'https://goodreads.test/wrong.jpg', description: 'Wrong', publishedYear: 1999, ...fields }),
    ]);

    const { item, matched, failed } = await matcher.match({ ...BOOK, result: 'nominee' });

    expect({ matched, failed }).toEqual({ matched: false, failed: false });
    expect(item).toEqual({
      workKey: workKey(BOOK),
      title: 'The Everlasting',
      subtitle: null,
      authors: ['Alix E. Harrow'],
      seriesName: null,
      seriesIndex: null,
      coverUrl: null,
      year: null,
      description: null,
      audibleId: null,
      isbn13: null,
      language: 'en',
      reason: { kind: 'award', result: 'nominee' },
    });
  });

  it('ignores an Audible ID or ISBN that is not valid', async () => {
    const { matcher } = setup([found(GOODREADS, { audibleId: '../x', isbn13: '9780000000000' })]);
    expect((await matcher.match(BOOK)).item).toMatchObject({ audibleId: null, isbn13: null });
  });

  it.each(['English', 'en', 'eng', 'en-GB', 'und', undefined])('accepts a candidate whose language is %s', async (language) => {
    expect(await setup([found(GOODREADS, { language })]).matcher.match(BOOK)).toMatchObject({ matched: true });
  });

  it.each([
    ['978-0', { isbn13: '9780306406157' }, '9780306406157'],
    ['978-1', { isbn13: '9781861972712' }, '9781861972712'],
    ['979-8', { isbn13: '9798602405453' }, '9798602405453'],
    ['a Spanish group', { isbn13: '9788437604947' }, null],
    ['a French 979 group', { isbn13: '9791090636071' }, null],
    ['a Spanish ISBN-10', { isbn10: '843760494X' }, null],
  ])('takes an ISBN only from the English-language groups: %s', async (_name, fields, isbn13) => {
    expect((await setup([found(GOODREADS, fields)]).matcher.match(BOOK)).item.isbn13).toBe(isbn13);
  });

  it('looks past a foreign ISBN to one in an English-language group', async () => {
    const { matcher } = setup([found(AMAZON, { isbn13: '9788437604947', isbn10: '0306406152' }), found(GOODREADS, { isbn13: '9781861972712' })], {
      isbn: [AMAZON, GOODREADS],
    });
    expect((await matcher.match(BOOK)).item.isbn13).toBe('9780306406157');
  });

  it.each(['failed', 'throttled', 'timeout'] as const)('reports a provider that ended as %s', async (outcome) => {
    const status: MetadataSearchEvent = { kind: 'status', status: { provider: AMAZON, outcome } };

    expect(await setup([status]).matcher.match(BOOK)).toMatchObject({ matched: false, failed: true });
    expect(await setup([status, found(GOODREADS)]).matcher.match(BOOK)).toMatchObject({ matched: true, failed: true });
  });

  it('does not report a failed provider once the others gave a cover and an ID', async () => {
    const status: MetadataSearchEvent = { kind: 'status', status: { provider: AMAZON, outcome: 'timeout' } };
    const cover = { coverUrl: 'https://goodreads.test/cover.jpg' };

    expect(await setup([status, found(GOODREADS, { ...cover, isbn13: '9780306406157' })]).matcher.match(BOOK)).toMatchObject({ failed: false });
    expect(await setup([status, found(AUDIBLE, { ...cover, audibleId: 'B0EVERLAST' })]).matcher.match(BOOK)).toMatchObject({ failed: false });
    expect(await setup([status, found(GOODREADS, cover)]).matcher.match(BOOK)).toMatchObject({ matched: true, failed: true });
  });

  it('does not wait for a provider that never answers', async () => {
    vi.useFakeTimers();
    const provider = (key: MetadataProviderKey, search: MetadataProvider['search']): MetadataProvider => ({
      key,
      label: key,
      identifiable: false,
      search,
    });
    const unused = null as never;
    const service = new MetadataFetchService(
      new ProviderRegistry([
        provider(AMAZON, () => new Promise(() => undefined)),
        provider(GOODREADS, () => Promise.resolve([{ provider: GOODREADS, providerId: '1', title: BOOK.title, authors: BOOK.authors }])),
      ]),
      new ProviderThrottleTracker(),
      unused,
      createTestExecutor().executor,
      unused,
    );
    const preferences = new MetadataPreferenceResolver().getDefaultPreferences();

    const match = new AwardMatcherService(service, { getGlobal: () => Promise.resolve(preferences) }).match(BOOK);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(await match).toMatchObject({ matched: true, failed: true });
  });
});
