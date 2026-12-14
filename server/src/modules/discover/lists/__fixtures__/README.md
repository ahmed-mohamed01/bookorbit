# List page fixtures

| File                     | What it is                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `npr-year.json`          | Entries in the shape of one year's NPR Books We Love data file. Source and date not recorded. |
| `guardian-search.json`   | A Guardian Content API search response in its real shape. Source and date not recorded.       |
| `goodreads-choice.html`  | Hand-made markup in the shape of a Goodreads Choice category page. Not a saved page.          |
| `goodreads-shelf.html`   | Hand-made markup in the shape of a Goodreads shelf page. Not a saved page.                    |
| `goodreads-similar.html` | Hand-made markup in the shape of a Goodreads similar-books page. Not a saved page.            |

The Goodreads selectors are therefore tested against their expected shape only. A markup change on Goodreads shows as
"could not be read", which keeps the last saved list. Replace these with trimmed saved pages when Goodreads lists are
next switched on. `providers/__fixtures__` holds saved Goodreads book and similar pages for the similar-votes source.
