# Discover: more critic sources

Short design, 28 December 2026. For the BookOrbit server (`server/src/modules/recommendations`). Lines marked **(my call)** are my choices, not the owner's.

## Why

The owner wants critic reviews from Kirkus, Publishers Weekly, the New York Times, AudioFile and Book Marks, as a nice-to-have aid to finding books. Today BookOrbit has two critic sources: Guardian reviews (at most two per book) and NPR staff write-ups.

## What the checks found (28 December 2026)

| Site              | Result                                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kirkus            | Its excerpting page allows exact, credited quotes. Its terms of use list robots and scrapers as not allowed. Its robots.txt lets a general program fetch single review pages, 10 seconds apart, and closes search and the category and starred listings. |
| AudioFile         | Its address now forwards to Kirkus's site (`kirkusreviews.com/discover-audiobooks/`). Not read further.                                                                                                                                                  |
| Publishers Weekly | robots.txt closes the whole site to general programs. Its terms forbid automated scraping and AI use of its content.                                                                                                                                     |
| Book Marks        | robots.txt allows pages, 10 seconds apart, and closes search. It draws on about 185 outlets, among them Kirkus, Publishers Weekly, the New York Times, the Guardian and NPR. The address of a book's page was not confirmed.                             |
| New York Times    | Not checked: its developer pages could not be reached from here. Third-party docs describe a keyed lookup of reviews by ISBN.                                                                                                                            |

Finding a Kirkus review by guessing its address from author and title failed: three of three real books were not found, and a fourth guess opened a different book with the same title.

## Decided with the owner

- Add Kirkus. "Keep usage minimal, and if we get blocked we remove it." It is a nice-to-have.
- BookOrbit is non-commercial and for personal use.

## Goals

1. For a book Discover shows or judges, know whether Kirkus reviewed it, whether the review is starred, and keep a short exact quote and the link.
2. Critic words feed the book record. Critic verdicts feed backing.
3. Every critic source has its own off switch, and a source that gets blocked turns itself off.

## Not goals

- Finding new books from critic sites. Their listing and search pages are closed to programs.
- Fetching Publishers Weekly directly. Its verdict can still arrive through Book Marks.
- Keeping whole reviews.

## What would make it a failure

- BookOrbit keeps asking a site that has refused it.
- A quote shown under the wrong book.
- A quote changed, or the AI's words shown as a critic's.

## Approaches

1. **Guess the address from author and title.** Failed the test, and can land on the wrong book. Rejected.
2. **Download Kirkus's sitemap files** (about 250) to build an index. Allowed, but it is bulk fetching, the opposite of minimal. Rejected.
3. **Find the page through the server's own web search** (the SearXNG server BookOrbit already uses for web lists), fetch that one page, and check it is the right book. Chosen **(my call)**. With no search server set, Kirkus stays off.

## Design

**Finding.** One search per book on the admin's SearXNG server: title, first author, limited to `kirkusreviews.com/book-reviews`. Take the first result that is a single review page. No result is saved as "not reviewed" and asked again after 90 days **(my call)**.

**Fetching.** One page per book, ever. robots.txt is read once a day and obeyed, as for Goodreads. Requests are at least 60 seconds apart, at most 30 a day **(my call)**.

**Right book.** The page is kept only if its title and an author's surname match the book. The books queued for a page carry no ISBN, so a page's ISBNs are saved but not compared. Otherwise it is saved as "not reviewed".

**What is kept.** Starred or not, Kirkus's verdict label, the review's closing line, the review date and the link. For the AI, whole sentences up to 35% of the review, the limit Kirkus sets for publishers **(my call)**. Nothing else of the review is stored.

**When.** Only for books on a reader's personal rows and in Highly recommended, through the existing background review fetch, and when a book's details are opened.

**Blocked.** A refusal (403, 429, 451, or robots.txt closing the page) pauses Kirkus for 24 hours. Three pauses in a row turn the source off and say so in settings. It stays off until an admin turns it on again.

**Settings.** Kirkus appears in Discover's sources, admin only, off until turned on **(my call)**: it is a new outside site, and each server's admin should choose it.

**Showing it.** In a book's critic reviews: the closing line in quotation marks, credited to _Kirkus Reviews_ in italics, with "(starred review)" where it applies, linking to the review. Only exact text is shown as Kirkus's; cuts are marked with an ellipsis. The AI's summary stays labelled as BookOrbit's.

**Counting it.** A star or a "get it" verdict counts as a positive critic, a "skip it" as a negative one **(my call)**. In the taste engine's backing test, all critics together count as one source **(my call)**: Book Marks already contains most of the others, so counting each would let critics alone reach the three-source bar.

## The other four

- **Book Marks:** next, with the same way of finding pages. One page gives verdicts and quotes from many outlets.
- **New York Times:** needs a key from the owner and a check from the server that the lookup still exists.
- **AudioFile:** look at Kirkus's audiobook pages first. If added, it is a narration label on the audiobook, not part of taste or backing **(my call)**.
- **Publishers Weekly:** not fetched.

## Build order

| Step | What                                                      | Done when                                                                              |
| ---- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 0    | Trial by hand: run the finder for 20 of the owner's books | At least 15 found, none matched to the wrong book                                      |
| 1    | Kirkus source, settings switch, block handling, display   | Tests pass from saved pages; the wrong-book case and the blocked case each have a test |
| 2    | Book Marks                                                | Its own short plan                                                                     |

The owner brought this into the review sources build on 28 December ("kirkus and other revies need building along side this"), so Kirkus and Book Marks are now built together, in `docs/superpowers/plans/2026-12-28-discover-more-review-sources.md`. The reader's own books are fetched too, because their records need the text.

## Left to the builder

- Whether the Lectern app shows a critic source it does not know. Check before adding "kirkus" to the API.
- Kirkus's exact verdict labels, read from saved pages.
- The search query wording, tuned in step 0.
