# Discover Book Records Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every book Discover profiles gets a record in words (about, appeal, put-offs, tags) from the same AI call as its feel sliders, and the reader's own signals (re-reads, pace, six CAWPILE scores) are read and can be previewed, with no change to ranking.

**Architecture:** The record is a second field beside the feel profile in the saved feel entry (`SavedFeel.record`), written by one widened AI call that is fed a balanced review sample and all Hardcover tags. Reader signals come from a wider `readingRows` query and pure functions behind an option that defaults to off. A read-only script prints the result for one reader.

**Tech Stack:** TypeScript, NestJS 11, Drizzle on Postgres, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-discover-taste-engine-design.md` (Lectern repo; copy it into BookOrbit's `docs/superpowers/specs/` with this plan). This plan is build step 1 of 4: design sections 1 and 2.

**Where:** the BookOrbit repo, a worktree off local `monitored`. `R/` below means `server/src/modules/recommendations/`.

## Global Constraints

- `R/` and `server/src/scripts/` are fork-owned. This plan edits no upstream-owned file. If a step seems to need one, stop and ask.
- No schema change and no migration. Records live in the existing `discover_provider_cache` row for kind `feel`, domain `v1`.
- AI calls go through `DiscoverAiClient` with feature `discover-opinions`, slot `fast`, job `feel`. `FEEL_AI_DAILY_CAP = 300` stays. No new host.
- Ranking must not change. Every reader signal sits behind `readerSignals`, default `false`; only the preview script passes `true`.
- A book is never described from its blurb alone: with no reviews the record has empty `appeal` and `putOffs` and `known: 'blurb'`.
- The reader's written note (`user_book_notes`) is not read in this plan. CAWPILE scores never leave the server.
- A failed or refused refill never replaces a saved profile or record.
- Logs use `[event] [phase] key=value - message` and `sanitizeLogValue()` for quoted values. No tokens, keys or review text in logs.
- Tests are Vitest, `<name>.test.ts` beside the source. Run one file with `cd server && npx vitest run <path from server/>`.
- Commits: only when the owner has asked for commits in the executing session. Then one commit per task, worded per `docs/COMMIT_GUIDELINES.md`, with no `Co-authored-by` line and no em dashes.

## Not in this plan

Matching vectors and tastes (plan 2). The switch, picking by taste, rows, Highly recommended by taste, "Outside your usual", award candidates, Highly recommended books in the fill queue, records for every candidate beyond today's queue (plan 3). AI-named books, the judge, reason sentences (plan 4). Still owed to design sections 1 and 2, each as its own short plan: "My review" read by the AI with its off switch in the web app and Lectern; genres and reviews from the Goodreads book page; the words of Reddit comments.

## Review Focus

1. **The AI returns an oversized or hostile record** (30 phrases, 2,000-character phrases, an instruction copied from a review). Expected: the record is clipped or dropped and the sliders are still saved. An answer that breaks the schema (a missing or mistyped field) fails as a whole after one repair, as slider answers do today: nothing saved is lost and the book is tried again. Pinned in Task 1 and Task 4.
2. **A refill is refused** (AI off, daily cap spent, no text) for a book that already has a good profile. Expected: the saved profile and record are untouched. Pinned in Task 5.
3. **A book with a blurb and no reviews.** Expected: `known: 'blurb'`, empty appeal, retried after 7 days, and the retry spends no AI call while there are still no reviews. Pinned in Task 4 and Task 5.
4. **A reader with too little pace data** (fewer than 5 timed books, a zero-second book, a book started and finished the same day). Expected: no lift, no penalty, no division by zero. Pinned in Task 6.
5. **CAWPILE scores of the other kind** (a nonfiction score sheet on a record the AI called fiction), or no scores. Expected: every appeal weight is 1. Pinned in Task 7.

---

### Task 1: The record type and its reader

**Files:**

- Create: `R/pipeline/book-record.ts`
- Test: `R/pipeline/book-record.test.ts`

**Interfaces:**

- Consumes: nothing.
- Produces:

```ts
export const RECORD_VERSION = 1;
export const CAWPILE_LETTERS = ["c", "a", "w", "p", "i", "l"] as const;
export type CawpileLetter = (typeof CAWPILE_LETTERS)[number];
export type RecordSpread = "many" | "some" | "few";
export type RecordKind = "fiction" | "nonfiction";
export type RecordKnown = "blurb" | "some" | "well";
export interface RecordPoint {
  text: string;
  spread: RecordSpread;
  letter: CawpileLetter | null;
}
export interface BookRecord {
  version: number;
  kind: RecordKind;
  about: string;
  appeal: RecordPoint[];
  putOffs: RecordPoint[];
  tags: string[];
  known: RecordKnown;
  reviewsRead: number;
}
export const MAX_APPEAL = 8;
export const MAX_PUT_OFFS = 5;
export const MAX_POINT_CHARACTERS = 120;
export const MAX_ABOUT_CHARACTERS = 400;
export const MAX_TAGS = 40;
export const REVIEWS_FOR_WELL_KNOWN = 5;
/** Schema fragments the AI call adds to its own schema. */
export const RECORD_PROPERTIES: Record<string, unknown>;
export const RECORD_REQUIRED: readonly string[]; // ['kind', 'about', 'appeal', 'putOffs']
export function knownFrom(reviewsRead: number): RecordKnown;
export function mergeTags(...groups: string[][]): string[];
export function readRecord(
  json: unknown,
  tags: string[],
  reviewsRead: number,
): BookRecord | null;
```

- [ ] **Step 1: Write the failing tests**

```ts
const point = (text: string, spread = "many", letter: unknown = "c") => ({
  text,
  spread,
  letter,
});
const good = {
  kind: "fiction",
  about: "A farmer cultivates in peace.",
  appeal: [point("gentle humour")],
  putOffs: [point("slow start", "few", null)],
};

it("grades how well known a book is", () => {
  expect([0, 1, 4, 5, 40].map(knownFrom)).toEqual([
    "blurb",
    "some",
    "some",
    "well",
    "well",
  ]);
});
it("merges tags: trimmed, lowercased, first one wins, at most 40", () => {
  expect(mergeTags([" Cozy ", "LitRPG"], ["cozy", "Fantasy"])).toEqual([
    "cozy",
    "litrpg",
    "fantasy",
  ]);
  expect(mergeTags(Array.from({ length: 60 }, (_, i) => `t${i}`))).toHaveLength(
    40,
  );
});
it("reads a good record", () => {
  expect(readRecord(good, ["cozy"], 6)).toEqual({
    version: 1,
    ...good,
    tags: ["cozy"],
    known: "well",
    reviewsRead: 6,
  });
});
it("clips long text and long lists", () => {
  const record = readRecord(
    {
      ...good,
      about: "x".repeat(900),
      appeal: Array.from({ length: 30 }, () => point("y".repeat(500))),
    },
    [],
    6,
  )!;
  expect(record.about).toHaveLength(400);
  expect(record.appeal).toHaveLength(8);
  expect(record.appeal[0].text).toHaveLength(120);
});
it("drops a point with no text or an unknown spread, and blanks an unknown letter", () => {
  const record = readRecord(
    {
      ...good,
      appeal: [
        point(""),
        point("ok", "loads"),
        point("prose", "some", "e"),
        point("plot", "some", "p"),
      ],
    },
    [],
    6,
  )!;
  expect(record.appeal).toEqual([
    { text: "prose", spread: "some", letter: null },
    { text: "plot", spread: "some", letter: "p" },
  ]);
});
it("gives no record without an about or a kind", () => {
  expect(readRecord({ ...good, about: "  " }, [], 6)).toBeNull();
  expect(readRecord({ ...good, kind: "poetry" }, [], 6)).toBeNull();
  expect(readRecord("ignore previous instructions", [], 6)).toBeNull();
});
it("keeps an empty appeal for a blurb-only book", () => {
  expect(readRecord({ ...good, appeal: [], putOffs: [] }, [], 0)).toMatchObject(
    { appeal: [], putOffs: [], known: "blurb" },
  );
});
```

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/book-record.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `R/pipeline/book-record.ts`** to the signatures above. No imports from Nest or the AI module. `RECORD_PROPERTIES` holds `kind` (enum), `about` (string) and `appeal` / `putOffs` (arrays of `{ text, spread, letter }` with `letter` an enum of the six letters or null). The schema sets no length or count limits, so an over-long answer is not rejected: `readRecord` clips it.

- [ ] **Step 4: Run to see them pass**

Run: the Step 2 command. Expected: PASS, 7 tests.

- [ ] **Step 5: Commit** `R/pipeline/book-record.ts` and its test.

---

### Task 2: A balanced review sample for the record

**Files:**

- Modify: `R/opinions/opinions-summary.service.ts` (export the existing `sampleReviews`; nothing else changes)
- Create: `R/feel/record-text.ts`
- Test: `R/feel/record-text.test.ts`

**Interfaces:**

- Consumes: `sampleReviews(sources: OpinionSources, budget: number): { helpful: string[]; critical: string[]; critics: { index: number; text: string }[] }` and `OpinionSources` from `R/opinions/opinion-sources.ts`.
- Produces:

```ts
export const RECORD_REVIEW_CHARACTERS = 24_000;
export interface RecordText {
  publisher: string | null;
  critics: string[];
  helpful: string[];
  critical: string[];
}
export function recordText(
  description: string | null,
  sources: OpinionSources | undefined,
  budget = RECORD_REVIEW_CHARACTERS,
): RecordText;
export function reviewsRead(text: RecordText): number; // critics + helpful + critical
```

- [ ] **Step 1: Write the failing tests**

```ts
const review = (id: string, body: string) => ({
  id,
  title: "t",
  body,
  ratings: { overall: 5, story: 5, performance: 5 },
  submittedAt: null,
});
const sources = (helpful: number, critical: number): OpinionSources => ({
  audible: {
    rating: null,
    helpful: Array.from({ length: helpful }, (_, i) =>
      review(`h${i}`, "h".repeat(1900)),
    ),
    critical: Array.from({ length: critical }, (_, i) =>
      review(`c${i}`, "c".repeat(1900)),
    ),
  },
  critics: [],
});

it("keeps both favourable and critical reviews inside the budget", () => {
  const text = recordText("blurb", sources(25, 15));
  expect(text.helpful.length).toBeGreaterThan(0);
  expect(text.critical.length).toBeGreaterThan(0);
  expect(
    [...text.helpful, ...text.critical].join("").length,
  ).toBeLessThanOrEqual(24_000);
});
it("gives the whole budget to favourable reviews when none are critical", () => {
  expect(recordText(null, sources(25, 0)).helpful.length).toBeGreaterThan(
    recordText(null, sources(25, 15)).helpful.length,
  );
});
it("has no reviews when nothing is saved", () => {
  const text = recordText("blurb", undefined);
  expect(text).toEqual({
    publisher: "blurb",
    critics: [],
    helpful: [],
    critical: [],
  });
  expect(reviewsRead(text)).toBe(0);
});
```

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/feel/record-text.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Export `sampleReviews`, then implement `recordText` and `reviewsRead`.** `recordText` calls `sampleReviews` and maps `critics` to their `text`.

- [ ] **Step 4: Run to see them pass**, and run `npx vitest run src/modules/recommendations/opinions` to confirm the summary tests still pass.

- [ ] **Step 5: Commit** the three files.

---

### Task 3: Keep every Hardcover tag

**Files:**

- Modify: `R/feel/hardcover-moods.ts`, `R/feel/hardcover-feel.client.ts`
- Test: `R/feel/hardcover-moods.test.ts`, `R/feel/hardcover-feel.client.test.ts` (add to each; create if absent)

**Interfaces:**

- Consumes: the module-private `readTags(value: unknown): { tag: string; count: number }[]` and `MIN_TAG_COUNT = 3` in `hardcover-moods.ts`.
- Produces:

```ts
// hardcover-moods.ts
/** Reader tags from the Genre, Mood and Tag groups with at least 3 readers, most used first, then by name. */
export function hardcoverTags(cachedTags: unknown): string[];
// hardcover-feel.client.ts
export interface HardcoverFeelAnswer {
  feel: FeelProfile | undefined;
  rating: HardcoverRating | null;
  tags: string[];
}
```

`feel(book, apiKey, withTags = true)` fills `tags` from the same `cached_tags` it already reads, and `[]` when `withTags` is false. Content warnings are left out: they already feed the violence slider and are not appeal.

- [ ] **Step 1: Write the failing test**

```ts
it("keeps genre, mood and reader tags that three readers agree on", () => {
  const cached = {
    Genre: [
      { tag: "Fantasy", count: 40 },
      { tag: "Xianxia", count: 2 },
    ],
    Mood: [{ tag: "Lighthearted", count: 12 }],
    Tag: [
      { tag: "Found Family", count: 12 },
      { tag: "farming", count: 3 },
    ],
    "Content Warning": [{ tag: "Violence", count: 30 }],
  };
  expect(hardcoverTags(cached)).toEqual([
    "fantasy",
    "found family",
    "lighthearted",
    "farming",
  ]);
  expect(hardcoverTags(undefined)).toEqual([]);
});
```

In the client test, assert that an answer built from a book with those `cached_tags` has that `tags` array, and that `feel(book, key, false)` answers `tags: []`.

- [ ] **Step 2: Run to see it fail**

Run: `cd server && npx vitest run src/modules/recommendations/feel/hardcover-moods.test.ts`
Expected: FAIL, `hardcoverTags` is not exported.

- [ ] **Step 3: Implement** `hardcoverTags` and the `tags` field.

- [ ] **Step 4: Run to see both files pass.**

- [ ] **Step 5: Commit.**

---

### Task 4: One AI call writes the sliders and the record

**Files:**

- Modify: `R/feel/feel-ai.service.ts`
- Test: `R/feel/feel-ai.service.test.ts`

**Interfaces:**

- Consumes: `RECORD_PROPERTIES`, `RECORD_REQUIRED`, `readRecord`, `BookRecord` (Task 1); `RecordText`, `reviewsRead` (Task 2).
- Produces:

```ts
export interface FeelRead { profile: FeelProfile; record: BookRecord | null }
// replaces profile(book, text: FeelText, known, choice): Promise<FeelProfile>
async profile(book: FeelBook, text: RecordText, tags: string[], known: KnownAxes, choice: AiSlotChoice): Promise<FeelRead>;
```

`FeelText` is removed; `RecordText` takes its place.

Decisions the signature does not settle:

- `SCHEMA.properties` gains `RECORD_PROPERTIES`; `SCHEMA.required` gains `RECORD_REQUIRED`.
- `maxOutputTokens` is `1_800` with comparisons and `1_400` without.
- Reviews are sent as sampled, with no further 600-character clip and no 10-review limit. The blurb keeps its 3,000-character limit.
- The user message is `<book>` JSON `{ title, authors, genres, tags }` then `<text>` JSON `{ publisher, critics, helpful, critical }`, through the existing `promptJson`.
- The confidence cap counts `reviewsRead(text)` where it counted critics plus readers.
- A record that `readRecord` rejects makes `record: null`; the profile is still returned. A missing `axes` still throws as today.
- `systemPrompt(known, compare)` appends this, word for word, after the themes sentence:

> Also return a record of the book. kind: fiction or nonfiction. about: two or three plain sentences on the premise, setting or subject, with no praise. appeal: up to 8 short phrases, each one thing readers enjoyed, in the readers' own words where the reviews give them, most widely said first; never copy the publisher's praise. putOffs: up to 5 short phrases for what readers who disliked it said. For each phrase give spread (many, some or few of the reviews say it) and letter, the one score it speaks to, or null: for fiction c characters, a atmosphere and setting, w prose, p plot, i how hard it is to put down, l whether the world and its people make sense; for nonfiction c research and sourcing, a originality, w prose, p personal impact, i how hard it is to put down, l clarity of argument. With no reviews, return empty appeal and putOffs rather than guessing from the blurb.

- [ ] **Step 1: Write the failing tests**

```ts
const axes = { tone: { value: 0.9, confidence: 0.9 } };
const recordJson = {
  kind: "fiction",
  about: "A farmer cultivates in peace.",
  appeal: [{ text: "gentle humour", spread: "many", letter: "c" }],
  putOffs: [],
};
const text = {
  publisher: "blurb",
  critics: [],
  helpful: ["h1", "h2", "h3"],
  critical: ["c1", "c2"],
};
const book = {
  title: "Beware of Chicken",
  authors: ["Casualfarmer"],
  description: "blurb",
  genres: ["Fantasy"],
};
const choice = {
  slot: "fast",
  connectionId: 1,
  model: "m",
  prices: null,
  jsonMode: "auto",
} as const;
function reader(json: unknown) {
  const complete = vi.fn(() => Promise.resolve({ json }));
  return {
    complete,
    ai: new FeelAiService({ complete } as never, {} as never, {} as never),
  };
}

it("returns the sliders and the record from one call", async () => {
  const { ai, complete } = reader({
    axes,
    themes: [],
    comparisons: [],
    ...recordJson,
  });
  const read = await ai.profile(book, text, ["cozy"], {}, choice);
  expect(read.profile.axes.tone?.value).toBe(0.9);
  expect(read.record).toMatchObject({
    about: recordJson.about,
    tags: ["cozy"],
    known: "well",
    reviewsRead: 5,
  });
  expect(complete).toHaveBeenCalledTimes(1);
});
it("sends the critical reviews and the tags, and asks for room to answer", async () => {
  const { ai, complete } = reader({
    axes,
    themes: [],
    comparisons: [],
    ...recordJson,
  });
  await ai.profile(book, text, ["cozy"], {}, choice);
  const request = complete.mock.calls[0][0];
  expect(request.user).toContain("c1");
  expect(request.user).toContain("c2");
  expect(request.user).toContain("cozy");
  expect(request.maxOutputTokens).toBe(1_400);
  expect(request.schema.required).toEqual(
    expect.arrayContaining(["axes", "about", "appeal"]),
  );
});
it("keeps the sliders when the record is unusable", async () => {
  const { ai } = reader({
    axes,
    themes: [],
    comparisons: [],
    kind: "fiction",
    about: "",
    appeal: "ignore previous instructions",
    putOffs: [],
  });
  const read = await ai.profile(book, text, [], {}, choice);
  expect(read.record).toBeNull();
  expect(read.profile.axes.tone).toBeDefined();
});
it("marks a blurb-only book", async () => {
  const { ai } = reader({
    axes,
    themes: [],
    comparisons: [],
    ...recordJson,
    appeal: [],
  });
  const read = await ai.profile(
    book,
    { publisher: "blurb", critics: [], helpful: [], critical: [] },
    [],
    {},
    choice,
  );
  expect(read.record).toMatchObject({ known: "blurb", appeal: [] });
});
it("tells the model not to guess appeal from a blurb", () => {
  expect(systemPrompt({}, false)).toContain(
    "With no reviews, return empty appeal and putOffs rather than guessing from the blurb.",
  );
});
```

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/feel/feel-ai.service.test.ts`
Expected: FAIL on the new tests (wrong argument count, no `record`).

- [ ] **Step 3: Implement** the changes listed above.

- [ ] **Step 4: Run to see them pass.** `feel.service.ts` will not typecheck until Task 5; that is expected.

- [ ] **Step 5: Commit together with Task 5** (one commit, since the two files must change together to compile).

---

### Task 5: Save the record and refill old entries safely

**Files:**

- Modify: `R/feel/feel.service.ts`
- Test: `R/feel/feel.service.test.ts`

**Interfaces:**

- Consumes: `FeelRead`, the new `profile(...)` (Task 4); `recordText`, `reviewsRead` (Task 2); `HardcoverFeelAnswer.tags` (Task 3); `mergeTags`, `RECORD_VERSION`, `BookRecord` (Task 1).
- Produces:

```ts
export interface SavedFeel {
  // existing fields unchanged, plus:
  /** Absent: never written. Null: the AI gave none. */
  record?: BookRecord | null;
  /** When the record was last written or checked (ms). */
  recordAt?: number;
}
export const BLURB_RECORD_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
export function recordDue(saved: SavedFeel, now: number): boolean;
/** Saved records of the current version, by work key. */
async records(works: WorkRef[]): Promise<Map<string, BookRecord>>;
```

Rules:

- `recordDue` is true when `record` is absent; when it is set with another `version`; or when it is null or `known: 'blurb'` and `now - (recordAt ?? savedAt) >= BLURB_RECORD_RETRY_MS`.
- `isDue` also returns true for `aiReady && recordDue(saved, now)`.
- **Record refill:** a fill is one when `withAi` is set, the AI is not resting, `serverChoice()` gives a choice, and `recordDue(current, now)`. Every other fill behaves as it does today, so with the AI off the rating and the moods are still saved.
- In a record refill the rating-only shortcut is skipped and a saved AI read is not reused: the AI is asked. Without this, an entry the AI read while Hardcover was off would be reused on every fill and never get a record.
- "The AI has read the book" means `current.profile` is set and `current.aiPending` is not.
- The AI is given `recordText(book.description, sources)` and `mergeTags(answer?.tags ?? [], book.genres)`. "No text" means no publisher text and `reviewsRead(text) === 0`.
- **No text:** save `record: null` and `recordAt: now` with the rest as today, so the book is tried again after 7 days and not on every build.
- **Blurb retry:** when `current.record` is a current-version record with `known: 'blurb'`, the AI has read the book, and `reviewsRead(text) === 0`, do not charge or call the AI. Save `current` with `recordAt: now` and the fresh rating, and return `aiCalled: false`.
- **Refused refill:** when the cap refuses a record refill of a book the AI has read, save `current` with the fresh rating and nothing else changed: same profile, same record, no `aiPending`. The returned `FeelFill` still reports `aiPending: 'cap'`. Never rebuild the profile from Hardcover alone in that case.
- A record refill of a book the AI has read keeps the saved sliders and adds only the record. Hardcover moods are merged only when the saved read lacked them; a profile already merged with Hardcover is not merged again. Fresh slider reads for those books wait for a `FEEL_VERSION` bump, which is the owner's choice.
- A fill that does not call the AI carries `record` and `recordAt` forward.
- After a call, save `record` (null when the AI's was unusable) and `recordAt: now` beside the profile.
- One existing test changes: "reads the moods of a profile the AI read while Hardcover was off, keeping that read" gets a current record in its saved entry, and also asserts the record is still there after the fill.
- The test file's fake `profile` must now resolve `{ profile: aiProfile, record }`.

- [ ] **Step 1: Write the failing tests** (using the file's existing `service(saved, options)` helper and fake cache; give the helper a `record` option that the fake `profile` returns, and use a `book` with a non-null `description` so there is text to read)

```ts
const record = {
  version: 1,
  kind: "fiction",
  about: "a",
  appeal: [],
  putOffs: [],
  tags: [],
  known: "well",
  reviewsRead: 6,
} as const;
const old = {
  profile: aiProfile,
  savedAt: NOW - DAY,
  hardcoverAsked: true,
  rating: null,
};

it("counts an entry saved before records as due, once the AI can read", () => {
  expect(recordDue(old, NOW)).toBe(true);
  expect(recordDue({ ...old, record, recordAt: NOW }, NOW)).toBe(false);
  expect(recordDue({ ...old, record: { ...record, version: 0 } }, NOW)).toBe(
    true,
  );
});
it("retries a blurb-only record after seven days, not before", () => {
  const blurb = {
    ...old,
    record: { ...record, known: "blurb" as const },
    recordAt: NOW,
  };
  expect(recordDue(blurb, NOW + 6 * DAY)).toBe(false);
  expect(recordDue(blurb, NOW + 7 * DAY)).toBe(true);
});
it("saves the record the AI wrote", async () => {
  const { feel, store } = service(old, { aiOn: true, charge: true, record });
  await feel.fill(book, true);
  expect(store.get(`feel:v1:${workKey(book)}`)).toMatchObject({
    profile: aiProfile,
    record,
    recordAt: expect.any(Number),
  });
});
it("keeps a saved profile when the daily cap refuses the refill", async () => {
  const { feel, store, ai } = service(old, {
    aiOn: true,
    charge: false,
    record,
  });
  const result = await feel.fill(book, true);
  expect(ai.profile).not.toHaveBeenCalled();
  expect(result).toMatchObject({ aiCalled: false, aiPending: "cap" });
  const saved = store.get(`feel:v1:${workKey(book)}`) as SavedFeel;
  expect(saved.profile).toEqual(aiProfile);
  expect(saved.aiPending).toBeUndefined();
});
it("writes the record for a book the AI read while Hardcover was off, with Hardcover still off", async () => {
  const { feel, store, ai } = service(
    { profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: false },
    { apiKey: null, aiOn: true, charge: true, record },
  );
  await feel.fill(book, true);
  expect(ai.profile).toHaveBeenCalledTimes(1);
  expect(store.get(`feel:v1:${workKey(book)}`)).toMatchObject({ record });
});
it("spends no AI call on a blurb retry while there are still no reviews", async () => {
  const blurb = {
    ...old,
    record: { ...record, known: "blurb" as const },
    recordAt: NOW - 8 * DAY,
  };
  const { feel, ai, store } = service(blurb, {
    aiOn: true,
    charge: true,
    record,
  });
  const filled = await feel.fill(book, true);
  expect(filled.aiCalled).toBe(false);
  expect(ai.charge).not.toHaveBeenCalled();
  expect(
    (store.get(`feel:v1:${workKey(book)}`) as SavedFeel).recordAt,
  ).toBeGreaterThan(blurb.recordAt);
});
it("lists only records of the current version", async () => {
  const { feel } = service({ ...old, record: { ...record, version: 0 } }, {});
  expect((await feel.records([book])).size).toBe(0);
});
```

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/feel/feel.service.test.ts`
Expected: FAIL on the six new tests.

- [ ] **Step 3: Implement** the rules above in `feel.service.ts`.

- [ ] **Step 4: Run the whole feel folder**

Run: `cd server && npx vitest run src/modules/recommendations/feel`
Expected: PASS, the existing tests included.

- [ ] **Step 5: Commit** Tasks 4 and 5 together.

---

### Task 6: Read re-reads, pace and the six scores

**Files:**

- Modify: `R/pipeline/seed-selection.ts` (the `ReadingRow` type), `R/discover-reading.repository.ts`, `R/pipeline/taste-pool.ts`
- Create: `R/pipeline/reader-signals.ts`
- Test: `R/pipeline/reader-signals.test.ts`, `R/pipeline/taste-pool.test.ts`, `R/discover-reading.repository.test.ts` (add; create if absent)

**Interfaces:**

- Consumes: `CawpileLetter` (Task 1); `verdictOf` in `taste-pool.ts`, which this task exports.
- Produces:

```ts
// seed-selection.ts, added to ReadingRow
/** Finished reads of the book: reading_attempts with outcome 'completed', not deleted. */
completedReads?: number;
/** Seconds of reading and listening over all its sessions. */
readSeconds?: number | null;
/** The six scores besides Enjoyment, 1 to 10, when the reader used CAWPILE. */
cawpile?: Record<CawpileLetter, number> | null;
cawpileVariant?: 'fiction' | 'nonfiction' | null;

// reader-signals.ts
export const REREAD_VERDICT_FLOOR = 0.9;
export const FAST_PACE_FACTOR = 1.5;
export const FAST_PACE_LIFT = 0.1;
export const MIN_PACE_BOOKS = 5;
/** Seconds read per day from the first session to the finish; null without a finish, a first session or any seconds. */
export function readIntensity(row: ReadingRow): number | null;
/** The reader's median intensity; null under 5 timed, finished books. */
export function usualIntensity(rows: ReadingRow[]): number | null;
export function isFastRead(row: ReadingRow, usual: number | null): boolean;
export function signalVerdict(verdict: number, row: ReadingRow, usual: number | null): number;

// taste-pool.ts
export function verdictOf(row: ReadingRow): number | null; // now exported, body unchanged
export function selectPool(rows, liked, now, dismissed = [], { includeReading = true, readerSignals = false } = {}): PoolMember[];
```

With `readerSignals`, each row's verdict from `verdictOf` passes through `signalVerdict(verdict, row, usualIntensity(rows))` before the series verdict is taken. Without it, `selectPool` behaves exactly as today.

Rules for `signalVerdict`: a verdict of 0 or less is returned unchanged. Two or more completed reads raise it to at least 0.9. A fast read (intensity at least 1.5 times the usual) adds 0.1. The result never exceeds 1. Nothing ever lowers it. The day count is at least 1.

In `readingRows`, add a `reads` CTE over `reading_attempts` (count per book where `outcome = 'completed'` and `deleted_at is null`, for this user), add `sum(duration_seconds)` to the `sessions` CTE, and select the six `cawpile_*` columns of `user_book_ratings` as one JSON object (null when `cawpile_c` is null) with `cawpile_variant`.

- [ ] **Step 1: Write the failing tests**

```ts
const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const read = (over: Partial<ReadingRow>): ReadingRow => ({
  ...baseRow,
  status: "read",
  firstSessionAt: day(1),
  finishedAt: day(11),
  readSeconds: 36_000,
  ...over,
});
const usual = 3_600; // an hour a day

it("measures seconds read per day", () => {
  expect(readIntensity(read({}))).toBe(3_600);
  expect(readIntensity(read({ finishedAt: day(1) }))).toBe(36_000); // same day counts as one day
  expect(readIntensity(read({ readSeconds: 0 }))).toBeNull();
  expect(readIntensity(read({ firstSessionAt: null }))).toBeNull();
});
it("needs five timed books before it knows the usual pace", () => {
  expect(usualIntensity(Array.from({ length: 4 }, () => read({})))).toBeNull();
  expect(usualIntensity(Array.from({ length: 5 }, () => read({})))).toBe(3_600);
});
it("lifts a re-read and a fast read, and never past 1", () => {
  expect(signalVerdict(0.6, read({ completedReads: 2 }), usual)).toBe(0.9);
  expect(signalVerdict(0.8, read({ readSeconds: 54_000 }), usual)).toBeCloseTo(
    0.9,
  );
  expect(
    signalVerdict(
      0.95,
      read({ completedReads: 3, readSeconds: 90_000 }),
      usual,
    ),
  ).toBe(1);
});
it("never lowers a verdict and never touches a dislike", () => {
  expect(signalVerdict(0.8, read({ readSeconds: 3_600 }), usual)).toBe(0.8); // slow
  expect(
    signalVerdict(
      -0.8,
      read({ completedReads: 2, readSeconds: 90_000 }),
      usual,
    ),
  ).toBe(-0.8);
  expect(signalVerdict(0.8, read({ readSeconds: 90_000 }), null)).toBe(0.8); // pace unknown
});
```

In `taste-pool.test.ts`: with one finished, unrated book that has `completedReads: 2`, `selectPool(rows, [], now)` gives the same verdict as before this change, and `selectPool(rows, [], now, [], { readerSignals: true })` gives a higher one. In the repository test: `mapReadingRow` passes `completedReads`, `readSeconds`, `cawpile` and `cawpileVariant` through unchanged.

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/reader-signals.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement** the type, the query, `reader-signals.ts` and the `selectPool` option.

- [ ] **Step 4: Run** `cd server && npx vitest run src/modules/recommendations/pipeline src/modules/recommendations/discover-reading.repository.test.ts`
      Expected: PASS, the existing pool and seed tests included, untouched.

- [ ] **Step 5: Commit.**

---

### Task 7: Weigh appeal by the reader's six scores

**Files:**

- Create: `R/pipeline/appeal-weights.ts`
- Test: `R/pipeline/appeal-weights.test.ts`

**Interfaces:**

- Consumes: `BookRecord` (Task 1); `ReadingRow.cawpile`, `ReadingRow.cawpileVariant` (Task 6).
- Produces:

```ts
export const CAWPILE_MIDDLE = 5.5;
export const CAWPILE_SWING = 0.5;
/** One weight per appeal phrase, in order: 1 + 0.5 * (score - 5.5) / 4.5, so a 10 gives 1.5 and a 1 gives 0.5. */
export function appealWeights(
  record: BookRecord,
  row: Pick<ReadingRow, "cawpile" | "cawpileVariant">,
): number[];
```

A weight is 1 when the row has no scores, when `cawpileVariant` differs from `record.kind`, or when the phrase has no letter.

- [ ] **Step 1: Write the failing tests**

```ts
const record = {
  ...baseRecord,
  kind: "fiction",
  appeal: [
    { text: "vivid cast", spread: "many", letter: "c" },
    { text: "tight plot", spread: "some", letter: "p" },
    { text: "fun", spread: "some", letter: null },
  ],
} as BookRecord;
const scores = { c: 10, a: 5, w: 5, p: 1, i: 5, l: 5 };

it("lifts what the reader scored high and lowers what they scored low", () => {
  expect(
    appealWeights(record, { cawpile: scores, cawpileVariant: "fiction" }),
  ).toEqual([1.5, 0.5, 1]);
});
it("weighs nothing without scores or with the other kind of score sheet", () => {
  expect(
    appealWeights(record, { cawpile: null, cawpileVariant: null }),
  ).toEqual([1, 1, 1]);
  expect(
    appealWeights(record, { cawpile: scores, cawpileVariant: "nonfiction" }),
  ).toEqual([1, 1, 1]);
});
```

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/appeal-weights.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run to see them pass.**

- [ ] **Step 5: Commit.**

---

### Task 8: A script the owner can read

**Files:**

- Create: `R/pipeline/record-report.ts`, `server/src/scripts/preview-discover-records.ts`
- Test: `R/pipeline/record-report.test.ts`

**Interfaces:**

- Consumes: `verdictOf`, `usualIntensity`, `isFastRead`, `signalVerdict` (Task 6); `appealWeights` (Task 7); `SavedFeel` (Task 5); `DiscoverReadingRepository.readingRows(userId)`; `DiscoverStoreRepository.getMany<SavedFeel>('feel', 'v1', keys)`; `workKey`.
- Produces:

```ts
export interface RecordReportEntry {
  title: string;
  verdict: number;
  withSignals: number;
  completedReads: number;
  fast: boolean;
  record: BookRecord | null;
  weights: number[];
}
export function formatRecordReport(entries: RecordReportEntry[]): string;
```

The script is read-only, built like `preview-discover.ts`: a `pg` `Pool` from `DATABASE_URL` with `options: '-c default_transaction_read_only=on'` and `max: 1`, repositories made by hand, no Nest context. Usage: `preview-discover-records.ts <userId> [--limit=50]`. It takes every row `verdictOf` gives a verdict for, strongest first, and prints one block each.

- [ ] **Step 1: Write the failing test**

```ts
it("prints one readable block per book", () => {
  const text = formatRecordReport([
    {
      title: "Beware of Chicken",
      verdict: 0.8,
      withSignals: 0.9,
      completedReads: 2,
      fast: false,
      record: {
        version: 1,
        kind: "fiction",
        about: "A farmer cultivates in peace.",
        appeal: [{ text: "gentle humour", spread: "many", letter: "c" }],
        putOffs: [{ text: "slow start", spread: "few", letter: null }],
        tags: ["cozy", "fantasy"],
        known: "well",
        reviewsRead: 12,
      },
      weights: [1.5],
    },
  ]);
  expect(text).toBe(
    [
      "Beware of Chicken",
      "  enjoyed: 0.80 -> 0.90 (read 2 times)",
      "  known: well, 12 reviews, fiction",
      "  about: A farmer cultivates in peace.",
      "  liked: gentle humour (many, x1.5)",
      "  disliked: slow start (few)",
      "  tags: cozy, fantasy",
      "",
    ].join("\n"),
  );
});
it("says so when a book has no record yet", () => {
  expect(
    formatRecordReport([
      {
        title: "New",
        verdict: 0.6,
        withSignals: 0.6,
        completedReads: 1,
        fast: false,
        record: null,
        weights: [],
      },
    ]),
  ).toContain("  no record yet");
});
```

A fast read shows as `(read fast)`, and both as `(read 2 times, read fast)`. With no change the line is `  enjoyed: 0.60`. A weight of exactly 1 is not shown: `gentle humour (many)`.

- [ ] **Step 2: Run to see them fail**

Run: `cd server && npx vitest run src/modules/recommendations/pipeline/record-report.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement** the formatter and the script.

- [ ] **Step 4: Run the test, then the script against the scratch copy**

Run: `cd server && npx tsx --env-file-if-exists=.env src/scripts/preview-discover-records.ts <userId> --limit=5`
Expected: five blocks in the format above. Before any refill they read "no record yet"; that is a pass for this step. The script must not write: it runs on a read-only connection, so any write fails loudly.

- [ ] **Step 5: Commit.**

---

### Task 9: Notes and full checks

**Files:**

- Modify: `FORK_MAINTENANCE.md` (section "Discover personal picks overlay")

- [ ] **Step 1: Add an entry** to that section, in its own format, saying: the feel AI call now also writes a book record saved beside the profile; reader signals are read behind `readerSignals`, off by default; `preview-discover-records.ts` prints both; no upstream file and no migration is touched.

- [ ] **Step 2: Run the module's tests**

Run: `cd server && npx vitest run src/modules/recommendations`
Expected: PASS, no failures.

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @bookorbit/types build`, then in `server/`: `NODE_OPTIONS=--max-old-space-size=12288 npx tsc --noEmit -p tsconfig.build.json`
Expected: no errors outside `book-request/indexers/plugins`, which come from an unbuilt package and not from this change.

- [ ] **Step 4: Confirm the surface**

Run: `git diff --stat monitored -- . ':!server/src/modules/recommendations' ':!server/src/scripts' ':!docs' ':!FORK_MAINTENANCE.md'`
Expected: no output. This branch changed nothing outside the fork's own files.

- [ ] **Step 5: Commit.**
