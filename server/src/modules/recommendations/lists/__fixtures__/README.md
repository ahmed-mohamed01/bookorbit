# List page fixtures

| File                            | What it is                                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `npr-year.json`                 | Entries in the shape of one year's NPR Books We Love data file. Source and date not recorded.       |
| `guardian-search.json`          | A Guardian Content API search response in its real shape. Source and date not recorded.             |
| `goodreads-choice.html`         | Hand-made markup in the shape of a Goodreads Choice category page. Not a saved page.                |
| `goodreads-shelf.html`          | Hand-made markup in the shape of a Goodreads shelf page. Not a saved page.                          |
| `goodreads-similar.html`        | Hand-made markup in the shape of a Goodreads similar-books page. Not a saved page.                  |
| `goodreads-group.html`          | Synthetic Goodreads group with current, upcoming and bookshelf entries.                             |
| `goodreads-list-book.html`      | Trimmed saved Goodreads page of the lists that hold Anathem (`/list/book/2845024`), 19 Dec 2026.    |
| `goodreads-list-show.html`      | The first six books of a saved Goodreads list page (`/list/show/47731`), 19 Dec 2026.               |
| `hardcover-trending-ids.json`   | Hand-made `books_trending` answer in the shape Hardcover's API docs give. Not a saved response.     |
| `hardcover-trending-books.json` | Hand-made `books` answer for those ids, in id order rather than ranked order. Not a saved response. |

The Goodreads selectors are therefore tested against their expected shape only. A markup change on Goodreads shows as
"could not be read", which keeps the last saved list. Replace these with trimmed saved pages when Goodreads lists are
next switched on. The Choice parser and page names were checked by hand on 2026-12-15 against the live 2011 Fantasy,
2017 History & Biography and 2025 Fantasy pages: each read 20 books with the right winner. Pages were named
`best-<category>-<year>` until 2023 and `readers-favorite-<category>-<year>` from 2024; 2009 and 2010 answer 404.
`providers/__fixtures__` holds saved Goodreads book and similar pages for the similar-votes source.

The Hardcover fixtures follow the field names in Hardcover's API documentation (hardcoverapp/hardcover-docs on GitHub,
read 14 December 2026); they were not checked against a live answer, since that needs an API key. Replace them with
trimmed saved answers once a key is at hand.
