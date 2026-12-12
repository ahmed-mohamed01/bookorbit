import { describe, expect, it } from 'vitest';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { inStartedSeries, isShowable, primarySeries } from './pick-filter';
import type { KnownBooks } from './seed-selection';

const title: DiscoverTitle = {
  asin: 'B003P2WO5E',
  title: 'Collected Fictions',
  subtitle: null,
  authors: ['Jorge Luis Borges'],
  language: 'english',
  series: [],
  coverUrl: null,
  year: null,
  description: null,
  adult: false,
  deliveryType: 'SinglePartBook',
  ratingCount: 20,
};
const languages = new Set(['english', 'spanish']);

describe('isShowable', () => {
  it('allows Collected Fictions in a matched language', () => {
    expect(isShowable(title, languages)).toBe(true);
  });

  it.each([
    { adult: true },
    { language: 'german' },
    { language: null },
    { deliveryType: 'Podcast' },
    { deliveryType: 'PodcastEpisode' },
    { title: 'Dune: A Dramatized Adaptation' },
    { title: "The Hitchhiker's Guide to the Galaxy: The Primary Phase (Dramatized)" },
    { title: 'Dramatised: The Primary Phase' },
    { title: 'Dirk Gently: Two BBC Radio full-cast dramas' },
    { title: 'Dirk Gently: The BBC Radio Collection' },
    { title: 'Dirk Gently: A Full-Cast Drama' },
    { title: 'Dirk Gently: A Radio Drama' },
    { title: 'Dune (1 of 2)' },
    { title: 'Dune Box Set' },
    { title: 'Dune Boxed Set' },
    { title: 'Dune Omnibus' },
    { title: 'Dune: The Complete Series' },
    { title: 'Dune Books 1-3' },
    { title: 'Dune Books 1–3' },
  ])('drops %j', (overrides) => {
    expect(isShowable({ ...title, ...overrides }, languages)).toBe(false);
  });

  it.each(['Undramatized Tales', 'The Radio Operator', 'A Family Drama'])('allows %s', (name) => {
    expect(isShowable({ ...title, title: name }, languages)).toBe(true);
  });
});

describe('series filters', () => {
  const cosmere = { asin: 'B006K1Q7PO', name: 'The Cosmere', index: null };
  const mistborn = { asin: 'B006K1Q7DO', name: 'Mistborn', index: '2' };
  const known: KnownBooks = { works: [], series: [{ token: 'mistborn', authorTokens: ['brandonsanderson'] }] };

  it('treats a Cosmere entry without a number as no series and skips it for a numbered series', () => {
    expect(primarySeries({ ...title, series: [cosmere] })).toBeNull();
    expect(primarySeries({ ...title, series: [cosmere, mistborn] })).toBe(mistborn);
  });

  it('sees Mistborn and The Mistborn Saga by one author as the same started series', () => {
    const book = { ...title, authors: ['Brandon Sanderson'], series: [{ ...mistborn, name: 'The Mistborn Saga' }] };
    expect(inStartedSeries(book, known, new Set())).toBe(true);
    expect(inStartedSeries({ ...book, authors: ['Someone Else'] }, known, new Set())).toBe(false);
  });

  it('recognizes a started series by ASIN when its name differs', () => {
    expect(inStartedSeries({ ...title, series: [mistborn] }, known, new Set([mistborn.asin]))).toBe(true);
  });
  it('recognizes an unnumbered Wheel of Time companion with a shared author', () => {
    const wheel = { token: 'wheel of time', authorTokens: ['robertjordan'] };
    const history = { works: [], series: [wheel] };
    const guide = {
      ...title,
      title: "The World of Robert Jordan's The Wheel of Time",
      authors: ['Teresa Patterson', 'Robert Jordan'],
      series: [{ asin: null, name: 'The Wheel of Time', index: null }],
    };
    expect(inStartedSeries(guide, history, new Set())).toBe(true);
    expect(inStartedSeries({ ...guide, authors: ['Teresa Patterson'] }, history, new Set())).toBe(false);
    expect(inStartedSeries({ ...guide, title: 'The Wheel of Times' }, history, new Set())).toBe(false);
    expect(inStartedSeries({ ...guide, title: 'The Cartwheel of Time' }, history, new Set())).toBe(false);
    expect(inStartedSeries({ ...guide, series: [mistborn] }, history, new Set())).toBe(false);
  });

  it.each([
    ['cradle', 'The Cradle Companion'],
    ['void', 'Through the Void'],
    ['cosmere', 'Arcanum Unbounded: The Cosmere Collection'],
  ])('ignores the single-word token %s in an unnumbered title', (token, name) => {
    const history = { works: [], series: [{ token, authorTokens: ['brandonsanderson'] }] };
    expect(inStartedSeries({ ...title, title: name, authors: ['Brandon Sanderson'], series: [cosmere] }, history, new Set())).toBe(false);
  });
});
