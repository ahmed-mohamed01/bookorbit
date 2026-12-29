import { describe, expect, it } from 'vitest';

import { readingRow } from '../tastes/testing';
import type { TasteBook } from '../tastes/taste-books';
import { workKey } from '../pipeline/work-identity';
import { LibraryUnits, mainLanguage, tierOf, type LibraryVolume } from './library-units';
import { AUTHOR } from './testing';

const volume = (title: string, change: Partial<LibraryVolume> = {}): LibraryVolume => ({
  title,
  authors: [AUTHOR],
  seriesName: null,
  seriesIndex: null,
  audibleId: null,
  language: 'en',
  ...change,
});

const opinion = (title: string, verdict: number, seriesName: string | null = null): TasteBook => {
  const work = { title, authors: [AUTHOR] };
  return { ...work, key: workKey(work), seriesName, audibleId: null, verdict, weight: 1, volumes: 1, top: false, row: null };
};

describe('library units', () => {
  it('holds the first two volumes and the last of a series, whatever order they come in', () => {
    const units = new LibraryUnits();
    for (const index of ['0.5', '4', '2', '10', '1', '3']) units.add(volume(`Ash ${index}`, { seriesName: 'Ash', seriesIndex: index }));
    units.add(volume('Alone'));
    units.add(volume('Nobody', { authors: [] }));
    const ranked = units.ranked([]);
    expect(ranked).toHaveLength(2);
    expect(ranked.find(({ key }) => key.startsWith('series'))!.volumes.map(({ title }) => title)).toEqual(['Ash 1', 'Ash 2', 'Ash 0.5']);
  });

  it('puts the liked first, best first, then the read, then the rest, and knows a series under another name', () => {
    const units = new LibraryUnits();
    units.addReader([readingRow('Read', { authors: [AUTHOR], status: 'read' }), readingRow('Waiting', { authors: [AUTHOR], status: 'unread' })], []);
    for (const title of ['Good', 'Best', 'Bad', 'Read']) units.add(volume(title));
    units.add(volume('One', { seriesName: 'The Long Road Series', seriesIndex: '1' }));
    const ranked = units.ranked([opinion('Good', 0.4), opinion('Best', 1), opinion('Bad', -1), opinion('Two', 0.2, 'The Long Road')]);
    expect(ranked.slice(0, 4).map(({ volumes }) => volumes[0].title)).toEqual(['Best', 'Good', 'One', 'Read']);
    expect(ranked.map(tierOf)).toEqual([0, 0, 0, 1, 2, 2]);
  });

  it('takes the language of what the reader opened over that of the library', () => {
    const units = new LibraryUnits();
    units.addReader([readingRow('Read', { authors: [AUTHOR], status: 'read' })], []);
    units.add(volume('Read', { language: 'German' }));
    for (const title of ['A', 'B', 'C']) units.add(volume(title, { language: 'en-US' }));
    expect(mainLanguage(units.ranked([]))).toBe('de');
    expect(mainLanguage(units.ranked([]).filter(({ read }) => !read))).toBe('en');
    expect(mainLanguage([])).toBe('en');
  });
});
