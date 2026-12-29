import { describe, expect, it } from 'vitest';

import { workKey } from '../pipeline/work-identity';
import { mergeByTitle, orderCandidates, type Candidate } from './candidate-order';
import { AUTHOR, awardYear, storedList } from './testing';

const titles = (candidates: Candidate[]) => candidates.map(({ work }) => work.title);
const counts = ({ wins, nominations, bodies, lists }: Candidate) => [wins.size, nominations.size, bodies.size, lists.size];

describe('orderCandidates', () => {
  it('puts more wins first, then more bodies and list sources, then newer', () => {
    const years = [
      awardYear('hugo', 2020, ['One Win'], ['Two Bodies', 'Old Nominee']),
      awardYear('nebula', 2021, ['Two Wins'], ['Two Bodies']),
      awardYear('clarke', 2019, ['Two Wins'], []),
      awardYear('hugo', 2024, [], ['New Nominee']),
    ];
    expect(titles(orderCandidates(years, [storedList('npr', ['Old Nominee', 'Two Bodies'], 2018)]))).toEqual([
      'Two Wins',
      'One Win',
      'Two Bodies',
      'Old Nominee',
      'New Nominee',
    ]);
  });

  it('makes one entry of a work named in several ways, whatever the order, under a key that stays', () => {
    const years = [awardYear('hugo', 2020, ['The Long Road: A Novel']), awardYear('nebula', 2020, [], ['The Long Road'])];
    const lists = [storedList('guardian', ['Long Road (Unabridged Edition)'])];
    const [candidate, ...rest] = orderCandidates(years, lists);
    expect(rest).toEqual([]);
    expect(counts(candidate)).toEqual([1, 1, 2, 1]);
    expect(candidate.key).toBe(workKey({ title: 'The Long Road', authors: [AUTHOR] }));
    expect(orderCandidates(years.toReversed(), lists)[0].key).toBe(candidate.key);
  });

  it('keeps apart other authors’ books and numbered volumes of one title', () => {
    const other = awardYear('hugo', 2020, ['The Long Road'], [], { authors: ['B Other'] });
    const volumes = awardYear('nebula', 2020, [], ['The Long Road (Book 1)', 'The Long Road (Book 2)']);
    expect(orderCandidates([other, volumes], [])).toHaveLength(3);
  });

  it('counts an award year once, as a win when it is one, and categories of one award as one body', () => {
    const [candidate] = orderCandidates(
      [
        awardYear('audie_sf', 2020, ['The Long Road']),
        awardYear('audie_sf', 2020, [], ['The Long Road']),
        awardYear('audie_fantasy', 2020, [], ['The Long Road']),
      ],
      [storedList('npr', ['The Long Road'], 2020), storedList('npr', ['The Long Road'], 2021)],
    );
    expect(counts(candidate)).toEqual([1, 1, 1, 1]);
  });

  it('leaves out what is not a book to offer', () => {
    const list = storedList('npr', ['The Long Road Box Set', 'Study Guide: The Long Road', 'The Long Road (Dramatized Adaptation)', ' ', 'Kept']);
    expect(titles(orderCandidates([awardYear('hugo', 2020, ['No Author'], [], { authors: [] })], [list]))).toEqual(['Kept']);
  });

  it('takes the first Audible ID any source has', () => {
    const list = storedList('npr', ['The Long Road']);
    list.details = [{ audibleId: 'B000000009' } as never];
    const years = [awardYear('hugo', 2020, ['The Long Road'], [], { audibleId: null })];
    expect(orderCandidates(years, [list])[0].audibleId).toBe('B000000009');
  });
});

describe('mergeByTitle', () => {
  const first = (title: string, series?: string) => ({
    title,
    authors: ['A Writer'],
    series: series ? [{ asin: 'B0SERIES00', name: series, index: '1' }] : [],
  });

  it('brings a first book in for its later volumes, but counts only what names it or its series', () => {
    const candidates = orderCandidates(
      [
        awardYear('hugo', 2020, ['Top', 'Volume Two']),
        awardYear('nebula', 2021, ['Volume Three', 'The Tin Men Trilogy'], ['Top', 'Volume One']),
        awardYear('clarke', 2022, [], ['Unknown']),
      ],
      [storedList('npr', ['Volume Two', 'Tin Men'])],
    );
    const store = ({ work: { title } }: Candidate) =>
      title === 'Unknown' ? null : /^(Volume|T.*Men)/.test(title) ? first('Volume One', 'Tin Men') : first(title);
    const merged = mergeByTitle(candidates, store);
    expect(merged.map(counts)).toEqual([
      [1, 1, 1, 1],
      [1, 1, 2, 0],
    ]);
    expect(
      merged
        .map(({ named }) => named.map(({ title }) => title))
        .find((names) => names.length > 1)!
        .sort(),
    ).toEqual(['The Tin Men Trilogy', 'Tin Men', 'Volume One']);
  });

  it('puts a book that only a later volume brought in after every book with something to say for it', () => {
    const candidates = orderCandidates([awardYear('hugo', 2020, ['Volume Two']), awardYear('nebula', 2021, [], ['Nominee'])], []);
    const merged = mergeByTitle(candidates, ({ work }) => first(work.title === 'Nominee' ? 'Nominee' : 'Volume One'));
    expect(merged.map(counts)).toEqual([
      [0, 1, 1, 0],
      [0, 0, 0, 0],
    ]);
    expect(merged[1].named).toEqual([]);
  });
});
