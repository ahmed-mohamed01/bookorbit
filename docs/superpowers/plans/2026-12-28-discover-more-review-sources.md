# More review sources for book records: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A book's record is written from readers on Goodreads, Hardcover and Reddit and from critics at NPR, Kirkus and Book Marks, as well as from Audible and the Guardian. Then the 10-book trial runs.

**Architecture:** Each new source saves its own answer in the fork's `feel` store. One pure function mixes what is saved into the existing `RecordText`, so the balanced sampling (`sampleReviews`) does not change. The book page's own opinions answer and its AI summary are not touched. A missing source never blocks a record.

**Tech Stack:** NestJS 11, TypeScript, Vitest, Drizzle store (no schema change).

**Spec:** `docs/superpowers/specs/2026-12-27-discover-taste-engine-design.md` (section "Book records"). Hardcover review text is an addition the owner asked about on 28 December ("have we built fetching reviewds from other sources incl hardcover ... otherwise this is not a good test"); the spec lists only Hardcover's moods, tags and rating. The critics follow `docs/superpowers/specs/2026-12-28-discover-critic-sources-design.md`, which the owner brought into this build the same day: "kirkus and other revies need building along side this. rhis belongs in. that work too".

`R/` is `server/src/modules/recommendations/`.

## What each source gives today

| Source                    | Read into records today                                             | After this plan                                                                     |
| ------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Audible                   | reader reviews                                                      | same                                                                                |
| Guardian                  | critic reviews                                                      | same                                                                                |
| NPR                       | no; shown on the book page only                                     | critic write-ups already saved                                                      |
| Hardcover                 | moods, tags, rating                                                 | plus reader reviews                                                                 |
| Goodreads                 | no; the page is downloaded for its work ID and the rest thrown away | reader reviews and genres                                                           |
| Reddit                    | no; only which books were named                                     | the comments that recommend or warn against the book                                |
| Kirkus                    | no                                                                  | star, verdict, closing line, and up to 35% of the review for the AI                 |
| Book Marks                | no                                                                  | overall verdict and up to 6 credited quotes from the outlets it collects            |
| New York Times, AudioFile | no                                                                  | checked in Task 7; quotes may arrive through Book Marks                             |
| Publishers Weekly         | no                                                                  | never fetched: its robots.txt closes the site. Quotes may arrive through Book Marks |

## Facts this plan rests on

- The saved Goodreads page (`R/providers/__fixtures__/goodreads-book-way-of-kings.html`) holds 30 reviews in `__NEXT_DATA__` > `props.pageProps.apolloState`, each with `text` (HTML), `rating` (0 when unrated), `likeCount` and `spoilerStatus`, plus `bookGenres` on the main `Book`.
- Hardcover's own docs (`hardcoverapp/hardcover-docs`, `UserBooks.mdx`, `Getting-Started.mdx`): `user_books` has `book_id`, `has_review`, `review_raw`, `review_has_spoilers`, `sponsored_review`, `privacy_setting_id` (1 = public), `rating`, `likes_count`. Free plan: 5,000 requests a day, 60 a minute; each top-level field costs one. Reviews may not be used by commercial products or public websites, or to train public or commercial models. This is a private server that does neither.
- Not proven: that a normal token may read other readers' `user_books`. Task 2 starts by checking.

## Global Constraints

- Fork-owned files; smallest hooks elsewhere. Record every change in `FORK_MAINTENANCE.md`. No migrations.
- No commit, push, merge or deploy. Staged only, as a piece of its own.
- New hosts: Kirkus and Book Marks only, each behind its own admin switch, off by default. Pages are found through the admin's own SearXNG server and read with `WebPageFetcher`, which obeys robots.txt and names itself. Each site: at most 30 pages a day, 60 seconds apart, one page per book ever. The owner: "keep usage minimal, and if we get blocked we remove it".
- A refusal is never worked around: no other user agent, proxy, cached copy or unblocking service.
- Critic quotes are exact and credited. Cuts show an ellipsis. Whole reviews are never saved.
- Goodreads goes only through `GoodreadsBudget` and `GoodreadsRobots` (150 requests a day, one a minute), and only while `lists.goodreadsEnabled` says yes. A refusal keeps its present pause.
- At most 100 of those 150 a day go to own-book pages: `GOODREADS_REVIEW_PAGES_PER_DAY = 100`.
- Reddit makes no new request and no new AI call.
- Review text is untrusted: plain text only, sent through `promptJson`, never logged.
- Skip reviews marked as spoilers and text inside a Goodreads spoiler tag. Skip reviews under 80 characters and reviews with no rating.
- Favourable is 4 stars and up; critical is below 4.
- The 24,000-character review budget and one AI call per book stay.
- Log format, `sanitizeLogValue()` and test placement as in the repository's `AGENTS.md`.

## Review Focus

1. Hardcover refuses the review query (token without the scope). Expected: moods, tags and rating still save, the record is written from the other sources, one warning is logged.
2. The Goodreads page arrives after the record was written. Expected: the record is rewritten once, not on every build.
3. The Goodreads page has no usable reviews. Expected: it is saved as an empty answer; no rewrite, no second download.
4. One source has far more reviews than the others. Expected: sources take turns, so none crowds out the rest.
5. A Reddit comment names five books. Expected: it is stored for each, labelled as thread talk, and never counted as a review.
6. Kirkus answers 403. Expected: no more requests for 24 hours; after three such pauses in a row the switch turns itself off and the settings page says why. Records keep being written.
7. The search finds a different book with the same title. Expected: rejected and saved as "not reviewed", never shown.

---

### Task 1: Mix the sources into the record's text

**Files:** Create `R/feel/reader-reviews.ts`, `R/feel/reader-reviews.test.ts`. Modify `R/feel/record-text.ts`, `R/pipeline/book-record.ts`, `R/feel/feel-ai.service.ts` and their tests.

**Interfaces, produces:**

```ts
export type RecordSource =
  | "audible"
  | "guardian"
  | "npr"
  | "kirkus"
  | "bookmarks"
  | "hardcover"
  | "goodreads"
  | "reddit";
export interface ReaderReview {
  id: string;
  text: string;
  rating: number;
  likes: number;
}
export interface MoreText {
  /** NPR, Kirkus and Book Marks. */
  critics: GuardianOpinion[];
  hardcover: ReaderReview[];
  goodreads: ReaderReview[];
  /** Reddit comments naming the book. Thread talk, not reviews. */
  threads: string[];
}
export const NO_MORE_TEXT: MoreText;
export const MAX_REVIEWS_PER_SIDE = 15;
export function usableReview(html: string): string | null;
/** Adds the readers to Audible's two lists, sources taking turns, each side cut to 15; adds the other critics after the Guardian's. */
export function withMoreReviews(
  sources: OpinionSources | undefined,
  more: MoreText,
): OpinionSources;
// record-text.ts: recordText(description, sources, more = NO_MORE_TEXT, budget = RECORD_REVIEW_CHARACTERS)
// RecordText gains: threads: string[]; from: RecordSource[]
// BookRecord gains: from?: RecordSource[]
```

- [ ] **Step 1: Failing tests**
  - `usableReview`: strips tags and collapses spaces; removes the text a spoiler tag hides; returns null for 79 characters, text for 80.
  - `withMoreReviews`: 10 helpful Audible, 10 Goodreads at 5 stars and 10 Hardcover at 5 stars give 15 helpful, 5 from each, in the order Audible, Goodreads, Hardcover, Audible...; a 3.5-star review lands in critical; the input object is not changed; undefined sources still give the extra reviews.
  - `recordText`: `from` lists only sources with text in the sample; `reviewsRead` ignores `threads`; with no extra text the result equals today's plus `threads: []`.
  - `FeelAiService.profile`: the user message carries `threads`, capped at 6 comments; the record keeps `from`; reviewsRead 0 with threads present still gives `known: 'blurb'` and empty appeal.
- [ ] **Step 2: Run them, see them fail:** `npx vitest run src/modules/recommendations/feel src/modules/recommendations/pipeline/book-record.test.ts`
- [ ] **Step 3: Implement.** Map each `ReaderReview` to the `AudibleReview` shape (`ratings: { overall: rating, story: null, performance: null }`) before `sampleReviews`; do not edit `sampleReviews`. Add to the system prompt: `threads holds comments from readers' discussions that name this book and maybe others. Use only what they say about this book, and count them as few.`
- [ ] **Step 4: Run them, see them pass. Stage.**

### Task 2: Hardcover readers' reviews

**Files:** Modify `R/feel/hardcover-feel.client.ts`, `R/feel/feel.service.ts` and their tests.

**Interfaces, produces:** `HardcoverFeelAnswer.reviews?: ReaderReview[]` (absent when the query failed), saved by the feel fill under `('feel', 'hardcover-reviews', workKey)`.

- [ ] **Step 1: One live check,** with the Hardcover key already set on the test copy, for one book ID:

```graphql
query DiscoverReaderReviews($id: Int!) {
  liked: user_books(
    where: {
      book_id: { _eq: $id }
      has_review: { _eq: true }
      review_has_spoilers: { _eq: false }
      sponsored_review: { _eq: false }
      privacy_setting_id: { _eq: 1 }
      rating: { _gte: 4 }
    }
    order_by: { likes_count: desc }
    limit: 15
  ) {
    id
    rating
    likes_count
    review_raw
  }
  disliked: user_books(
    where: {
      book_id: { _eq: $id }
      has_review: { _eq: true }
      review_has_spoilers: { _eq: false }
      sponsored_review: { _eq: false }
      privacy_setting_id: { _eq: 1 }
      rating: { _lt: 4 }
    }
    order_by: { likes_count: desc }
    limit: 15
  ) {
    id
    rating
    likes_count
    review_raw
  }
}
```

If it is refused, skip the rest of this task, go on with Task 3 and put the exact refusal in the report. No key on the copy: report it, build against a test double.

- [ ] **Step 2: Failing tests:** reviews of both kinds are returned through `usableReview`; a refused review query still returns moods, tags and rating with `reviews` absent and logs one warning; `withTags = false` makes no review query; a failed query does not wipe reviews saved earlier; an own book's record text includes them.
- [ ] **Step 3: Implement** as a separate `post('discover-reader-reviews', ...)` after the tags request, through the same client, key and spacing. No reader names are read or saved.
- [ ] **Step 4: Run the feel folder, all pass. Stage.**

### Task 3: Goodreads reviews and genres

**Files:** Create `R/providers/goodreads-book-page.ts` (pure parser), `R/providers/goodreads-reviews.service.ts`, tests for both. Modify `R/providers/goodreads-similar.client.ts`, `R/discover.module.ts`, `R/discover-builder.service.ts`, `R/pipeline/own-feel-books.ts`, `R/feel/feel.service.ts`.

**Interfaces, produces:**

```ts
export interface GoodreadsBookPage {
  workId: string | null;
  genres: string[];
  reviews: ReaderReview[];
}
export function parseGoodreadsBookPage(html: string): GoodreadsBookPage;
// GoodreadsSimilarClient: bookPage(bookId: string): Promise<GoodreadsBookPage>; workId() calls it
/** Saves the work ID where the similar-books job looks for it, and the genres and reviews by book ID. */
export function saveBookPage(
  cache: DiscoverCache,
  bookId: string,
  page: GoodreadsBookPage,
): Promise<void>;
export const GOODREADS_REVIEW_PAGES_PER_DAY = 100;
class GoodreadsReviewsService {
  saved(
    bookIds: string[],
  ): Promise<Map<string, Pick<GoodreadsBookPage, "genres" | "reviews">>>;
  /** Starts one background fill of the missing pages, in the order given. `onSaved` runs after each page with reviews. */
  warm(
    books: QueuedFeelBook[],
    onSaved: (book: QueuedFeelBook) => Promise<void>,
  ): void;
}
// QueuedFeelBook gains: goodreadsId?: string; moreText?: true
```

- [ ] **Step 1: Failing tests**
  - Parser, on the saved page: work ID 8134945; genres start `Fantasy`, `Fiction`; no review under 80 characters, with rating 0 or marked as a spoiler; most liked first. A page without `__NEXT_DATA__` still gives the work ID by today's pattern, with no reviews.
  - Client: today's `workId` tests pass unchanged.
  - Similar-books job: one download saves the work ID, genres and reviews; a page the reviews job saved is not downloaded again for its work ID.
  - Reviews job: stops at 100 pages a day; stops when Goodreads is off or refuses; never runs twice at once; saves an empty answer once.
  - `ownFeelBooks` carries `goodreadsId` from the library row.
  - Feel queue: a book with `moreText` whose record's `from` lacks `goodreads` is due as `record`; once `from` has it, it is not. After a page arrives the book is queued once with `moreText`.
  - Goodreads genres join `mergeTags` after Hardcover's tags and before the library's.
- [ ] **Step 2: Run them, see them fail:** `npx vitest run src/modules/recommendations/providers src/modules/recommendations/feel src/modules/recommendations/pipeline src/modules/recommendations/discover-builder.service.test.ts`
- [ ] **Step 3: Implement.** The builder calls `warm` with the reader's own books right after `queueFeel`, liked books first, and does not wait. On every build, own books with saved Goodreads reviews are queued with `moreText`, so a rewrite missed by a race is picked up then.
- [ ] **Step 4: Run them, see them pass. Stage.**

### Task 4: NPR write-ups and Reddit comments

**Files:** Modify `R/feel/feel.service.ts`, `R/threads/reddit-threads.service.ts`, `R/threads/thread-books.ts` and their tests.

**Interfaces:** consumes `NprWriteupsService.forBook(book)`. Produces `ThreadMention.comments?: string[]` and saved rows `('feel', 'thread-words', workKey)` holding `{ comments: { id: string; text: string; score: number }[] }`, best 6 by score.

- [ ] **Step 1: Failing tests:** a saved NPR write-up reaches the record text as a critic, and a failed NPR read gives a record without it; comments that name a book are saved for that book with their scores; a second thread adds to them, the same comment is kept once, 6 at most; a preview's snippet is not saved; a failed save does not fail the thread read; no extra Reddit or AI call is made.
- [ ] **Step 2: Implement.** `extract` already knows which comment IDs name each book: keep their text. `threadConsensus` ignores the new field. Books without an author are not saved.
- [ ] **Step 3: Run** `npx vitest run src/modules/recommendations/threads src/modules/recommendations/feel`**, all pass. Stage.**

### Task 5: Find, fetch and block handling for critic pages

**Files:** Create `R/critics/critic-pages.service.ts`, `R/critics/critic-match.ts` and tests. Modify `R/discover.module.ts`, `R/feel/feel.service.ts`, `R/discover-builder.service.ts`.

**Interfaces, produces:**

```ts
export type CriticSite = "kirkus" | "bookmarks";
export type CriticVerdict = "positive" | "mixed" | "negative" | null;
export interface CriticPage {
  title: string;
  authors: string[];
  isbns: string[];
  verdict: CriticVerdict;
  starred: boolean;
  label: string | null;
  quote: string | null;
  quotes: { outlet: string; text: string }[];
  forAi: string[];
  publishedAt: string | null;
}
export interface CriticSiteConfig {
  site: CriticSite;
  host: string;
  query(title: string, author: string): string;
  isReviewUrl(url: URL): boolean;
  parse(html: string): CriticPage | null;
}
export interface CriticSwitches {
  kirkus: boolean;
  bookmarks: boolean;
  offReason: Partial<Record<CriticSite, "blocked">>;
}
export const CRITIC_PAGES_PER_DAY = 30;
export const CRITIC_SPACING_MS = 60_000;
export const CRITIC_NOT_REVIEWED_MS = 90 * 24 * 60 * 60 * 1000;
export const CRITIC_PAUSE_MS = 24 * 60 * 60 * 1000;
export const CRITIC_PAUSES_BEFORE_OFF = 3;
export function sameCriticBook(
  page: CriticPage,
  book: WorkRef,
  isbns: string[],
): boolean;
class CriticPagesService {
  forBook(book: OpinionBook): Promise<GuardianOpinion[]>; // saved data only
  warm(books: WorkRef[]): void; // background, one fill per site at a time
}
```

- [ ] **Step 1: The finder trial from the design,** by hand on the test copy's search server: 20 of the owner's books per site, at most 20 page reads per site, at the spacing above. Save two pages per site as test fixtures, cut to the parts the parser reads. Goal: at least 15 found and none wrong. Fewer found: tune the query once, then report the number and go on. If a site refuses, stop with that site, leave it out and report it. If the test copy has no search server, report that and build from hand-saved pages only if the owner supplies them.
- [ ] **Step 2: Failing tests**
  - Match: title and an author's surname agree, or an ISBN agrees; same title with another author is rejected; an omnibus or study guide is rejected.
  - One page per book ever; "not reviewed" is asked again only after 90 days; a timeout is not saved as "not reviewed".
  - 31st page of the day is not asked for; two fills never run at once; no search URL or the switch off means no request at all.
  - 403, 429, 451 and a robots.txt refusal pause that site for 24 hours and leave the other running; a success resets the count; the third pause in a row turns the switch off with `offReason: 'blocked'`; it stays off after a restart.
- [ ] **Step 3: Implement.** The builder calls `warm` with the reader's own liked books, then their other own books, then Highly recommended and personal-row picks. Opening a book's details puts that book first in the queue. When a page arrives for an own book, queue it with `moreText`; the check in Task 3 becomes "a saved source with text that `from` lacks", so one arrival causes one rewrite. To keep rewrites few, a book is rewritten at most once a day.
- [ ] **Step 4: Run the new tests and the feel folder, all pass. Stage.**

### Task 6: Read, show and count Kirkus and Book Marks

**Files:** Create `R/critics/kirkus.parser.ts`, `R/critics/bookmarks.parser.ts`, tests, and a fork-owned settings component beside `DiscoverAiSettings.vue`. Modify `packages/types/src/recommendations.ts` (`DiscoverCriticReview.source` gains `"kirkus" | "bookmarks"`, plus optional `starred?: boolean`), `R/opinions/discover-opinions.service.ts`, `client/src/features/recommendations/components/DiscoverOpinions.vue`, `client/src/locales/en.json`.

- [ ] **Step 1: Failing tests**
  - Kirkus parser: star, verdict label, exact closing line, date; `forAi` is whole sentences and at most 35% of the review's characters. An unknown layout gives null, saved as a failure, not as "not reviewed".
  - Book Marks parser: overall verdict and at most 6 quotes, each with its outlet's name. Guardian and NPR quotes are left out when BookOrbit already has that review.
  - Verdicts: Kirkus star or "get it" is positive, "skip it" negative; Book Marks rave or positive is positive, mixed is mixed, pan is negative; the site's own verdict wins over the AI's tone.
  - Book page: a saved page joins the answer as NPR's does, from saved data only. The web app shows the quote in quotation marks, _Kirkus Reviews_ in italics, "(starred review)" where it applies, and the link. A source the client does not know is never labelled as the Guardian.
  - Settings: two admin-only switches, off by default; a reader who is not an admin is refused; "Turned off: the site refused BookOrbit" shows after a block.
- [ ] **Step 2: Implement. Run the recommendations tests on the server and client, all pass. Stage.**

Lectern drops critic sources it does not know (`lib/services/fork/discover_opinions.dart`, `_parse` returns null), so the app keeps working and simply will not show these two until it is taught them.

### Task 7: Check the New York Times and AudioFile

A check with a written answer, no code.

- [ ] New York Times: from its public developer pages, does a book review lookup still exist, does it need a key, does it return review text or only a link, and do its terms allow the text to go to an AI?
- [ ] AudioFile: is there a narration award or label on its audiobook pages at Kirkus's site, and does robots.txt allow reading one page?
- [ ] If a site refuses automated reads, stop there and say so. Put both answers and a recommendation in the report. Neither is built without the owner's word, and a key can only come from the owner.

### Task 8: Report line, notes and checks

- [ ] `formatRecordReport` prints `read from: audible, goodreads, hardcover` under `known`. Test first.
- [ ] `FORK_MAINTENANCE.md`: the new files, the 100 pages a day, Hardcover's non-commercial rule, and that spoiler reviews are skipped.
- [ ] Full AI and recommendations tests, client tests, build typecheck, ESLint, Prettier. Name any failure other than the two known web list tests.
- [ ] Independent review of the piece. Fix what matters. Stage.

### Task 9: The 10-book trial

The owner said "Run the trial", then that without the other sources it "is not a good test". Run it on the test copy after Task 8, under the limits already sent (about 10 books, about 15 AI calls), once the keys it needs are in place.

- [ ] For the 10 books: fetch every source first, including up to 10 pages each from Goodreads, Kirkus and Book Marks (one a minute per site, both critic switches on for the test copy only), then write each record once.
- [ ] For three of the books, also write a record from Audible and the Guardian alone, so the owner can see what the new sources add. These three count toward the 15 calls and are not saved.
- [ ] Report the records, reviews read per source, seconds and tokens per call, failures per source, and how many of the owner's books have a Goodreads ID.

## Not in this plan

- Fetching Publishers Weekly, and code for the New York Times or AudioFile.
- Showing Kirkus and Book Marks in the Lectern app.
- Counting critics in the backing test: that belongs to build step 3.
- The reader's own "My review" text and its off switch.
- Goodreads pages for books the reader has not read. They need step 3's "close to a pass" to choose them.
- Looking up Goodreads IDs the library lacks.
