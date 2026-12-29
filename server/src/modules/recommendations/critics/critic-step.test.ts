import { describe, expect, it } from 'vitest';

import { nextStep, type ReadyBook } from './critic-step';

const NOW = 1_000;
const book = (title: string, guess?: string): ReadyBook => ({
  book: { title, authors: ['A. Writer'], description: null, genres: [], audibleId: null },
  key: title,
  guess,
});
const free = { now: NOW, pageAt: 0, searchAt: 0, searchesClosedUntil: 0, due: Infinity };

describe('nextStep', () => {
  it('takes the first book in line whose next request may go out now', () => {
    const [guess, search] = [book('One', 'https://a.test/one'), book('Two')];
    expect(nextStep([guess, search], free)).toEqual({ kind: 'guess', ready: guess, url: 'https://a.test/one' });
    expect(nextStep([search, guess], free)).toEqual({ kind: 'search', ready: search });
    expect(nextStep([guess, search], { ...free, pageAt: NOW + 1 })).toEqual({ kind: 'search', ready: search });
    expect(nextStep([search, guess], { ...free, searchAt: NOW + 1 })).toMatchObject({ kind: 'guess' });
    expect(nextStep([search, guess], { ...free, searchesClosedUntil: NOW + 1 })).toMatchObject({ kind: 'guess' });
  });

  it('waits for whatever comes first', () => {
    const books = [book('One', 'https://a.test/one'), book('Two')];
    expect(nextStep(books, { ...free, pageAt: NOW + 60, searchAt: NOW + 300 })).toEqual({ kind: 'wait', until: NOW + 60 });
    expect(nextStep(books, { ...free, pageAt: NOW + 60, searchesClosedUntil: NOW + 30 })).toEqual({ kind: 'wait', until: NOW + 30 });
    expect(nextStep([books[1]], { ...free, searchAt: NOW + 300 })).toEqual({ kind: 'wait', until: NOW + 300 });
    expect(nextStep([books[1]], { ...free, searchAt: NOW + 300, due: NOW + 5 })).toEqual({ kind: 'wait', until: NOW + 5 });
  });

  it('ends when only closed searches are left', () => {
    expect(nextStep([book('Two')], { ...free, searchesClosedUntil: NOW + 500 })).toEqual({ kind: 'closed', until: NOW + 500 });
    expect(nextStep([book('Two')], { ...free, searchesClosedUntil: NOW + 500, due: NOW + 100 })).toEqual({ kind: 'closed', until: NOW + 100 });
  });
});
