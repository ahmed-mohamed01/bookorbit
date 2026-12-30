import { describe, expect, it } from 'vitest';

import { colliderArticles, colliderPage, isBookList, isColliderUrl } from './collider';

const card = (href: string, title: string) => `<h5 class="display-card-title "><a href="${href}" title="${title}">${title}</a></h5>`;

describe('collider', () => {
  it('takes headlines that count out books', () => {
    for (const title of [
      'The 10 Greatest Fantasy Books of the 21st Century, Ranked',
      '7 Masterpiece Fantasy Book Series, Ranked',
      '6 Sci-Fi Trilogies Where Every Book Is a Masterpiece',
      '5 Best LitRPG Books of All Time, Ranked by Goodreads',
      'The 8 Most Immersive Fantasy Worlds in Books, Ranked',
      '7 Books Like Dune, but Better',
      '10 Horror Novels Better Than Their Movies',
    ])
      expect(isBookList(title), title).toBe(true);
  });

  it('passes over news, essays and lists of films or shows', () => {
    for (const title of [
      '8 Forgotten Movies Based on Books',
      '5 Best Fantasy Shows Adapted From Classic Books',
      '35 Years Later, This Masterful Book Series Still Has the Best Opening',
      'After 10 Years, the Next Book Has a Release Date',
      'The Best Fantasy Book of 2026 Is Here',
      '3 Books To Read Next',
      '10 Greatest Westerns, Ranked',
    ])
      expect(isBookList(title), title).toBe(false);
  });

  it('reads the lists off a page once each, in order, and only from Collider', () => {
    const html = [
      card('/best-books/', '10 Best Books, Ranked'),
      card('/book-news/', 'A Book Gets a Date'),
      card('/best-books/', '10 Best Books, Ranked'),
      card('https://elsewhere.example/list/', '9 Best Books, Ranked'),
      card('http://[bad', '9 Best Books, Ranked'),
      card('/more-books/', '7 Books &amp; Series, Ranked'),
    ].join('');
    expect(colliderArticles(html)).toEqual([
      { url: 'https://collider.com/best-books/', title: '10 Best Books, Ranked' },
      { url: 'https://collider.com/more-books/', title: '7 Books & Series, Ranked' },
    ]);
  });

  it('tells a page with no lists from one it cannot read', () => {
    expect(colliderArticles(card('/book-news/', 'A Book Gets a Date'))).toEqual([]);
    expect(colliderArticles('<h1>New look</h1>')).toBeNull();
  });

  it('names its pages and addresses', () => {
    expect([colliderPage(1), colliderPage(3)]).toEqual(['https://collider.com/tag/books/', 'https://collider.com/tag/books/3/']);
    expect(['https://www.collider.com/a/', 'https://notcollider.com/a/', 'nonsense'].map(isColliderUrl)).toEqual([true, false, false]);
  });
});
