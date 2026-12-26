import { describe, expect, it } from 'vitest';

import { unmatchedAwardItem } from './award-matcher.service';
import { withEarlierDetails } from './award-year';

const book = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' as const };
const GOOGLE = 'https://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1';
const earlier = { ...unmatchedAwardItem(book), coverUrl: GOOGLE };

describe('withEarlierDetails', () => {
  it('does not bring back a Google Books cover that was never judged', () => {
    expect(withEarlierDetails(unmatchedAwardItem(book), earlier).coverUrl).toBeNull();
  });

  it('brings back a Google Books cover that was judged real', () => {
    expect(withEarlierDetails(unmatchedAwardItem(book), earlier, true).coverUrl).toBe(GOOGLE);
  });

  it('brings back any other cover, and prefers a new one', () => {
    const other = { ...earlier, coverUrl: 'https://covers.test/a.jpg' };
    expect(withEarlierDetails(unmatchedAwardItem(book), other).coverUrl).toBe(other.coverUrl);
    expect(withEarlierDetails({ ...unmatchedAwardItem(book), coverUrl: 'https://covers.test/b.jpg' }, earlier).coverUrl).toBe(
      'https://covers.test/b.jpg',
    );
  });
});
