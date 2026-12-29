import { describe, expect, it } from 'vitest';

import type { RecordKind } from '../pipeline/book-record';
import { onShelfOf, shelvesOf } from './taste-shelves';

const shelves = (labels: string[], genres: string[] = [], kind: RecordKind = 'fiction') => {
  const half = labels.length >> 1;
  return shelvesOf({ kind, subgenres: labels.slice(0, half), tags: labels.slice(half) }, genres);
};
const books = (...all: ReturnType<typeof shelves>[]) => all.map((own) => ({ shelves: own }));

const epic = shelves(['Epic Fantasy']);
const hard = shelves(['hard sci-fi', 'first contact']);
const spy = shelves(['espionage']);
const literary = shelves(['literary fiction', 'family saga']);
const romance = shelves(['contemporary romance', 'romcom', 'sapphic'], ['LGBTQ+', 'Romance']);
const war = shelves(['war', 'historical fiction']);

describe('shelves', () => {
  it('come from subgenres, tags and genres in any spelling, several at once', () => {
    expect([...shelves(['Post-Apocalyptic', 'dark'], ['Mystery, Thriller & Suspense'])!].sort()).toEqual(['speculative', 'thriller']);
    for (const label of ['Sci-Fi', 'SciFi', 'dystopian', 'LitRPG', 'Science Fiction & Fantasy'])
      expect(shelves([label])).toEqual(new Set(['speculative']));
    expect(shelves(['true crime'], [], 'nonfiction')).toEqual(new Set(['thriller', 'nonfiction']));
  });

  it('are none for a book on no named shelf, and unknown when nothing is said of it', () => {
    expect(literary).toEqual(new Set());
    expect(shelves([])).toBeNull();
    expect(shelves([], [' '])).toBeNull();
    expect(shelves([], [], 'nonfiction')).toEqual(new Set(['nonfiction']));
  });

  it('keep another shelf out of a speculative taste, and call a book on no named shelf unknown', () => {
    const taste = books(epic, hard, epic, shelves(['cosy fantasy', 'slice of life']));
    expect(onShelfOf(taste, spy)).toBe('off');
    expect(onShelfOf(taste, shelves([], [], 'nonfiction'))).toBe('off');
    expect(onShelfOf(taste, shelves(['fantasy romance', 'romantasy']))).toBe('on');
    for (const untold of [null, literary, romance, war]) expect(onShelfOf(taste, untold)).toBe('unknown');
  });

  it('let a thriller into a thriller taste, and either kind into one that is both', () => {
    expect(onShelfOf(books(spy, spy), shelves(['psychological thriller']))).toBe('on');
    expect(onShelfOf(books(spy, spy), epic)).toBe('off');
    const both = shelves(['horror', 'fantasy']);
    expect(onShelfOf(books(both), spy)).toBe('on');
    expect(onShelfOf(books(both), epic)).toBe('on');
    expect(onShelfOf(books(both), war)).toBe('unknown');
  });

  it('are asked for only when three in four of the known books are on them', () => {
    expect(onShelfOf(books(epic, epic, epic, war), romance)).toBe('unknown');
    expect(onShelfOf(books(epic, epic, war), romance)).toBe('on');
    expect(onShelfOf(books(epic, null, null), romance)).toBe('unknown');
    expect(onShelfOf(books(null, null), romance)).toBe('on');
    expect(onShelfOf([], romance)).toBe('on');
  });
});
