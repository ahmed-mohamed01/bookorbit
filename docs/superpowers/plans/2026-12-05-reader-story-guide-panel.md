# Reader Story Guide Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The EPUB reader's knowledge button opens the Story Guide (list + entry) cut at the current page, falling back to Book Knowledge.

**Architecture:** Split the entry sheet body into a shared component, add a reader composable that loads the guide and a fresh cut, add a drawer panel with list and entry views, and let the fork-owned `KnowledgeReaderHost` pick it. Same-file "First mentioned" places jump in the reader through the host's existing navigation and Return bar.

**Tech Stack:** Vue 3 `<script setup>`, Tailwind v4 tokens, Vitest + @vue/test-utils.

**Spec:** `docs/superpowers/specs/2026-12-05-reader-story-guide-panel-design.md`

## Global Constraints

- All new code in fork-owned folders: `client/src/features/story-guide-tab/` and `client/src/features/book-knowledge/`. Do not edit `ReaderView.vue` or `ReaderHeader.vue`.
- Template handlers are bare method references (except `v-for` item callbacks). No em dashes in any text.
- New copy goes under `book.detail.storyGuideTab.reader.*` in `client/src/locales/en.json`.
- Long lists render a page at a time (guides have hundreds of entries).
- Run pnpm/vitest with `CI=true` and `NODE_OPTIONS=--max-old-space-size=8192`, sandbox disabled. No commits without the user's go-ahead.

## Review Focus

- Book with no guide, or status fetch fails: the Book Knowledge panel opens exactly as before.
- Reader not yet at any saved position (recap `state: 'no-position'`, cut null): the panel shows only what the cut allows (nothing ahead), never the whole guide.
- Guide built from a different file than the one open: "First mentioned" keeps the peek route instead of jumping to a wrong CFI.
- Name link to an entry, then Back twice: returns to the first entry, then the list, with the list's search and group kept.
- Panel opened, closed and reopened after reading on: the cut moves forward.

---

### Task 1: Shared entry detail

**Files:**

- Create: `client/src/features/story-guide-tab/components/StoryGuideEntityDetail.vue`, `StoryGuideEntityMeta.vue`
- Modify: `client/src/features/story-guide-tab/components/StoryGuideEntitySheet.vue`
- Test: `client/src/features/story-guide-tab/components/StoryGuideEntityDetail.test.ts`; existing `StoryGuideEntitySheet.test.ts` stays green unchanged.

**Interfaces:**

- Produces: `StoryGuideEntityDetail` props `{ entity: EntityView; view: StoryGuideView }`, emits `open: [key: string]`. It owns everything inside the sheet's scrolling body (aliases fold, Who card, Now, profile card, Timeline/Ties tabs, measuring) and calls `provideMentionLinks`. Root element is the scroller (`data-testid="story-guide-entity-detail"`).
- Produces: `StoryGuideEntityMeta` props `{ entity: EntityView; view: StoryGuideView }`: the kind / importance / since line from the sheet header.
- The sheet keeps DialogRoot, its header (DialogTitle + Meta + close) and renders `<StoryGuideEntityDetail :key="entity.key">`.

- [ ] Step 1: test `renders the Who card, aliases and timeline without a dialog`: mount Detail with the `openSheet` fixture view from `StoryGuideEntitySheet.test.ts`; expect `[data-testid=story-guide-what]` text to contain `Who they are`, and no `[role=dialog]`; clicking a `[data-testid=story-guide-mention]` emits `open`.
- [ ] Step 2: run it, expect FAIL (component missing).
- [ ] Step 3: move the body and state out of the sheet into Detail and Meta.
- [ ] Step 4: run `npx vitest run src/features/story-guide-tab`, expect all PASS.

### Task 2: Reader guide loader

**Files:**

- Create: `client/src/features/story-guide-tab/composables/useReaderStoryGuide.ts`
- Test: `client/src/features/story-guide-tab/composables/useReaderStoryGuide.test.ts`

**Interfaces:**

- Consumes: `getStoryGuideStatus(bookId, null, null)` from `@/features/story-guide/api/story-guide.api` (result `{ kind: 'fresh', status }`), `fetchStoryGuide(fileId, signal)`, `fetchStoryRecap(fileId, false, signal)`, `buildStoryGuideView(guide, cut, openingTitle)`.
- Produces: `useReaderStoryGuide(bookId: () => number, saveProgress: () => unknown): { available: ComputedRef<boolean>; status: ShallowRef<StoryGuideStatus | null>; view: ComputedRef<StoryGuideView | null>; loading: Ref<boolean>; error: Ref<boolean>; refresh(): Promise<void> }`.
  `available` is true when status has a `guide` and a `fileId`. Status loads on mount and when `bookId` changes. `refresh()` awaits `saveProgress()`, fetches the guide once per file (kept across refreshes) and a new recap every call, and sets the cut from `recap.cut`.

- [ ] Step 1: tests (mock the three api modules): `refresh saves progress before asking for the cut` (call order `save`, then `fetchStoryRecap`); `fetches the guide once across two refreshes`; `is unavailable when the status has no guide`; `a null cut builds a view with nothing ahead` (view.entities empty for a cut-null recap with the shared fixture).
- [ ] Step 2: run, expect FAIL.
- [ ] Step 3: implement; abort the in-flight request on a new refresh and on scope dispose.
- [ ] Step 4: run, expect PASS.

### Task 3: Reader panel

**Files:**

- Create: `client/src/features/story-guide-tab/components/StoryGuideReaderPanel.vue`
- Modify: `client/src/features/story-guide-tab/composables/useStoryGuidePeek.ts`, `components/StoryGuideFactPlace.vue`, `client/src/locales/en.json`
- Test: `client/src/features/story-guide-tab/components/StoryGuideReaderPanel.test.ts`

**Interfaces:**

- Consumes: Task 1 `StoryGuideEntityDetail`, `StoryGuideEntityMeta`; Task 2 view; existing `StoryGuideEntityCard`, `matchesName`, `provideStoryGuidePeek`.
- Produces: in `useStoryGuidePeek.ts`, `provideStoryGuidePlaceOpener(open: (to: RouteLocationRaw) => boolean)` and `useStoryGuidePlaceOpener(): ((to: RouteLocationRaw) => boolean) | null`. `StoryGuideFactPlace` calls the opener on click; when it returns true the RouterLink navigation is prevented.
- Produces: `StoryGuideReaderPanel` props `{ view: StoryGuideView; bookId: number; fileId: number; guideFileId: number; position?: number; loading: boolean; error: boolean }`, emits `close: []`, `jump: [cfi: string]`, `retry: []`.
  - Header: in the list, the title `t('book.detail.storyGuideTab.reader.title')` ("Story Guide") and a close button; in an entry, a Back button, the entry name, Meta and close.
  - List: search input, People / Places / Terms buttons with counts (`view.groups`), `StoryGuideEntityCard` rows, 40 at a time with a Show more button.
  - Entry history is a stack of keys; Detail `open` pushes; Back pops; popping the last returns to the list with search and group kept. A key no longer in `view.byKey` after a refresh drops back to the list.
  - Provides peek context `{ bookId, fileId: guideFileId, position }` and a place opener that returns true and emits `jump(cfi)` only when the route's `params.fileId` equals `fileId` and `query.cfi` is a string.
  - Same drawer shell as `BookKnowledgePanel.vue` (fixed right drawer, scrim button closes, widths `w-[19rem] sm:w-[20rem] md:w-[21.5rem] lg:w-[22.5rem]`).

- [ ] Step 1: tests: `opens an entry from the list and goes back through history` (click card A, click mention B, Back shows A, Back shows the list with the same search text); `filters by group and search`; `jumps in the reader for a place in the open file` (opener with `{ params: { fileId: 7 }, query: { cfi: 'epubcfi(/6/4)' } }` and fileId 7 emits `jump` with that cfi; fileId 8 returns false and emits nothing); `drops to the list when the open entry leaves the view`.
- [ ] Step 2: run, expect FAIL.
- [ ] Step 3: implement; add en.json keys `reader.title` "Story Guide", `reader.back` "Back", `reader.search` "Search names", `reader.more` "Show more", `reader.failed` "The story guide could not load.", `reader.retry` "Retry".
- [ ] Step 4: run, expect PASS.

### Task 4: Host wiring, docs and live check

**Files:**

- Modify: `client/src/features/book-knowledge/components/KnowledgeReaderHost.vue`, `FORK_MAINTENANCE.md`
- Test: `client/src/features/book-knowledge/components/KnowledgeReaderHost.spec.ts`

**Interfaces:**

- Consumes: Task 2 `useReaderStoryGuide(() => props.bookId, () => props.progress.save())`; Task 3 panel. Current file id from `useRoute().params.fileId`.
- `available` becomes `props.epub && (guide.available || supported)`. `toggle()` opening calls `guide.refresh()` when the guide is available. The panel renders when `isOpen && guide.available`, else the existing Book Knowledge panel. `jump(cfi)` runs `visit.begin()`, `props.navigateToTarget(cfi)`, then `close()`.

- [ ] Step 1: spec tests: `opens the story guide panel when the book has a guide`; `keeps the Book Knowledge panel without a guide`; `a jump starts a visit and navigates`.
- [ ] Step 2: run, expect FAIL.
- [ ] Step 3: implement; add a FORK_MAINTENANCE.md paragraph to the story guide tab overlay naming the new files and the host change.
- [ ] Step 4: `npx vitest run src/features/story-guide-tab src/features/book-knowledge` PASS, then `pnpm run verify:fast` from the repo root exits 0.
- [ ] Step 5: live check in the reader on a book with a guide (list, entry, name link, Back, First mentioned jump with Return) and on one without (Book Knowledge opens).
