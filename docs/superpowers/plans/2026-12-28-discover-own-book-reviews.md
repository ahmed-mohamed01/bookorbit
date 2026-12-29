# Discover Own-Book Reviews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before the AI writes a record for one of the reader's own books, the server has fetched that book's reviews and passes the library's own blurb, so own-book records rest on what readers said.

**Architecture:** The builder already queues the reader's own books for a feel profile. It now marks them as the reader's own, puts liked ones first, and attaches the library's blurb and genres from the reading rows. Own books go to the front of the feel queue. Just before the AI reads an own book, the feel fill asks the opinions service to fetch that book's review sources when they are missing or stale, within a daily limit of its own. No new queue, table or job.

**Tech Stack:** TypeScript, NestJS 11, Drizzle on Postgres, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-discover-taste-engine-design.md`, section 1 ("fill order: the reader's own books first"). This closes a gap found while building plan 1 (`2026-12-27-discover-book-records.md`).

**Where:** the BookOrbit repo, on top of plan 1's work (branch `claude/discover-book-records-6c7690`, or `monitored` once that is merged). `R/` means `server/src/modules/recommendations/`.

## Why

Found on 28 December on a local test copy: of one reader's 371 books, 302 have an Audible ID, 33 have saved reviews and 119 have a profile the AI has read. Two causes, both checked in the code:

- `R/opinions/opinion-warm.service.ts` fetches reviews only for books on saved Discover pages and Highly recommended books.
- `queueFeel` in `R/discover-builder.service.ts` gives an own book a blurb only when it is a matched starting book. Anchors and pool members carry none.

Plan 2 builds tastes from own-book records, so this lands before plan 2.

## Approach, and the two not taken

- **Chosen: fetch just before the AI reads.** The fetch and the read happen in one fill, so no job has to wait on another, and a book is never read before its reviews were asked for.
- **Not taken: add own books to the opinions warm-up.** It has the limits already, but it plans from saved pages and knows no reader's library, and the feel queue would have to hold each own book until the other job had asked. Nothing saved today says "asked and failed", so a book whose first fetch failed would wait for ever.
- **Not taken: read from the blurb when the fetch fails.** It spends an AI call on a record the owner has said is not enough, then a second call a week later.

## Global Constraints

- `R/` and `server/src/scripts/` are fork-owned. This plan edits no upstream-owned file. It imports `stripHtml` from `server/src/modules/metadata-fetch/providers/provider-utils.ts` without changing it.
- No schema change, no migration, no new host. Reviews come from Audible and the Guardian, which the server already asks.
- Ranking must not change. Nothing here feeds a score.
- The Guardian key allows 500 searches a day and the owner wants them used ("use 500 if 500 is offered", 28 December). Each fetch is one Guardian search. The opinions warm-up may use 150 (`WARM_GUARDIAN_DAILY_CAP`); own-book fetches get `OWN_SOURCES_DAILY_CAP = 300` a day, counted before each ask. The last 50 cover the daily list refresh (up to 10 searches) and book pages readers open, which nothing counts; a refused request pauses critics for everyone for an hour.
- The 500 is from the code's own comment and a post on the Guardian's API forum, not from the Guardian's limits page, which could not be opened. The Guardian says each response's headers carry the key's own daily limit. If the owner's key shows another number, `OWN_SOURCES_DAILY_CAP` is that number less 200.
- The Guardian key is what bounds own-book fetches. The daily AI limit becomes a setting on the AI page (`serverCallsPerDay` on the `discover-opinions` feature, default 2,000, up from a fixed 300) and the feel job fills books back to back (the owner, 28 December: "Yes, do all three", then "this is not hardcoded, but modifiable in AI section, right?"). That is a change of its own that lands before this plan, so the AI limit no longer holds own books back.
- A fetch that fails, or is refused by the daily limit, never fails a fill, never replaces a saved profile or record, and never leads to a blurb-only AI read. The book waits.
- After a fetch fails, own-book fetches rest for an hour (`OWN_SOURCES_REST_MS`, kept in memory, the length of the Guardian client's own pause). Without it a refused key would cost a failed try a minute until the day's 300 were gone.
- No fetch while the AI is off. When the AI is on and today's AI calls are spent, an own book's reviews are still fetched: they are saved and read the next day without a second fetch.
- Only the reader's own books trigger a fetch from the feel fill. Picks keep getting theirs from the opinions warm-up.
- The fetch makes no AI call: it is `DiscoverOpinionsService.warm(book, false)`, as the warm-up calls it for a book that needs sources only.
- All queries filter by the user id they are given. The reading query gains no new unscoped join.
- Logs use `[event] [phase] key=value - message` and `sanitizeLogValue()`. No title, review text or blurb text in the new log lines.
- Tests are Vitest, `<name>.test.ts` beside the source. Run one file with `cd server && npx vitest run <path from server/>`.
- Commits: only when the owner has asked for commits in the executing session. Then one per task, worded per `docs/COMMIT_GUIDELINES.md`, with no `Co-authored-by` line and no em dashes. Otherwise stage each task once its review passes.

## Not in this plan

- Reviews for picks that are on no Discover page. Plan 3 does that for candidates near a pass.
- Reviews from Goodreads for books Audible does not have. Still owed, as plan 1 lists.
- Which book stands for a series. The pool keeps one book per series, the newest that agrees with the series verdict; a first book usually has broader reviews. Plan 2 decides.
- A reserve so record refills and own books cannot spend the whole daily AI allowance. The owner chose speed instead ("i need efficiency and speed", 28 December) and the allowance is now 2,000 a day, so no reserve is built.
- An opinions entry saved while the Guardian is paused lands where the feel fill does not read it. This plan makes such a book wait; it does not change where the opinions service saves.

## Review Focus

1. **The fetch fails, or returns without saving** (Audible down, the Guardian paused). Expected: the AI is not called, the book keeps whatever it had, one warning is logged, no other own book is fetched for an hour, and the book is tried again on a later build. Pinned in Task 4.
2. **Today's 300 fetches are spent.** Expected: no fetch, no AI call, and own books keep their place in the queue until the next day, while picks are still handed out. Pinned in Task 4.
3. **The fetch lands and finds nothing** (no Audible match, no critics). Expected: the AI reads from the blurb once; plan 1's rules then keep it from being read again until reviews appear. Pinned in Task 4.
4. **A pick is filled, or the AI is off.** Expected: no fetch. Pinned in Task 4.
5. **An own book with no library row, or a blurb full of markup.** Expected: queued as the reader's own with a clean or null blurb, no error. Pinned in Task 2.

---

### Task 1: Read the library's blurb and genres with the reading rows

**Files:**

- Modify: `R/pipeline/seed-selection.ts` (the `ReadingRow` type), `R/discover-reading.repository.ts`
- Test: `R/discover-reading.repository.test.ts`

**Interfaces:**

- Consumes: `bookMetadata.description` (`text`, nullable), `genres` and `bookGenres` from `server/src/db/schema` (`book_genres (book_id, genre_id)`, `genres (id, name)`).
- Produces, added to `ReadingRow`:

```ts
/** The library's own blurb, as stored: may hold markup. */
description?: string | null;
/** The library's genre names for the book, by name. */
genres?: string[];
```

In `readingRows`, select `${bookMetadata.description} as "description"` and an `array(select ${genres.name} ... where ${bookGenres.bookId} = ${books.id} order by ${genres.name}) as "genres"`, written like the existing `"authors"` subselect. No new parameter is bound.

- [ ] **Step 1: Write the failing tests** in the file's existing style

```ts
it("preserves the library blurb and genres", () => {
  const mapped = mapReadingRow({
    ...projection,
    description: "<p>A farmer cultivates.</p>",
    genres: ["Fantasy", "Humour"],
  });
  expect(mapped.description).toBe("<p>A farmer cultivates.</p>");
  expect(mapped.genres).toEqual(["Fantasy", "Humour"]);
});
```

And in the `DiscoverReadingRepository` block, beside the test that pins the query's user ids: the SQL text of `readingRows` contains `as "description"` and `as "genres"`, and the count of bound user ids is the same as before this task. `projection` is the file's base row; define it if the file has none.

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/discover-reading.repository.test.ts`
Expected: FAIL, the two new tests.

- [ ] **Step 3: Implement** the type and the two selected columns.

- [ ] **Step 4: Run to see the file pass.**

- [ ] **Step 5: Commit or stage.**

---

### Task 2: Queue own books as the reader's own, liked first, with the library blurb

**Files:**

- Create: `R/pipeline/own-feel-books.ts`
- Modify: `R/feel/feel.service.ts` (the `QueuedFeelBook` type only), `R/discover-builder.service.ts` (`queueFeel` and its one call site)
- Test: `R/pipeline/own-feel-books.test.ts`, `R/discover-builder.service.test.ts`

**Interfaces:**

- Consumes: `ReadingRow.description`, `ReadingRow.genres` (Task 1); `AnchorWork` (`weight`, signed); `PoolMember` (`verdict`, signed); `workKey`, `WorkRef`; `DiscoverTitle` (`asin`, `description`, `genres: string[][]`); `normalizeDiscoverAsin`; `stripHtml(html: string): string`.
- Produces:

```ts
// feel.service.ts
export interface QueuedFeelBook extends FeelBook {
  audibleId: string | null;
  /** One of a reader's own books: it goes first, and its reviews are fetched before the AI reads it. */
  own?: true;
}

// own-feel-books.ts
type OwnWork = WorkRef & { audibleId: string | null };
export const MAX_OWN_DESCRIPTION = 6_000;
/** The library blurb without markup, trimmed, cut to 6,000 characters; null when nothing is left. */
export function libraryBlurb(
  description: string | null | undefined,
): string | null;
/** Anchors then pool members the reader liked, then the rest of each, every group in its given order. */
export function likedFirst(
  anchors: AnchorWork[],
  pool: PoolMember[],
): OwnWork[];
/**
 * The reader's own books for the feel queue, in the order given. The seed match wins for blurb, genres and
 * Audible ID; the library row fills what the match lacks.
 */
export function ownFeelBooks(
  works: OwnWork[],
  rows: ReadingRow[],
  matches: Map<string, DiscoverTitle>,
): QueuedFeelBook[];
```

Rules. Liked means `weight > 0` for an anchor and `verdict > 0` for a pool member. Every result of `ownFeelBooks` has `own: true`. `description` is `match?.description ?? libraryBlurb(row?.description)`. `genres` is `match.genres.flat()` when the match has any, else `row?.genres ?? []`. `audibleId` is `normalizeDiscoverAsin(match?.asin) ?? normalizeDiscoverAsin(work.audibleId)`, as today. The row is found by `workKey`; when several rows share a key, the first with a description wins.

In the builder, `queueFeel` takes the taste rows as a new second parameter and builds `own` with `ownFeelBooks([...works, ...lists.map(({ seed }) => seed)], rows, matches)`. The call site becomes `this.queueFeel(likedFirst(anchors, pool), tasteRows, lists, picks)`. The picks half of `queueFeel` is unchanged and sets no `own`.

- [ ] **Step 1: Write the failing tests**

```ts
const work = (title: string, audibleId: string | null = null) => ({
  title,
  authors: ["A. Writer"],
  audibleId,
});
const row = (title: string, over: Partial<ReadingRow> = {}): ReadingRow => ({
  ...baseRow,
  title,
  authors: ["A. Writer"],
  ...over,
});

it("removes markup from the library blurb and gives null for an empty one", () => {
  expect(libraryBlurb("<p>A farmer <b>cultivates</b>.</p>")).toBe(
    "A farmer cultivates.",
  );
  expect(libraryBlurb("<p> </p>")).toBeNull();
  expect(libraryBlurb(null)).toBeNull();
  expect(libraryBlurb("x".repeat(9_000))).toHaveLength(6_000);
});
it("puts liked anchors and pool members before the rest", () => {
  const anchors = [
    { ...baseAnchor, title: "A", weight: 0.9 },
    { ...baseAnchor, title: "B", weight: -0.6 },
  ];
  const pool = [
    { ...baseMember, title: "C", verdict: 0.8 },
    { ...baseMember, title: "D", verdict: -0.8 },
  ];
  expect(likedFirst(anchors, pool).map(({ title }) => title)).toEqual([
    "A",
    "C",
    "B",
    "D",
  ]);
});
it("marks every book as the reader’s own and fills the blurb and genres from the library", () => {
  const [queued] = ownFeelBooks(
    [work("Beware of Chicken", "B09XYZ1234")],
    [
      row("Beware of Chicken", {
        description: "<p>A farmer.</p>",
        genres: ["Fantasy"],
      }),
    ],
    new Map(),
  );
  expect(queued).toEqual({
    title: "Beware of Chicken",
    authors: ["A. Writer"],
    description: "A farmer.",
    genres: ["Fantasy"],
    audibleId: "B09XYZ1234",
    own: true,
  });
});
it("lets the seed match win over the library row", () => {
  const match = {
    ...baseTitle,
    asin: "B0MATCH123",
    description: "From Audible.",
    genres: [["Sci-Fi"]],
  };
  const [queued] = ownFeelBooks(
    [work("Dune", "B0LIBRARY1")],
    [row("Dune", { description: "From the library.", genres: ["Classics"] })],
    new Map([[workKey(work("Dune")), match]]),
  );
  expect(queued).toMatchObject({
    description: "From Audible.",
    genres: ["Sci-Fi"],
    audibleId: "B0MATCH123",
    own: true,
  });
});
it("queues a liked work with no library row with a null blurb", () => {
  expect(ownFeelBooks([work("Not Owned")], [], new Map())).toEqual([
    {
      title: "Not Owned",
      authors: ["A. Writer"],
      description: null,
      genres: [],
      audibleId: null,
      own: true,
    },
  ]);
});
```

`baseRow`, `baseTitle`, `baseAnchor` and `baseMember` are a full `ReadingRow`, `DiscoverTitle`, `AnchorWork` and `PoolMember` with null or empty fields; define them in the test file.

In `discover-builder.service.test.ts`, one new test built like `'reads and queues an unmatched list pick by work identity with no Audible ID'`: a reader with one finished, four-star book whose row has `description: 'Library blurb.'`, and a builder constructed with `feelMocks()`. Assert `feel.queue` was called once, that its argument contains `expect.objectContaining({ title: <the book>, description: 'Library blurb.', own: true })`, and that no queued book whose title is absent from the reading rows has an `own` key.

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/own-feel-books.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement** `own-feel-books.ts`, the `own` field, and the `queueFeel` change.

- [ ] **Step 4: Run both test files**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/own-feel-books.test.ts src/modules/recommendations/discover-builder.service.test.ts`
Expected: PASS, with every existing builder test untouched.

- [ ] **Step 5: Commit or stage.**

---

### Task 3: Own books go first in the feel queue

**Files:**

- Modify: `R/feel/feel.service.ts` (`queue`)
- Test: `R/feel/feel.service.test.ts`

**Interfaces:**

- Consumes: `QueuedFeelBook.own` (Task 2).
- Produces: no new export. In `queue`, a due book with `own` goes into a third list, `ownDue`, whatever it is due for, and the saved queue becomes `[...ownDue, ...otherDue, ...recordOnly, ...previous]`. Each list keeps the order it was given. The count returned and the duplicate rule (first one wins) are unchanged.

- [ ] **Step 1: Write the failing test**, beside `'queues new profiles before books due only for a record'` and with its fixtures

```ts
it("queues the reader’s own books before every other book, whatever they are due for", async () => {
  const pick = { ...book, title: "A New Pick" };
  const ownRecordOnly = { ...book, title: "Read Long Ago", own: true as const };
  const { feel, store } = service(undefined, { aiOn: true });
  store.set(`feel:v1:${workKey(ownRecordOnly)}`, {
    profile: aiProfile,
    savedAt: NOW,
    hardcoverAsked: true,
    rating: null,
  });
  expect(await feel.queue([pick, ownRecordOnly])).toBe(2);
  expect(
    (store.get("feel:queue:next") as { title: string }[]).map(
      ({ title }) => title,
    ),
  ).toEqual(["Read Long Ago", "A New Pick"]);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `cd server && npx vitest run src/modules/recommendations/feel/feel.service.test.ts`
Expected: FAIL, the order is `['A New Pick', 'Read Long Ago']`.

- [ ] **Step 3: Implement** the third list.

- [ ] **Step 4: Run to see the file pass**, the existing order test included.

- [ ] **Step 5: Commit or stage.**

---

### Task 4: Fetch an own book's reviews before the AI reads it

**Files:**

- Modify: `R/feel/feel.service.ts`, `R/feel/feel-ai.service.ts` (export `utcDay` only)
- Test: `R/feel/feel.service.test.ts`

**Interfaces:**

- Consumes: `QueuedFeelBook.own`; `DiscoverOpinionsService.savedState(books: OpinionBook[], now?: number): Promise<Map<string, OpinionSavedState>>` (keyed by `opinionKey`; `sourcesDue: boolean`); `DiscoverOpinionsService.warm(book: OpinionBook, withSummary: boolean): Promise<OpinionWarmResult>`; `DiscoverOpinionsService.savedSources(book)`; `opinionBook`, `opinionKey`; `utcDay(now: number): string`.
- Produces:

```ts
/** Review fetches the feel fill may make a day for readers' own books: the Guardian key's 500, less the warm-up's 150 and 50 left for lists and readers. */
export const OWN_SOURCES_DAILY_CAP = 300;
/** How long own-book fetches rest after one fails: the Guardian client's own pause after a refused request. */
export const OWN_SOURCES_REST_MS = 60 * 60_000;

/** Makes sure an own book's review sources are saved: 'wait' when they could not be fetched now. Never throws. */
private async ownSources(book: QueuedFeelBook, now: number): Promise<'ready' | 'wait'>;
/** Whether an own-book fetch may be made now: not resting, and today's are not all spent. A failed read says no. */
private async ownSourcesLeft(now: number): Promise<boolean>;
```

The rest is one private field, `ownSourcesRestUntil = 0`, in memory as `AI_REST_MS` is kept. A restart forgets it, which costs one more failed try.

The count is saved with `cache.set('feel', 'own-sources', utcDay(now), { asked })`. `fill` is called from one place, under the feel turn lease, so reading then writing the count is safe.

Rules:

- `readWithAi` calls `ownSources` when `choice` is set and `book.own` is true, before it calls `this.text(book)`. On `'wait'` it returns `{ kind: 'cap' }`, so plan 1's rules for a spent allowance apply as they are: a book the AI never read is saved with `aiPending: 'cap'` beside its Hardcover answer, and a book the AI has read keeps its entry untouched.
- `ownSources` builds its reference with `opinionBook({ title: book.title, authors: book.authors, audibleId: book.audibleId })`, the same call `text()` makes.
- It returns `'ready'` without asking when `savedState([reference])` has an entry for the key with `sourcesDue` false.
- Otherwise: `'wait'`, with no ask and no count, while `now < ownSourcesRestUntil` or the count is at the cap. Else it writes the count plus one, calls `warm(reference, false)`, and returns `'ready'` only if `savedSources(reference)` is then defined. A throw from `savedState`, `warm` or `savedSources`, or sources still undefined, gives `'wait'`, sets `ownSourcesRestUntil = now + OWN_SOURCES_REST_MS` and writes one `logFailure('discover.feel_sources', ...)` line carrying the work key.
- `ownSourcesLeft` is false while resting or when today's fetches are spent.
- `next` reads `sourcesLeft` once through `ownSourcesLeft`. While it is false, an own book that `isDue` calls due is held: not handed out and not dropped. `next` saves the held books, in their order, ahead of what follows the book it hands out, and saves them alone when it hands out nothing. A book that is not due is dropped as it is today. Picks keep their turns.
- Why held and not skipped: `next` drops every book it passes over, and a dropped book comes back only when its reader's page is rebuilt, which can be 7 days. A held book goes on when the hour ends or the next day starts.
- `queue` and `isDue` do not change in this task.
- The test helper `service(...)` gains three options: `sourcesDue = false`, `warmFails = false` and `asked = 0` (today's count, written into the store). It fakes `opinions.savedState` and `opinions.warm` from them and returns `opinions`. Its `savedSources` fake returns `undefined` while `sourcesDue` is true and `warm` has not succeeded, and the `sources` option otherwise.

- [ ] **Step 1: Write the failing tests**

```ts
const own = { ...book, own: true as const };
const reviewed: OpinionSources = {
  audible: {
    rating: null,
    helpful: [review("h1")],
    critical: [review("c1")],
    reviews: [],
  },
  critics: [],
};
const nothingFound: OpinionSources = { audible: null, critics: [] };
const count = (store: Map<string, unknown>) =>
  (
    store.get(`feel:own-sources:${utcDay(Date.now())}`) as
      { asked: number } | undefined
  )?.asked ?? 0;

it("fetches an own book’s reviews before the AI reads it", async () => {
  const { feel, ai, opinions, store } = service(undefined, {
    aiOn: true,
    sourcesDue: true,
    sources: reviewed,
    record,
  });
  await feel.fill(own, true);
  expect(opinions.warm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: own.title }),
    false,
  );
  expect(opinions.warm.mock.invocationCallOrder[0]).toBeLessThan(
    ai.profile.mock.invocationCallOrder[0],
  );
  expect(ai.profile.mock.calls[0][1]).toMatchObject({
    helpful: [expect.stringContaining("h1")],
  });
  expect(count(store)).toBe(1);
});
it("does not fetch when the sources are saved and fresh", async () => {
  const { feel, ai, opinions, store } = service(undefined, {
    aiOn: true,
    sources: reviewed,
    record,
  });
  await feel.fill(own, true);
  expect(opinions.warm).not.toHaveBeenCalled();
  expect(ai.profile).toHaveBeenCalledTimes(1);
  expect(count(store)).toBe(0);
});
it("does not fetch for a pick", async () => {
  const { feel, opinions } = service(undefined, {
    aiOn: true,
    sourcesDue: true,
    record,
  });
  await feel.fill(book, true);
  expect(opinions.savedState).not.toHaveBeenCalled();
  expect(opinions.warm).not.toHaveBeenCalled();
});
it("does not fetch while the AI is off", async () => {
  const { feel, opinions } = service(undefined, {
    aiOn: false,
    sourcesDue: true,
  });
  await feel.fill(own, true);
  expect(opinions.warm).not.toHaveBeenCalled();
});
it("leaves the book waiting when the fetch fails, without asking the AI", async () => {
  const { feel, ai, store } = service(undefined, {
    aiOn: true,
    sourcesDue: true,
    warmFails: true,
  });
  const filled = await feel.fill(own, true);
  expect(ai.profile).not.toHaveBeenCalled();
  expect(filled).toMatchObject({
    aiCalled: false,
    aiPending: "cap",
    hardcoverAsked: true,
  });
  expect(store.get(profileKey)).toMatchObject({
    aiPending: "cap",
    rating: { rating: 4.4, count: 900 },
  });
  expect(count(store)).toBe(1);
});
it("leaves the book waiting when the fetch saves nothing", async () => {
  const { feel, ai } = service(undefined, {
    aiOn: true,
    sourcesDue: true,
    sources: undefined,
  });
  expect((await feel.fill(own, true)).aiPending).toBe("cap");
  expect(ai.profile).not.toHaveBeenCalled();
});
it("rests an hour after a failed fetch, then asks again", async () => {
  vi.useFakeTimers();
  // Noon, so the hour's rest cannot cross into the next day's count.
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
  try {
    const another = { ...own, title: "Another Own Book" };
    const { feel, opinions, store } = service(undefined, {
      aiOn: true,
      sourcesDue: true,
      warmFails: true,
    });
    await feel.fill(own, true);
    await feel.fill(another, true);
    expect(opinions.warm).toHaveBeenCalledTimes(1);
    expect(count(store)).toBe(1);

    vi.advanceTimersByTime(OWN_SOURCES_REST_MS);
    await feel.fill(another, true);
    expect(opinions.warm).toHaveBeenCalledTimes(2);
    expect(count(store)).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});
it("holds a waiting own book in the queue while fetches rest, and hands it out after", async () => {
  vi.useFakeTimers();
  try {
    const waiting = {
      profile: null,
      savedAt: Date.now(),
      hardcoverAsked: true,
      rating: null,
      aiPending: "cap" as const,
    };
    const another = { ...own, title: "Another Own Book" };
    const { feel, store } = service(undefined, {
      aiOn: true,
      sourcesDue: true,
      warmFails: true,
    });
    await feel.fill(another, true);
    store.set(profileKey, waiting);
    store.set("feel:queue:next", [own]);
    await expect(feel.next()).resolves.toBeNull();
    expect(store.get("feel:queue:next")).toEqual([own]);

    vi.advanceTimersByTime(OWN_SOURCES_REST_MS);
    expect((await feel.next())?.book.title).toBe(own.title);
  } finally {
    vi.useRealTimers();
  }
});
it("holds a new own book once today’s fetches are spent", async () => {
  const { feel, store } = service(undefined, {
    aiOn: true,
    asked: OWN_SOURCES_DAILY_CAP,
  });
  store.set("feel:queue:next", [own]);
  await expect(feel.next()).resolves.toBeNull();
  expect(store.get("feel:queue:next")).toEqual([own]);
});
it("stops fetching at the daily limit", async () => {
  const { feel, ai, opinions, store } = service(undefined, {
    aiOn: true,
    sourcesDue: true,
    sources: reviewed,
    asked: OWN_SOURCES_DAILY_CAP,
  });
  expect((await feel.fill(own, true)).aiPending).toBe("cap");
  expect(opinions.warm).not.toHaveBeenCalled();
  expect(ai.profile).not.toHaveBeenCalled();
  expect(count(store)).toBe(OWN_SOURCES_DAILY_CAP);
});
it("keeps a profile and record the AI has read when the fetch is refused", async () => {
  const saved = {
    profile: aiProfile,
    savedAt: NOW - 8 * DAY,
    hardcoverAsked: true,
    rating: null,
    record: { ...record, known: "blurb" as const, reviewsRead: 0 },
    recordAt: NOW - 8 * DAY,
  };
  const { feel, ai, store } = service(saved, {
    aiOn: true,
    sourcesDue: true,
    asked: OWN_SOURCES_DAILY_CAP,
  });
  await feel.fill(own, true);
  expect(ai.profile).not.toHaveBeenCalled();
  expect(store.get(profileKey)).toMatchObject({
    profile: aiProfile,
    record: { known: "blurb" },
  });
  expect(store.get(profileKey)).not.toHaveProperty("aiPending");
});
it("reads from the blurb once when the fetch finds nothing", async () => {
  const { feel, ai, store } = service(undefined, {
    aiOn: true,
    sourcesDue: true,
    sources: nothingFound,
    record: { ...record, known: "blurb", reviewsRead: 0 },
  });
  await feel.fill(own, true);
  expect(ai.profile).toHaveBeenCalledTimes(1);
  expect(store.get(profileKey)).toMatchObject({ record: { known: "blurb" } });
});
it("replaces a blurb record once reviews arrive", async () => {
  const saved = {
    profile: aiProfile,
    savedAt: NOW - 8 * DAY,
    hardcoverAsked: true,
    rating: null,
    record: { ...record, known: "blurb" as const, reviewsRead: 0 },
    recordAt: NOW - 8 * DAY,
  };
  const { feel, ai, store } = service(saved, {
    aiOn: true,
    sourcesDue: true,
    sources: reviewed,
    record: { ...record, known: "some", reviewsRead: 2 },
  });
  await feel.fill(own, true);
  expect(ai.profile).toHaveBeenCalledTimes(1);
  expect(store.get(profileKey)).toMatchObject({ record: { known: "some" } });
});
it("holds a waiting own book once today’s fetches are spent, and still hands out a waiting pick", async () => {
  const waiting = {
    profile: null,
    savedAt: NOW,
    hardcoverAsked: true,
    rating: null,
    aiPending: "cap" as const,
  };
  const pick = { ...book, title: "A Waiting Pick" };
  const later = { ...book, title: "A Later Pick" };
  const { feel, store } = service(undefined, {
    aiOn: true,
    asked: OWN_SOURCES_DAILY_CAP,
  });
  store.set(profileKey, waiting);
  store.set(`feel:v1:${workKey(pick)}`, waiting);
  store.set("feel:queue:next", [own, pick, later]);
  expect((await feel.next())?.book.title).toBe("A Waiting Pick");
  expect(store.get("feel:queue:next")).toEqual([own, later]);
});
```

`review(id)` builds an `AudibleReview` with that id in its body. `record`, `aiProfile`, `NOW`, `DAY` and `profileKey` are the file's fixtures from plan 1; where a fixture's time base differs from `Date.now()`, use the file's own clock helper for `count`.

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/feel/feel.service.test.ts`
Expected: FAIL on the fourteen new tests.

- [ ] **Step 3: Implement** `OWN_SOURCES_DAILY_CAP`, `OWN_SOURCES_REST_MS`, `ownSources`, `ownSourcesLeft`, the one call in `readWithAi`, and the held own books in `next`.

- [ ] **Step 4: Run the feel folder**

Run: `cd server && npx vitest run src/modules/recommendations/feel`
Expected: PASS, the existing tests untouched apart from the helper's new options.

- [ ] **Step 5: Commit or stage.**

---

### Task 5: Show how well known the own books are

**Files:**

- Modify: `R/pipeline/record-report.ts`, `server/src/scripts/preview-discover-records.ts`
- Test: `R/pipeline/record-report.test.ts`

**Interfaces:**

- Consumes: `RecordReportEntry` (plan 1).
- Produces:

```ts
/** One line counting the entries by how well known their record is. */
export function summarizeRecords(entries: RecordReportEntry[]): string;
```

The script prints this line after the blocks. It counts every book the reader has a verdict for, not only the `--limit` shown.

- [ ] **Step 1: Write the failing test**

```ts
it("counts records by how well known they are", () => {
  const entry = (
    known: "well" | "some" | "blurb" | null,
  ): RecordReportEntry => ({
    ...baseEntry,
    record: known ? { ...baseRecord, known } : null,
  });
  expect(
    summarizeRecords([
      entry("well"),
      entry("well"),
      entry("some"),
      entry("blurb"),
      entry(null),
    ]),
  ).toBe(
    "5 books: 2 well known, 1 some reviews, 1 blurb only, 1 no record yet",
  );
  expect(summarizeRecords([])).toBe("0 books");
});
```

- [ ] **Step 2: Run to see it fail**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/record-report.test.ts`
Expected: FAIL, `summarizeRecords` is not exported.

- [ ] **Step 3: Implement** the function and the script's last line.

- [ ] **Step 4: Run the test, then the script on the local scratch copy**

Run: `cd server && npx tsx --env-file-if-exists=.env src/scripts/preview-discover-records.ts <userId> --limit=5`
Expected: five blocks, then one summary line. Run it only on a local throwaway database, never the live server.

- [ ] **Step 5: Commit or stage.**

---

### Task 6: Notes and full checks

**Files:**

- Modify: `FORK_MAINTENANCE.md` (section "Discover personal picks overlay")

- [ ] **Step 1: Add to that section's entry** that own books are queued first, liked ones before the rest, with the library blurb and an `own` mark; that the feel fill fetches an own book's reviews before the AI reads it, at most `OWN_SOURCES_DAILY_CAP = 300` a day, which with the warm-up's 150 leaves 50 of the Guardian key's 500 for lists and readers; that own-book fetches rest an hour after one fails; and that a book whose reviews cannot be fetched waits and is not read from its blurb.

- [ ] **Step 2: Run the module's tests**

Run: `cd server && npx vitest run src/modules/recommendations`
Expected: PASS, no failures.

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @bookorbit/types build` and `pnpm --filter @bookorbit/plugin-api build`, then in `server/`: `NODE_OPTIONS=--max-old-space-size=12288 npx tsc --noEmit -p tsconfig.build.json`
Expected: 0 errors.

- [ ] **Step 4: Confirm the surface**

Run: `git diff --stat monitored -- . ':!server/src/modules/recommendations' ':!server/src/scripts' ':!docs' ':!FORK_MAINTENANCE.md'`
Expected: no output.

- [ ] **Step 5: Report what no test here proves:** a real fetch from Audible and the Guardian through this path. The first check after it goes live is Task 5's summary line moving from "blurb only" and "no record yet" towards "some reviews" and "well known" over a day or two.

- [ ] **Step 6: Commit or stage.**
