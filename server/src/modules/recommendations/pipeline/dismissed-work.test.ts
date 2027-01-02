import { describe, expect, it } from 'vitest';

import { dismissalFilter } from './dismissed-work';
import { workKey } from './work-identity';

describe('dismissalFilter', () => {
  it('hides the dismissed work in another edition, and nothing else by its author', () => {
    const hidden = dismissalFilter([{ title: 'The Pick', authors: ['A. Writer'] }]);
    expect(hidden({ title: 'The Pick: A Novel', authors: ['A Writer'] })).toBe(true);
    expect(hidden({ title: 'Another Book', authors: ['A. Writer'] })).toBe(false);
    expect(hidden({ title: 'The Pick', authors: ['Someone Else'] })).toBe(false);
  });

  it('hides the rest of a dismissed series by the same author only', () => {
    const hidden = dismissalFilter([{ title: 'Legacy 1', authors: ['A. Writer'], seriesName: 'Legacy' }]);
    expect(hidden({ title: 'Legacy 2', authors: ['A. Writer'], seriesName: 'The Legacy' })).toBe(true);
    expect(hidden({ title: 'Legacy 2', authors: ['Co Author', 'A. Writer'], seriesName: 'Legacy' })).toBe(true);
    expect(hidden({ title: 'Other Legacy', authors: ['Someone Else'], seriesName: 'Legacy' })).toBe(false);
    expect(hidden({ title: 'No series', authors: ['Someone Else'] })).toBe(false);
  });

  it('hides no series by name alone when the dismissal has no author to share', () => {
    const hidden = dismissalFilter([{ title: 'Northwind 1', authors: [], seriesName: 'Northwind' }]);
    expect(hidden({ title: 'Northwind 2', authors: ['Anyone'], seriesName: 'Northwind' })).toBe(false);
    expect(hidden({ title: 'Northwind 2', authors: [], seriesName: 'Northwind' })).toBe(false);
    expect(hidden({ title: 'Northwind 1', authors: [], seriesName: 'Northwind' })).toBe(true);
  });

  it('hides an author-less dismissal by its title key and by the key it was saved under', () => {
    const hidden = dismissalFilter([{ title: 'Saga (Volume 1)', authors: [], workKey: 'a'.repeat(32) }]);
    expect(hidden({ title: 'Saga (Volume 1)', authors: [] })).toBe(true);
    expect(hidden({ title: 'Renamed', authors: [], workKey: 'a'.repeat(32) })).toBe(true);
    expect(hidden({ title: 'Saga (Volume 2)', authors: [], workKey: workKey({ title: 'Saga (Volume 2)', authors: [] }) })).toBe(false);
  });

  // Lectern drops every character that is not a letter or a decimal digit from an author, and keeps numbers in a series name.
  it.each([
    ['a trademark sign in the series', 'Red Rising', 'Red Rising™', 'Pierce Brown', 'Pierce Brown'],
    ['a numero sign in the series', 'Red Rising №', 'Red Rising', 'Pierce Brown', 'Pierce Brown'],
    ['a trademark sign in the author', 'Red Rising', 'Red Rising', 'Pierce Brown', 'Pierce Brown™'],
    ['a Roman numeral character in the author', 'Crown', 'Crown', 'Henry Ⅱ', 'Henry'],
    ['a separate voicing mark in the author', 'Crown', 'Crown', 'か\u3099', 'か'],
  ])('hides the rest of a series as the phone app matches it: %s', (_, series, otherSeries, author, otherAuthor) => {
    for (const [from, to] of [
      [
        { title: 'One', authors: [author], seriesName: series },
        { title: 'Two', authors: [otherAuthor], seriesName: otherSeries },
      ],
      [
        { title: 'Two', authors: [otherAuthor], seriesName: otherSeries },
        { title: 'One', authors: [author], seriesName: series },
      ],
    ]) {
      expect(dismissalFilter([from])(to)).toBe(true);
    }
  });

  it('hides no other author’s series over an odd character', () => {
    const hidden = dismissalFilter([{ title: 'One', authors: ['Henry Ⅱ'], seriesName: 'Crown™' }]);
    expect(hidden({ title: 'Two', authors: ['Someone Else'], seriesName: 'Crown' })).toBe(false);
    expect(hidden({ title: 'Two', authors: ['Henry'], seriesName: 'Other Crown' })).toBe(false);
  });

  it('hides a work with the key of a dismissed one, which is all the phone app compares for a title without letters', () => {
    const dismissed = { title: '???', authors: ['A. Writer'] };
    expect(dismissalFilter([dismissed])({ ...dismissed })).toBe(true);
    expect(dismissalFilter([{ ...dismissed, workKey: 'a'.repeat(32) }])({ title: 'Renamed', authors: ['B'], workKey: 'a'.repeat(32) })).toBe(true);
  });

  it('hides nothing with no dismissals', () => {
    expect(dismissalFilter([])({ title: 'Anything', authors: ['Anyone'], seriesName: 'Any' })).toBe(false);
  });
});
