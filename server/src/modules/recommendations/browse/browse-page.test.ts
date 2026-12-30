import { describe, expect, it } from 'vitest';

import { unmatchedItem } from '../awards/award-matcher.service';
import type { BrowseHeaderDraft } from './browse-header';
import { browsePage, inGroup } from './browse-page';
import { normalizeSettings } from './browse-settings';

const book = (title: string, author = 'Author') =>
  unmatchedItem({ title, authors: [author] }, { kind: 'list', listTitle: 'Books', otherListCount: 0 });

const draft = (id: string, source: BrowseHeaderDraft['source'], year: number | null): BrowseHeaderDraft => ({
  id,
  source,
  kind: 'list',
  year,
  title: id,
  items: [book('Other book')],
});

const pinned = [draft('highly_recommended', 'top_picks', null), draft('for-you', 'for_you', null), draft('genre', 'for_you', null)];
const headers = Array.from({ length: 45 }, (_, i) => draft(`npr:${2010 + i}:sff`, 'npr', 2010 + i));
headers[0] = { ...draft('choice:2009', 'goodreads', 2009), items: [book('Píranesi', 'Susánna Clarke'), book('Other book')] };
headers[1] = draft('guardian:2011', 'guardian', 2011);
headers[2] = { ...draft('award:hugo', 'awards', 2012), awardId: 'hugo' };
headers[3] = { ...draft('award:nebula', 'awards', 2013), awardId: 'nebula' };

const input: Parameters<typeof browsePage>[0] = { pinned, headers, settings: normalizeSettings(null), sort: 'newest', q: '', page: 1 };

describe('browsePage', () => {
  it('pages the 45 headers independently of the 3 pinned rows', () => {
    const result = browsePage(input);
    expect(result).not.toHaveProperty('everyone');
    expect(result).toMatchObject({ pinned, page: 1, headerCount: 45, pageCount: 3 });
    expect(result.headers).toHaveLength(20);

    const last = browsePage({ ...input, page: 9 });
    expect(last).toMatchObject({ pinned: [], page: 3, pageCount: 3 });
    expect(last.headers).toHaveLength(5);
  });

  it('filters the shared row independently of the paginated headers and serves it only on page one', () => {
    const [plain, ...personal] = pinned;
    const everyone = { ...plain, items: [book('Piranesi'), book('Other book')] };
    const page = { ...input, pinned: personal, everyone };
    const first = browsePage(page);
    expect(first).toEqual({ ...browsePage(input), pinned: personal, everyone });
    expect(browsePage({ ...page, page: 2 })).not.toHaveProperty('everyone');
    expect(browsePage({ ...page, q: 'piranesi' }).everyone?.items).toEqual([book('Piranesi')]);
    expect(browsePage({ ...page, q: 'no matches' })).not.toHaveProperty('everyone');
    expect(browsePage({ ...page, settings: normalizeSettings({ sourcesOff: ['top_picks'] }) })).not.toHaveProperty('everyone');
  });

  it('filters a source and a single award without changing other sources', () => {
    const settings = normalizeSettings({ sourcesOff: ['guardian', 'top_picks'], awardsOff: ['hugo'], pageSize: 50 });
    const result = browsePage({ ...input, settings });
    expect(result.pinned.map(({ id }) => id)).toEqual(['for-you', 'genre']);
    const ids = result.headers.map(({ id }) => id);
    expect(ids).not.toContain('guardian:2011');
    expect(ids).not.toContain('award:hugo');
    expect(ids).toContain('award:nebula');
  });

  it.each(['piranesi', '  SUSANNA  '])('searches every header by folded title and author for %s', (q) => {
    const result = browsePage({ ...input, q });
    expect(result).toMatchObject({ pinned: [], headerCount: 1, pageCount: 1 });
    expect(result.headers[0].items.map(({ title }) => title)).toEqual(['Píranesi']);
  });

  it('keeps matching pinned items and drops every row for an unmatched query', () => {
    const matching = [{ ...pinned[0], items: [book('Piranesi'), book('Other book')] }, ...pinned.slice(1)];
    expect(browsePage({ ...input, pinned: matching, q: 'piranesi' }).pinned[0].items).toHaveLength(1);
    expect(browsePage({ ...input, page: 9, q: 'no matches' })).toEqual({
      pinned: [],
      headers: [],
      headerCount: 0,
      page: 1,
      pageCount: 0,
    });
  });

  it('returns an empty result when every source is off', () => {
    const settings = normalizeSettings({ sourcesOff: ['for_you', 'top_picks', 'npr', 'goodreads', 'guardian', 'awards'] });
    expect(browsePage({ ...input, settings })).toEqual({ pinned: [], headers: [], headerCount: 0, page: 1, pageCount: 0 });
  });

  it('sorts oldest first without reordering the pinned rows', () => {
    const result = browsePage({ ...input, sort: 'oldest' });
    expect(result.headers[0].year).toBe(2009);
    expect(result.pinned).toEqual(pinned);
  });

  it('puts Collider after the other lists of its year, by the day each came out', () => {
    const dated = (id: string, day: number) => ({ ...draft(id, 'collider', 2026), publishedAt: new Date(Date.UTC(2026, 0, day)) });
    const mixed = [dated('early', 1), dated('late', 9), draft('npr', 'npr', 2026), draft('older', 'npr', 2025)];
    const order = (sort: 'newest' | 'oldest') => browsePage({ ...input, pinned: [], headers: [...mixed], sort }).headers.map(({ id }) => id);
    expect(order('newest')).toEqual(['npr', 'late', 'early', 'older']);
    expect(order('oldest')).toEqual(['older', 'npr', 'early', 'late']);
  });

  it('sorts by the configured source order, then newest within a source', () => {
    const settings = normalizeSettings({ pageSize: 50 });
    const result = browsePage({ ...input, settings, sort: 'source' });
    expect(result.headers[0].id).toBe('npr:2054:sff');
    expect(result.headers.slice(-4).map(({ id }) => id)).toEqual(['choice:2009', 'guardian:2011', 'award:hugo', 'award:nebula']);
  });

  it('goes year by year, taking the sources of each year in turn, with undated lists first', () => {
    const award = (awardId: 'hugo' | 'locus_sf', year: number) => ({ ...draft(`${awardId}:${year}`, 'awards', year), awardId });
    const headers = [
      draft('npr:2026:nonfiction', 'npr', 2026),
      draft('npr:2026:sff', 'npr', 2026),
      draft('npr:2020:sff', 'npr', 2020),
      draft('trending', 'hardcover', null),
      award('locus_sf', 2026),
      award('hugo', 2026),
      award('locus_sf', 2020),
      award('hugo', 2020),
      draft('guardian:2026', 'guardian', 2026),
    ];
    const ids = (sort: 'newest' | 'oldest') => browsePage({ ...input, headers, sort, byYear: true }).headers.map(({ id }) => id);
    const latest = ['npr:2026:nonfiction', 'hugo:2026', 'guardian:2026', 'npr:2026:sff', 'locus_sf:2026'];
    const earlier = ['npr:2020:sff', 'hugo:2020', 'locus_sf:2020'];
    expect(ids('newest')).toEqual(['trending', ...latest, ...earlier]);
    expect(ids('oldest')).toEqual(['trending', ...earlier, ...latest]);
  });

  it('narrows headers to a kind of list and to one award', () => {
    const hugo = { source: 'awards', awardId: 'hugo' } as const;
    expect([inGroup(hugo), inGroup(hugo, 'awards'), inGroup(hugo, 'awards', 'hugo')]).toEqual([true, true, true]);
    expect([inGroup(hugo, 'awards', 'nebula'), inGroup(hugo, 'critics')]).toEqual([false, false]);
    expect([inGroup({ source: 'npr' }, 'critics'), inGroup({ source: 'goodreads' }, 'readers')]).toEqual([true, true]);
  });
});
