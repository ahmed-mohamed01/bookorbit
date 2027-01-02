# Fork Maintenance

This is a **personal downstream fork** of BookOrbit. Upstream maintainers have
declined Audiobookshelf support, so this fork carries it as a permanent overlay:

- **Audiobookshelf metadata.json / cover.jpg sidecar support**
- **Audiobookshelf reading-progress + position sync**

It also carries the reading-alignment, Watchlist (`monitored`), Web Serials and read-along
narration player overlays described below.

We track `upstream/main` and merge its releases indefinitely. We do **not** follow
upstream's submission requirements (no squash-for-PR, no upstream commit
conventions). The single design goal is: **minimize the merge-conflict surface so
each upstream merge is a short chore, not a project.**

## Guiding principle

1. **Keep feature code in feature files.** ABS logic belongs in the `audiobookshelf`
   module, the ABS client feature dir, and ABS-owned schema. New fork-only files cost
   nothing at merge time - they can never conflict.
2. **Hooks into upstream files are allowed.** A small, generic extension point (a DI
   token, a registry, a spread) in an upstream file is an acceptable and expected cost.
   The aim is a _minimal_ footprint, not a zero footprint.
3. **A hook must shrink the footprint, not grow it.** This is the rule that decides
   whether a seam is worth building. Measure before and after: if the seam machinery
   adds more lines to the upstream file than the ABS code it removes, it is a net loss -
   reject it, even if it is well written and the tests pass. (See "Investigated and
   rejected" below; this exact trap was hit once and reverted.)
4. **Prefer generic over ABS-specific.** When a hook does stay in an upstream file,
   it should contain **no ABS identifiers** - upstream could plausibly have written it.
   Generic code survives upstream refactors far better than `sidecar`-flavoured code.
5. **Accept the irreducible.** Progress sync _is_ an edit to reading-state code. Some
   coupling cannot be designed away; keep it surgical and commented.
6. **Never depend on a data invariant upstream does not maintain.** If a fork feature needs
   data in a particular shape, enforce it at **read time** - never by repairing rows that
   upstream code keeps writing in the other shape. A repair pass over a column you do not
   own is a loop you can never win: you control neither the writers nor when they run.

## Reviewing changes: scope, dead code, and upstream reuse

These rules apply to every review - pre-commit on a fork feature, and again during each upstream
merge. Start by fixing the baseline: `git diff -w upstream/main`. Every finding is scoped to that
diff - the code this fork adds or changes.

1. **Dead / redundant / non-functional code is a finding only when it is _ours_.** Upstream's own
   dead code, awkward code, or latent bugs are **out of scope**: do not flag them and never "fix"
   them. We do not maintain upstream's internals, and touching an upstream file to tidy it only grows
   the conflict surface - the opposite of the goal. Leave upstream files byte-identical to upstream
   unless a hook genuinely earns its place (see "Guiding principle").

2. **Fork code that duplicates upstream behaviour is redundant - delete it and call upstream.** If a
   helper, method, or branch we added reproduces something upstream already does, and the behaviour is
   **identical**, remove ours and route callers to the upstream function. Reinventing read-status
   updates, progress/percent-read writes, percentage math, library-access checks, or book lookups that
   upstream already exports is the canonical form of this finding.

3. **This rule is strongest at merge time.** A merge is where the fork should get _smaller_, not
   merely survive. When an upstream merge introduces - or newly exposes - a function that does what a
   fork-added helper does, delete the fork helper and point its callers at upstream, provided the
   behaviour is identical. Over successive merges this is how the fork surface shrinks instead of
   drifting.

4. **"Identical" is a high bar - judge behaviour, not signature.** Same inputs -> same outputs, same
   side effects, same error and edge-case handling. If upstream's version differs subtly (different
   rounding, different newest-wins / precedence semantics, or it swallows an error we deliberately
   propagate - cf. the `audio.extractor.ts` try/catch removal under "Investigated and rejected") a raw
   call is wrong.
   But "not identical" does **not** mean "reinvent." First ask whether a **thin wrapper** - the
   upstream call plus a small adapter for the difference - is _more maintainable than a standalone fork
   implementation_. If it is, wrap upstream: the bulk of the logic stays on upstream's side and the
   fork surface shrinks (this is the same footprint test as a seam - the wrapper must be smaller than
   what it replaces). Only when even a wrapper is more code, or more fragile, than owning it outright
   do you keep a fully separate fork implementation - and then comment _why_ it diverges, so the next
   reviewer does not "deduplicate" it back into a regression.

5. **When upstream cannot replace fork code, adopt its method.** Replace and wrap are not the only
   outcomes. If upstream ships a better way of doing a job the fork also does (an index built once
   instead of a reopen per call, one query instead of a fan-out, a cache, batching, bounded
   concurrency, a cheaper rendering or animation technique) but taking upstream's code outright would
   lose fork behaviour, keep the fork feature and port the **technique** into the fork's own function.
   Example: if upstream moves an animation to a cheaper shader method and the fork has its own
   animations, the fork animations stay and are rewritten on upstream's method; they are not dropped
   for upstream's, and not left on the old method. Rules for an adoption:
   - Weigh it first. Name what upstream's method saves (queries, file opens, allocations, renders)
     and where the fork runs the old one. "Upstream did it differently" is not a reason.
   - Call upstream's primitive when it is exported (helper, service, composable, index). Copy the
     approach only when there is nothing to call, and say so in the merge log so the next merge
     re-checks it.
   - The fork behaviour is the contract. Same outputs and edge cases before and after, proven by the
     fork's existing tests and a live run, not by the port compiling.
   - The change lands in fork-owned files. An adoption that adds lines to an upstream file fails the
     footprint test in "Guiding principle" like any other hook.
   - Every upstream merge gets an explicit verdict per overlapping upstream change, recorded in the
     merge log: **replace** (rule 2), **wrap** (rule 4), **adopt the method** (this rule), or **keep**
     with the concrete difference stated.

6. **Deliberate code-moves are not duplication.** Extracting upstream code verbatim into a fork-only
   file for reuse (e.g. `fuzzy-match.utils.ts`) is the sanctioned way to share upstream logic without
   inverting layering - do not flag it as duplication, but honour its merge hazard note.

7. **Plugin isolation is a review gate, not a nicety.** A fork feature must be removable: with its
   module unregistered the full upstream app still builds and runs, and every upstream hook degrades
   to a no-op. A change that makes upstream depend on fork code fails review regardless of correctness.

**Stance.** Reviewers assume nothing is correct because tests pass or because it already merged. The
bar is: robust, performant, and compliant with both the **feature objective** and these
**fork-maintenance objectives**. Prefer several independent, adversarial reviews over one - they
disagree in the useful places - then synthesise into a single ranked verdict.

## Enforce fork invariants at read time (worked example)

ABS matching needs a canonical ASIN to look books up by. `book_metadata.audible_id` is an
**upstream-owned** column: upstream's audio extractor stores the raw `asin` tag verbatim, about
eight upstream write paths populate it, and none normalize. That is not an upstream bug - upstream
never queries or indexes the column, so it never needed a canonical form. The fork introduced that
requirement.

The first attempt normalized at the fork's own two boundaries and then ran a boot-time
`UPDATE book_metadata SET audible_id = upper(trim(audible_id))` repair pass. That was wrong twice
over: it re-scanned the table on every application start forever (the predicate is non-sargable, so
no index helps and the "already clean" case is the expensive one), and it could never actually hold
the invariant, because every new scan of an audiobook with a lowercase ASIN tag re-introduced
unnormalized rows.

The fix was to stop repairing data and make the **comparison** normalization-insensitive -
`upper(trim(audible_id))` matched against already-normalized inputs, backed by a functional index on
the same expression. That needs no cooperation from any other write path, is correct regardless of
who wrote the row or when, and deleted the boot-time scan entirely.

Generalise it: when a fork feature wants to match on an upstream column, normalize in the query and
index the expression. Do not try to impose an invariant on data you do not own.

## Measuring the surface: use `-w`, always

Raw diff line counts are **misleading** and will send you chasing phantom work. A fork
change that unwraps a `try/catch` reindents the whole block, so the raw diff explodes
while the semantic change is tiny.

```
# raw (misleading)
git diff      --numstat upstream/main -- <file>
# semantic (what actually conflicts)
git diff -w   --numstat upstream/main -- <file>
```

Real example: `audio.extractor.ts` shows **188 raw** lines but **26 semantic** - ~99%
was reindentation. It was ranked a top-3 seam target on the raw number and turned out
to need no work at all.

## Enforcement

Git hooks hold every commit to this document, for people and agents alike. They live in
`.husky/fork/` and run from the hooks husky already installs.

- **Docs** (pre-commit, `docs.sh`): a commit that changes a file upstream owns (present in
  `upstream/main` or at the last merge base) must also change this file. Record the change in
  the overlay's section, and in the conflict surface table when a hook grew. In a merge, only
  files that differ from both sides count.
- **Surface** (commit-msg, `surface.sh`): a commit may grow the fork's lines in upstream files
  by at most 20, measured with `git diff -w` against the merge base. Past that, move the logic
  into fork-owned files, or add a `Fork-Surface: <why it has to live there>` line to the message.
- **Merge log** (pre-commit and pre-merge-commit, `merge-log.sh`): a merge that brings in
  upstream commits must add an entry under "Merge log". A merge that would commit on its own
  stops instead; add the entry, stage this file, and run `git commit`.
- **Agents** (`.claude/hooks/git-guard.sh`): Claude Code may not run `--no-verify`,
  `commit -n`, `HUSKY=0`, `FORK_DOCS_SKIP=1`, or change `core.hooksPath`. Codex and other agents
  follow the same rule from `AGENTS.md`.

`FORK_DOCS_SKIP=1` skips the docs check once, for the user only. Worktrees whose
`core.hooksPath` points at this checkout's `.husky/_` run the checks from this checkout, so a
branch cannot weaken them. Without an `upstream` remote the checks pass.

## Branch model

- **`monitored` is this fork's main branch.** It carries every overlay in this document on
  top of upstream. `audiobookshelf-support` and
  `reading-alignment` are the historical branches it absorbed; do not develop on them.
  Local `main` is a plain mirror of `upstream/main` with no fork commits.
- **Merge upstream, never rebase.** Merging preserves fork history and keeps conflict
  resolution incremental.
- **Merge frequently and small.** A 15-commit gap is what made one merge painful.
  Merge per upstream release (or weekly); small merges = trivial conflicts.

## The merge ritual

```
git fetch upstream
git merge --no-commit --no-ff upstream/main   # resolve per the audit below
pnpm install                                  # upstream bumps deps most cycles
pnpm -w run verify:fast                       # lint + typecheck, both workspaces (the pre-push gate)
(cd server && npx vitest run)                 # full server suite: ABS, alignment, monitored included
(cd client && npx vitest run)                 # full client suite
(cd server && pnpm db:migrate)                # apply the cycle's upstream migrations to the dev DB
git commit -F <message>                       # one signed merge commit
```

Before `db:migrate`, confirm the dev ledger holds no fork hashes
(`select left(hash,12) from drizzle.__drizzle_migrations order by created_at desc`); a
fork hash newer than the incoming upstream migrations would make Drizzle skip them silently
(see "Schema decoupling").

While resolving conflicts, apply **"Reviewing changes"** above: if the incoming upstream code now does,
identically, what a fork-added helper does, replace the fork helper with a call to upstream rather than
re-resolving around it. The merge is the moment to shrink the fork, not just re-carry it. Before
resolving, list the incoming commits and give each one that overlaps a fork feature a verdict
(replace, wrap, adopt the method, keep) per rule 5 there; where upstream's way is more efficient but
cannot replace the fork feature, port the method into the fork's function in the same merge.

**Migrations no longer need any merge step.** `server/src/db/migrations/` is
byte-identical to upstream (see "Schema decoupling"), so upstream migrations flow in
untouched and `_journal.json` can no longer collide.

Known pre-existing upstream failures (**not** caused by the fork): the
`published-date.utils` timezone bug, which also fails `kobo.scraper.test.ts`; and since
`acce1e15`, `SettingsNav.spec.ts` / `SettingsSidebar.spec.ts` (upstream's `SettingsNav.vue` now
reaches the real router through `useBookRequestVisibility` -> `useAuth`, and its `vue-router` mock
has no `createRouter`); and since `4881f1f5a`, an unhandled `refreshLibraries is not a function` from
`AuthorDetailView.spec.ts` (upstream's `useDeleteBook` now calls `useLibraryCountsRefresh`, which its
`useLibraries` mock lacks), so client vitest exits 1 with every test passing. Don't chase these during
a merge.

Fork-caused spec drift, which **is** ours to fix at merge time: upstream specs that count
the permission catalog (`UserFormDrawer.spec.ts` expects one more than upstream because of
`audiobookshelf_sync`) and fork spec fixtures that hand-build upstream types
(`MonitoredBookPanel.spec.ts` builds a `ReleaseCandidateItem`; a new required upstream field
breaks it). Each is a one-line catch-up; make it rather than carry a red test.

### Merge log

- **2026-12-29, local `monitored` `f789d132c` into the Discover branch, 5 commits.** 11 conflicts. The taste engine's switch
  and the critic sites left `ForkAdminSettings.vue`, now the Lectern page, for a page of their own,
  `settings/DiscoveryEngineSettings.vue` at `/settings/fork/discovery`; monitored's Settings > Library > Discovery is
  unchanged. `DiscoverAiSettings.vue` and its spec are deleted, as monitored's page covers them. The critic switches
  follow monitored's save bar. The rest keeps both sides: year order and article counts in Discover's lists, `ClubPicks` beside saved thread
  comments, award history beside `hiddenWorks`, and both sets of messages and types. Two things merged without a conflict and
  had to change: `discoverAi.toast.saved` was deleted by monitored while the switch used it, and `discoverCritics.searchNeeded`
  named a section that moved.
- **2026-12-26, local `monitored` `8bb028f10` into the Discover branch, 80 commits.** Monitored carries upstream's own
  Discover (`fe556d8ee`, `8142ae303`, `7b7582a3c`), which takes the paths the fork's Discover used. The owner chose one
  Discover page built on the fork's. The fork's Discover moved out of upstream's paths, sub-paths unchanged:
  `server/src/modules/discover` to `server/src/modules/recommendations` (`RecommendationsModule`, `RecommendationsController`,
  `RecommendationsService`, API prefix `/recommendations`), `client/src/features/discover` to
  `client/src/features/recommendations` (routes `recommendations`, `recommendations-award`, `recommendations-header`,
  still at `/discover`, `/discover/awards/:awardId` and `/discover/list/:id`), `packages/types/src/discover.ts` to
  `recommendations.ts` (`RecommendationsResponse`, `RecommendationReason` and `RecommendationLink` where names clashed),
  en.json `discover.*` to `recommendations.*`, the e2e suite to `recommendations` in `fork-suites.mjs`, and
  `SERVER_FEATURES` `"recommendations"` beside upstream's `"discover"`. Upstream's Discover files are taken as monitored
  has them. Its page moves to `/beyond-your-library` (one line in `router/index.ts`) and loses its menu entry (one block in
  `useSidebarNav.ts`, with its spec case replaced); its API, book-page shelf and dashboard shelf stay. Tables do not
  clash (`discovery_*` upstream, `discover_*` fork), so none were renamed. Migrations 0185 to 0192 came in unchanged; the
  fork side adds none. Conflicts: FORK_MAINTENANCE.md (kepubify: monitored's text, since both sides' binaries are
  byte-identical, plus the fork's Dockerfile `sqlite-libs` pin), `useSidebarNav.ts`, `app-info.ts`, `suite-registry.mjs`
  (monitored's, as fork suites now live in `fork-suites.mjs`) and the add/add Discover files above. en.json was rebuilt
  with a key-level three-way merge.

- **2026-12-25, upstream `d977950a2..692ebcd06`, 25 commits.** 12 conflicts. Migrations 0191 and 0192 (session
  edits and inferred starts, request narrator) came in unchanged and recreate no constraint the fork widens. Fable
  ruled on the verdicts and the owner approved them. Opus and Codex each resolved one half and reviewed the other's.

  | Commit      | Overlap                           | Verdict     | Reason                                                                                                                                                                                                                   |
  | ----------- | --------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `c51df0f0d` | Audiobookshelf session ingest     | Adopt       | Ingest follows upstream's edit and delete rules, and the bootstrap widens `reading_session_deletions.source`. See "Session edits and Audiobookshelf". Per-library daily recompute stays, as in upstream's KOReader path. |
  | `c51df0f0d` | `recordActivity`                  | Keep + take | The 24-hour reopen stays; reads the server creates take `startInferred: true`. Fork reads of attempts lock with `for no key update`, as upstream's do.                                                                   |
  | `7d44bbc57` | 24-hour reopen                    | Keep both   | Upstream merges reads by hand and declined to do it by itself.                                                                                                                                                           |
  | `fb663cf7e` | Release inspection sweep          | Wrap        | Upstream's narrator filter. Only releases that name the requested narrator are inspected, because the sweep stops at the first one that reaches the top tier.                                                            |
  | `80ed50460` | Shared search deadline, Shelfmark | Wrap        | Upstream's `searchUntilFound` under the fork's one deadline per search. `skipsTitleOnlyRetry` drops the author-less attempts for both spellings.                                                                         |
  | `1d5efb12f` | Web Serials                       | Adopt       | Owner decision: downloading into a library needs editor access. See the Web Serials overlay.                                                                                                                             |
  | `4ecb849ee` | `useDashboardScroller.ts`         | Keep + take | Upstream's collection shelves. Background refresh still keeps the last good books when it fails.                                                                                                                         |
  | `3b70236b7` | `hardcover.client.ts`             | Keep both   | `queueDelayMs` beside the pinned edition argument.                                                                                                                                                                       |
  | `bea51b409` | Novel source service              | Take        | Lockfile taken from upstream and regenerated; its cheerio runs on the fixed parsers.                                                                                                                                     |
  | `1e09d3eec` | Story Guide Plus, guide tab       | Take + hook | The narrator step stores no answer when the allowed hours end, and the tab says when builds go on.                                                                                                                       |

  The other commits are plain takes. `holdForNarrator` is off by default. Turned on, it also holds Watchlist
  audiobook requests whose releases differ in narrator, because the Watchlist names none. Follow-ups: editing the first
  session of a read moves its inferred start and with it `updated_at`, so the 24-hour reopen can last longer (see the
  finish timestamp in the entry below); Audiobookshelf ingest still recomputes the gain of the session after each new one
  whatever recorded it, while upstream does so only for sessions entered by hand.

- **2026-12-23, upstream `c79c0a583..d977950a2`, 47 commits.** 28 conflicts. Migrations 0185 to 0190 (audiobook
  Up Next, Discover, xpointer failures, first published year range, title and series sort keys, AI job stalls)
  came in unchanged and recreate no constraint the fork widens. Fable ruled on the verdicts and the owner approved
  them. Opus and Codex each resolved one half and reviewed the other's.

  | Commit                                | Overlap                                  | Verdict     | Reason                                                                                                                                                                                                                        |
  | ------------------------------------- | ---------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `f60904b1a`, `b3fc81b4a`, `5342863bc` | `recordActivity`, recent-finish catch-up | Combine     | Upstream's on-hold guard, opening-session rule and session adoption. The fork keeps the 24-hour reopen, the clock-skew clause and the late-session attach. `meaningfulActivity` is gone; `activityStartedAt` marks a session. |
  | `ab055a951`                           | Narration dock                           | Wrap        | The app shell shows upstream's bars, read-along included. `MediaOverlayDock` is the control on reader pages only. `useNowPlayingOwner` allows one bar at a time: the player that played last, then upstream's order.          |
  | `96aad2e0c`                           | Sort keys, grid refresh, ABS sidecars    | Take + wrap | Sidecar titles go through upstream's refresh. `audio-convert.repository.ts` is listed as a writer that leaves sort inputs alone. Grids use `fork-grid-refresh.ts` (see the hooks table).                                      |
  | `c2b62e40f`, `0e98b1f7b`, `18c765317` | EPUB file routes                         | Wrap        | Upstream's passive-fetch check, inert headers, `%40` paths and filters on the fork's Range, validator, HEAD and 304 contract. `narrationContentType` applies to the media-overlay route only.                                 |
  | `b1f7ab70d`                           | `otherSeries`                            | Wrap        | Upstream's supplements run first, then `resolveOtherSeries` over providers and supplements. Upstream's `resolveSeriesMemberships` stays removed.                                                                              |
  | `fe556d8ee`, `8142ae303`, `652e5ce6f` | Watchlist, Web Serials                   | Keep both   | Discover recommends and saves; the Watchlist subscribes, tracks and grabs.                                                                                                                                                    |
  | `7b7582a3c`                           | `RequestSearchPanel.vue`                 | Wrap        | Upstream's form and sender. The fork keeps the monitor action and the reactive URL prefill; its language default is gone.                                                                                                     |
  | `2d4ee8d2b`                           | Peek                                     | Wrap        | Upstream's file picker. `story-guide-peek.ts` builds on upstream's `peekLocation`.                                                                                                                                            |
  | `d7f94aa8f`                           | Plus jobs                                | Wrap        | `forPipeline`, step groups and `thinking-limit` stay beside upstream's stalled-run limit.                                                                                                                                     |
  | `eef2a219f`, `e4016c7f6`, `f2646ec96` | Covers, Goodreads                        | Wrap        | Upstream's registry, co-authors and preferred medium with the fork's placeholders and bibliography access.                                                                                                                    |
  | `9e0ce834b`                           | Fork routes and nav                      | Take        | Off by default, and its guard denies every route it does not list. The guide tab is hidden for demo visitors.                                                                                                                 |
  | `397c5152a`, `03cecc428`              | Align patch, ONNX                        | Keep        | The fork's align patch and its `onnxruntime-node` 1.31.1 pin stay beside upstream's patches. Lockfile taken from upstream and regenerated.                                                                                    |
  | `fe556d8ee`                           | kepubify                                 | Replace     | Upstream ships Go 1.27.5 builds, so the fork's `.trivyignore` entries are gone.                                                                                                                                               |

  The other commits are plain takes. Owner decisions: more than 24 hours after a finish only an opening session or
  strong evidence opens a reread; upstream may infer a start for an Audiobookshelf read, which later Audiobookshelf
  dates then do not replace.
  The key `book.detail.details.peek` is upstream's and stays in place unused; do not delete it. The floating
  narration pill outside the reader is gone by owner decision, with its dragging, side and mini states. On the first boot upstream links stored sessions to reads and
  touches those reads, so Hardcover sync may push the affected books again once.
  The fork reads `reading_attempts.updated_at` as the time of a finish, and upstream's `inferStarts` now writes it too.
  A read that gets its missing start that way can be reopened for up to 48 hours instead of 24. The fix is a finish
  timestamp of the fork's own.
  Follow-ups: live Audiobookshelf sessions stored as `read` and counted twice beside imported history;
  `linkSessionsToRead` (never `inferStarts`) from `importUnlinkedRead`; `fetchUntrusted` over upstream's
  `safeFetchFollowingRedirects`; the permission on the Watchlist settings route and duplicate monitor clicks;
  other series for a Book Dock file whose series is embedded; narration preload on upstream's standby element; upstream's `findActingUser` for the
  Audiobookshelf, Watchlist and Web Serials jobs; the lazy dialogs in `App.vue`; an end-of-chapter sleep that upstream's read-along bar neither shows nor cancels; natural sorting and paged matching in the Watchlist.

- **2026-12-17, upstream `8ce8bae54..c79c0a583`, 61 commits.** 55 conflicts. Migrations 0181 to 0184 (CAWPILE
  ratings, PDF page bookmarks, KOReader chapter extractor version, magazines) came in unchanged and touch no
  constraint the fork widens. Fable ruled on the verdicts and the owner approved them.

  | Commit                                | Overlap                               | Verdict              | Reason                                                                                                                                                                            |
  | ------------------------------------- | ------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `ed9b66204`                           | Timing-index sentence sync and Listen | Keep + hook          | Upstream empties a playlist whose audio entries are all missing. A timing index has no audio by design, so `audioStoredElsewhere` skips that and returns no resources.            |
  | `4e1c3f472`                           | `AudioPlayOrderService`               | Take, ours unchanged | Upstream counts sibling encodings of one recording once. Ours still adds them. A count on the production library found 0 such books.                                              |
  | `9c308a187`                           | `EditionSyncHeaderStatus`             | Wrap                 | The page defers the sync check, so the header takes `useReadAloudSyncStatus` through a `status` prop.                                                                             |
  | `cff6c35d2`                           | Remote worker, edition sync           | Take                 | Protocol fields combined; the provenance type is `ReadAloudModel`. Timing indexes still ask for QuartzNet.                                                                        |
  | `000ee3a74`, `3181d1933`              | Progress event                        | Take                 | The fork event fires only after `saveProgress` really saved.                                                                                                                      |
  | `bfe58fc28`                           | `clockItems`                          | Keep                 | Upstream gives an unknown-length clip no time; ours gives it the rest of the section. Removal trial pending.                                                                      |
  | `ec6bb9bac`                           | Web Story Guide tab                   | Replace              | Upstream retired guide export, import, undo and publishing. `/story-guide-content` stays for Lectern and the tab, and deliberately differs from upstream's attested mobile route. |
  | `9a8a05650`                           | Plus review joins                     | Keep for now         | `applyReview` gets `AFTER_LAST_CHAPTER`, so Plus joins are unchanged. Adopting the stricter joins needs a bench run.                                                              |
  | `865efc30a`, `b3a7991aa`              | Plus review batches, nonfiction links | Adopt later          | Same bench run.                                                                                                                                                                   |
  | `ca81dc67b`, `d2ead3968`              | Plus in Hungarian                     | Take                 | Plus has no Hungarian case endings, so its results there are weaker. Accepted.                                                                                                    |
  | `d026dc4e6`, `b8ea2bfb9`              | Ask the guide, AI client              | Take                 | A different job from the planned Ask; timeouts are inherited.                                                                                                                     |
  | `a9b01a5ab`                           | Series, scanner, palette, ABS sidecar | Take                 | Palette links use `seriesLocation`. A sidecar that names an issue takes the book path, so it stays a magazine issue.                                                              |
  | `d29c601cb`                           | ABS covers, thumbnails                | Take + adopt         | Sidecar covers go through `openCoverImage` and `withoutPngText`. Baseline JPEG thumbnails stay.                                                                                   |
  | `490b1a5c2`                           | ABS cover refresh                     | Wrap                 | `BulkCoverRefresher.reExtractCover` has upstream's signature; a sidecar cover wins only where the library ranks it first.                                                         |
  | `7543318e6`                           | Details tab                           | Wrap                 | Upstream's layout with the fork sections. The fork's measured layout is gone.                                                                                                     |
  | `676960fb3`, `e2f022c40`              | `audiobookshelf` source               | Take                 | Labels added to `devices.ts` and `BookReadingActivityCard.vue`.                                                                                                                   |
  | `8016d23a3`, `342fca1a8`, `c713dc69b` | ABS SQL                               | Take + adopt         | `postgresTimeZone()` in `audiobookshelf.repository.ts`.                                                                                                                           |
  | `f1590741a`                           | Dashboard                             | Mostly replace       | The blur, stagger and shelf-delay tweaks are gone. The no-flash refresh and the status cache listener stay.                                                                       |
  | `40756c27c`                           | Notifications                         | Replace + wrap       | Watchlist buttons moved to `MonitoredReleaseActions.vue`. Fork types show the server's text.                                                                                      |
  | `cde66eb4f`                           | Requests                              | Take                 | Combined with batches and pairing.                                                                                                                                                |
  | `44af64f23`                           | Dependencies                          | Take                 | The align patch carried over to 0.2.19 unchanged; the epub patch is gone.                                                                                                         |
  | `db95b854e`                           | Postgres image                        | Take                 | Check the collation version before changing an existing deployment's image.                                                                                                       |

  The other commits are plain takes. After deploying, every existing story guide shows as outdated. Align 0.2.19
  excludes fewer pages (no guide, landmark, title or filename rules), so a timing index built with such an
  exclusion fails its quick rebuild once and gets one full alignment. Upstream removed many `/statistics/*` and
  `/user-statistics/*` routes: install a Lectern build that knows the new ones before deploying.
  Follow-ups: stricter Plus joins, batch keeping and the `links` list key with one bench run; sibling encodings in
  `AudioPlayOrderService` and edition sync's `findIndexSource` (it returns both files, so a timing index for such a
  book fails upstream's duration match and its position sync stops); MMS for timing indexes; the clip clock removal trial.

- **2026-12-06, upstream `9f59146e3..8ce8bae54` (v3.12.0 + 10), 16 commits.** 21 conflicts, plus silent
  breaks that merged clean but failed types (duplicate `coverVersion` props in `dashboard.ts`, duplicate
  imports and declarations in the dashboard service, series detail view and reading-attempt cache test,
  the fork `AuthorPortrait` Pick, the widened `StoryGuideAction` in the fork tab). Migration 0179 rebuilds
  `bulk_runs_kind_chk` (no fork value, no parking); 0180 adds nullable `read_aloud_jobs.audio_source_map`.
  Both came in unchanged. The lockfile was taken from upstream and regenerated with the fork's align
  patch beside upstream's new `@storyteller/epub` patch. Owner decisions: R14 Publish off, R23 option 2,
  R5 follow-up, no arda deploy before Absorb rows 2 and 3.

  | Row | Commit                   | Overlap                                | Verdict                           | Reason                                                                                                                                                                                                                                                                           |
  | --- | ------------------------ | -------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | R1  | `8ce8bae54`              | Audio and ebook progress sync          | Keep both                         | Upstream's mapped timeline runs only for a job's output EPUB. Storyteller EPUBs and timing indexes still take the fork clock and overlay source path.                                                                                                                            |
  | R2  | `8ce8bae54`              | Report parsing and job completion      | Outside                           | Edition sync's `parseAlignmentReport` call compiles through the new default argument.                                                                                                                                                                                            |
  | R3  | `8ce8bae54`              | Fork sync test mocks                   | Adapt                             | Fork fixtures gain `findReadAloudAudioSource`, `fileHash` and the stat `size`.                                                                                                                                                                                                   |
  | R4  | `8ce8bae54`              | Align patch                            | Keep                              | Players lay pieces end to end and map-less jobs still need continuity. See the patch section.                                                                                                                                                                                    |
  | R5  | `8ce8bae54`              | Timing-index sync                      | Open adopt                        | Index sync still lays pieces end to end. Next change: build an `AudioTimelineTrack` map from `provenance.sources` for upstream's `buildMappedAudioTimeline`.                                                                                                                     |
  | R6  | `d20998feb`              | Remote emissions vs local work folders | Outside                           | Emissions upload processed audio over HTTP. Fork rebuild test config gains `ctcServer: null`; docs keep both sections.                                                                                                                                                           |
  | R7  | `807cf407e`              | EPUB 2 nav id patch                    | Outside                           | The server never imports `@storyteller/epub`. An older index replay of a book with a `nav` page id falls back to full alignment.                                                                                                                                                 |
  | R8  | `fe5c63097`              | AI job request                         | Keep                              | The fork `forPipeline` line stays beside upstream's `firstBuildId`; bulk builds take the selected pipeline and estimate.                                                                                                                                                         |
  | R9  | `fe5c63097`              | Bulk build preview price               | Wrap                              | `PlusStoryGuideEstimator.totalCost` shares the Plus cost math with `estimate`.                                                                                                                                                                                                   |
  | R10 | `fe5c63097`              | Read-aloud module exports              | Keep                              | Union of upstream's `ReadAloudService` and the fork's worker exports. Bulk read-alouds get the fork worker hooks at dispatch.                                                                                                                                                    |
  | R11 | `fe5c63097`              | App shell                              | Keep both                         | Fork dialogs, narration dock offsets and narration stop beside upstream's read-aloud menu.                                                                                                                                                                                       |
  | R12 | `fe5c63097`              | Jobs reorder and request drawer        | Keep                              | Bulk-run rows open upstream's dialog; only edition sync and audio conversion reorder.                                                                                                                                                                                            |
  | R13 | `fe5c63097`              | Route inventory                        | Outside                           | The four `/books/generation` routes are missing from upstream's own inventory and gap baseline; the check fails on upstream main too.                                                                                                                                            |
  | R14 | `fca1cf3c6`, `44b68ecda` | Publish to Guide Hub                   | Keep off                          | `storyGuidePublishing.enabled` is set false by the fork tab availability module, so no card offers Publish or Copy link.                                                                                                                                                         |
  | R15 | `5caf66c1f`              | Story guide actions                    | Adapt                             | The fork tab guards with `isStoryGuideClientAction`; its menu never lists publish, copy link or how it works.                                                                                                                                                                    |
  | R16 | `5caf66c1f`              | Counts and card mark                   | Keep                              | Plus and BK guides are format 1, so counts and `hasStoryGuide` work. Counts in the tab header are an optional follow-up.                                                                                                                                                         |
  | R17 | `5caf66c1f`              | Status for non-builders                | Keep                              | Live check the tab's request count.                                                                                                                                                                                                                                              |
  | R18 | `6ea582dc5`              | Series, dashboard and palette covers   | Replace                           | Upstream's `versionsFor` gives the same token and also versions volume slots. The fork payloads from `b2377188c` are gone.                                                                                                                                                       |
  | R19 | `f92281164`              | Default destination folder             | Adopt / Keep                      | Batch filing uses `defaultFolderIn`. Watchlist inherits it through `submit`; Web Serials already applied the same rule.                                                                                                                                                          |
  | R20 | `ba350d6eb`              | Book `updatedAt`                       | Keep                              | No fork module writes genres, tags, authors or narrators. Unmatched ABS items retry after such an edit.                                                                                                                                                                          |
  | R21 | `3f9071531`              | Details cover                          | Replace                           | Take upstream's cover frame; the import keeps only `hasCoverPair`.                                                                                                                                                                                                               |
  | R22 |                          | Charts, docs, KOReader, regex budget   | Outside                           | Take upstream.                                                                                                                                                                                                                                                                   |
  | R23 | `8ce8bae54`              | Generated sync after metadata saves    | Wrap (fork-owned) + one-line hook | Edition sync's `metadata_only` proof refreshes recorded hashes. The hook: upstream's `generatedTimeline` cache key in `audiobook-ebook-progress-sync.service.ts` calls the fork's `generatedTimelineKey`. Read-aloud EPUB saves (`outputHash`) uncovered pending owner decision. |
  - **Absorb impact (fix in the absorb repo before deploying).** Row 2: generated read-alouds now report
    `enabled` even when durations differ, and Absorb stretches by the ratio. Row 3: `unavailable` with a
    null reason shows "No duration" in the Position sync sheet. Row 1: reordered tracks (an epigraph read
    at the end) highlight early because Absorb lays tracks in spine order. Optional: seed cover versions
    from series and dashboard payloads.
  - **Recorded, not fixed.** Upstream's generated sync needs exact `fileHash` matches, and
    `supportsGeneratedSync(...).catch(() => false)` reports `unavailable` on any error. A metadata save on
    the read-aloud EPUB turns generated sync off until rebuild; this `outputHash` coverage stays narrowed
    pending owner decision. `recommendation.service.ts` still uses
    `facesFor`, which is upstream's own.

- **2026-12-04, upstream `1b6847ee4..9f59146e3`, 54 commits.** 34 conflicts.
  Upstream migrations came in unchanged. The Story Guide tab now shows copy offers and pending
  imports above the content, and Restore, Export and Import in its own actions menu. It uses
  upstream presentation, permissions and dialogs. Copies, exports and imports carry V1 content.
  BK X-Ray returns its usual 404 without links. Plain content and current-book Peek continue to
  work, and a missing series lineage returns unresolved anchors.

  | Row | Commit                                             | Overlap                       | Verdict              | Reason                                                                                                                                         |
  | --- | -------------------------------------------------- | ----------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
  | T1  | `709cd0a3f`, `9f59146e3`                           | Story guide sharing           | Keep                 | Re-seat the fork pipeline, estimator and feature overrides. Read build stats on the basis artifact. The web tab uses upstream sharing actions. |
  | T2  | `42f85086f`, `d76495c90`                           | AI quota                      | Wrap                 | Keep runner grouping and coverage. Book Knowledge maps quota to HTTP 503.                                                                      |
  | T3  | `3c798fa2f`                                        | App info                      | Replace              | Use upstream app info and its update-check state in both workspaces.                                                                           |
  | T4  | `1666c87ed`                                        | Book changes                  | Replace              | Delete the fork smart-scope count cache. Announce fork writes outside upstream relays.                                                         |
  | T5  | `2a9e736b3`                                        | Work counts                   | Keep                 | Watchlist author monitoring reads the count through upstream entityCount. The palette retains fork rows.                                       |
  | T6  | `1d52fb655`                                        | Metadata relations            | Wrap                 | Use upstream replaceBookRelations with tags and keep the fork membership write.                                                                |
  | T7  | `47b69a99f`, `90edc80cd`                           | Volume tokens and specials    | Outside fork surface | Migration 0175 puts unplaced books last. Fork-owned SQL contains no copy of the old ordering expression.                                       |
  | T8  | `1d5ada3b6`, `44370f5c9`, `b84f716c3`              | Request import                | Adopt the method     | Pass the download into claimDestination at both placements. Await queuePlacedFile before settling the batch unit.                              |
  | T9  | `ea4e4e0ff`, `6ad6f9922`, `001f6dcc8`              | Release picker                | Wrap                 | Keep streamed and inspection-adjusted rankings, show the narrator and series chips, and add completed grabs as a tie-break.                    |
  | T10 | `e3c35d6ff`                                        | Book delete access            | Replace              | Use canDeleteBook in Details and cover menus, with the fork conversion action still available.                                                 |
  | T11 | `016c28cfc`                                        | Personal reviews              | Keep                 | Take the upstream personal review toggle in Details.                                                                                           |
  | T12 | `f44e009b5`, `7f9fda54f`, `69ed75aa7`, `083e9179d` | Cover cards                   | Keep                 | Keep the fork lazy overlay mount and keyboard focus classes. Take scroll pointer-event gating and menu pinning.                                |
  | T13 |                                                    | Reader and shell              | Keep both            | Retain narration and Peek, add the bookmark marker and build dialog, and clear all bottom controls with the toaster offsets.                   |
  | T14 |                                                    | Achievements and annotations  | Keep both            | Apply upstream achievement cutoffs to the ABS source and keep upstream annotation changes.                                                     |
  | T15 | `2dbb5979d`                                        | Lost library mount            | Wrap                 | Explain missing source errors using the request already prepared by the fork worker hook.                                                      |
  | T16 |                                                    | Dependencies and worker image | Keep                 | Regenerate the upstream lockfile with fork patches and tokenizers. Upstream now inventories the reading-history delete route.                  |
  | T17 | `17ffd73ef`                                        | epub.js                       | Keep                 | Take the upstream EPUB reader update.                                                                                                          |
  | T18 | `078bf6a2f`                                        | Write-back tags               | Keep                 | Take upstream metadata write-back tag handling.                                                                                                |
  | T19 |                                                    | Other upstream changes        | Outside fork surface | Take the upstream changes.                                                                                                                     |
  | T20 | `a2326b844`                                        | Hardcover half stars          | Outside fork surface | Accept half-star ratings on Hardcover via migration 0174.                                                                                      |
  | T21 |                                                    | Translations                  | Keep                 | Keep keys from both sides and drop revived readAloudSync keys the fork removed.                                                                |

  The audit of all 25 catalogs found 10 obsolete read-aloud sync messages in Swedish only.
  Six release fixtures in Requests, Watchlist and Web Serials now use a typed factory for the
  merged candidate shape, including narrator, series, edition, grab count and cover metadata.
  The fork's Story Guide tab sharing test now declares the signatures of its four mocks.
  With builds off, the tab's empty panel shows upstream's import hint, settings link and an Import
  button. The Story Guide Plus routes `GET` and `PUT /app-settings/story-guide` and
  `POST /story-guide-content/files/:fileId/peek` joined `uncovered-routes.fork.json` (174 routes).

  Audio conversion announces the committed file swap. Web Serials announces successful chapter
  marking and backfill after each write commits. ABS announces changes to imported attempts that
  do not reopen an attempt, and successful sidecar cover writes from the fork cover refresher.
  Upstream already relays ABS reopen and manual status changes through reading-attempt events,
  playback through progress events, and sidecar metadata extraction through metadata scoring.

  - **Follow-ups.** Carry Plus/BK extras and series state through copies, exports and imports.
    Re-measure smart-scope count speed on arda and add a fork cache only if slow. Build the worker
    image once to confirm tar 8 with the align patch. Watch Trivy with Mesa drivers.
  - **Live checks.** Open an obfuscated-font EPUB and play index narration after the epub.js update.
    Confirm that saving EPUB metadata still takes edition sync's metadata-only path. Check Watchlist
    auto-grab with abridged releases (-25) and series position mismatches, which now lower scores.
    The audit of fork counts against linked editions remains open.

- **2026-11-29, upstream `1b6847ee4`, 16 commits after v3.10.0.** Eight conflicts:
  `CommandPalette.vue`, `useCommandPaletteResults.ts` and its spec, `LibraryRowActions.vue`,
  `ai-client.service.ts`, `book-dock-finalize.service.ts`, `book-request.module.ts` and
  `request-import.service.ts`. Migration 0169 adds `libraries.read_only` (default false).
  Migration 0170 adds nullable `rating_exact` columns and new consistency CHECKs on
  `reading_attempts` and `user_book_ratings`. Neither rebuilds a CHECK extended by fork
  bootstrap SQL, so neither needs row parking. Both migrations came in unchanged.

  | Commit      | Overlap                                                                 | Verdict              | Reason                                                                                                                                                                                                                                                                                                                   |
  | ----------- | ----------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `50e4ea3d0` | Sidebar and smart scopes                                                | Keep                 | Accept upstream's import dialog and sidebar event. Fork sidebar entries and readers still use their own routes and state.                                                                                                                                                                                                |
  | `da0d73b2b` | Command palette                                                         | Wrap                 | Use upstream's permission-gated Dock search, pagination, rows and cancellation. Feed the library query to local and external providers, and put Dock row routing into the fork's shared location mapper.                                                                                                                 |
  | `e944953b0` | Dock finalization, batch import, Web Serials and read-along publication | Wrap                 | Library placement uses guarded Dock finalization or `GeneratedBookFileService`. Batch reuses `placeUnit`, which copies from protected hardlink sources. Web Serials checks the library before the engine fetches and before consuming the stream. It stages in app data and leases Dock paths during filing and cleanup. |
  | `e944953b0` | Watchlist picks and Convert to M4B                                      | Wrap                 | Watchlist checks the resolved destination before indexer work. Conversion guards input, output and recovery paths, excludes read-only books from conversion plans and bulk selection, and hides the book action.                                                                                                         |
  | `e944953b0` | Edition sync                                                            | Wrap                 | Edition sync writes the timing index beside the source EPUB. Capture and deletion use upstream's path write lease, and scheduler eligibility excludes read-only libraries. Existing indexes and the Whisper fallback keep playing on read-only libraries.                                                                |
  | `e944953b0` | Watchlist and Web Serials destination pickers                           | Adopt the method     | Apply the disabled option and translated read-only label from `RequestDestinationRow.vue`. The markup has no exported helper. The Web Serials preview chooses its default from writable destinations.                                                                                                                    |
  | `e944953b0` | ABS sidecars, read-along drafts and library menu                        | Keep                 | ABS reads library sidecars and stores covers in app data. Read-along draft changes use app-data paths. The library row keeps metadata re-extraction and takes upstream's file-sync lockout.                                                                                                                              |
  | `adb5f3302` | Audiobook chapter drafts                                                | Outside fork surface | Upstream chapter save conflict handling leaves the fork's chapter preparation and alignment contracts intact.                                                                                                                                                                                                            |
  | `1b46a8a8e` | Password login and fork session authentication                          | Keep                 | Accept upstream's case-insensitive password lookup. The fork's parallel session validation checks a session ID and a user ID.                                                                                                                                                                                            |
  | `dcb084d29` | Reading history and ABS sessions                                        | Keep                 | Upstream removes deleted-book history through its session-aware path. ABS still imports and links sessions during ingestion.                                                                                                                                                                                             |
  | `986025314` | Dock sidecar preservation and M4B notification                          | Keep                 | Use upstream's sidecar collision handling and join bookkeeping. The fork's event announces newly filed audio books after successful placement.                                                                                                                                                                           |
  | `245d5c7fc` | Scanner and ABS sidecars                                                | Keep                 | Upstream keeps same-stem sidecars with folder books. The ABS provider still understands folder-level `metadata.json` and cover files and applies its source precedence.                                                                                                                                                  |
  | `03ab26860` | Smart-scope reading progress, ABS and alignment                         | Keep                 | Upstream queries stored playback for audio-only books. ABS populates that playback state, and mixed-format books still depend on the fork's position projection.                                                                                                                                                         |
  | `17aba9e99` | KOReader authentication and fork progress hooks                         | Keep                 | Use upstream's header guard and throttling. The fork's KOReader changes handle reading activity after authentication.                                                                                                                                                                                                    |
  | `b7bbbfd4d` | Shell and theme                                                         | Keep                 | Take upstream's glow anchor and card spill. The fork's shell differences are independent of the glow controls.                                                                                                                                                                                                           |
  | `2596bebef` | Half-star ratings and Hardcover                                         | Outside fork surface | Hardcover sync now accepts half stars via migration 0174.                                                                                                                                                                                                                                                                |
  | `8095c7db5` | Annotation export                                                       | Outside fork surface | Upstream adds author names to its export contract.                                                                                                                                                                                                                                                                       |
  | `22d6ca8ac` | Mobile series filter                                                    | Outside fork surface | Upstream restores the mobile library filter independently of the fork's Watchlist and Web Serials series logic.                                                                                                                                                                                                          |
  | `b77477751` | OpenCode and Book Knowledge AI connections                              | Wrap                 | Build requests using upstream's `run.target` to preserve provider and session headers across retries. Preserve per-request temperature for the fork.                                                                                                                                                                     |
  | `1b6847ee4` | Translated catalogs                                                     | Keep                 | Auto-merge the four catalogs. Cross-check newly introduced translation keys against merged English.                                                                                                                                                                                                                      |

  The palette component's test double now exposes Dock state. The permission catalog test
  already counts through `grantingPermissions()`, and the Watchlist release fixture still
  satisfies `ReleaseCandidateItem`. Both specs pass.

  - **Follow-ups.** List the parent directory in request import only when the download is a folder
    (`root === localPath`). Treat only `ENOENT` as absent in index cleanup.
  - **Edition sync header, adopt the method.** Use upstream's translated read-only reason when the
    book has no timing index. The header suppresses the start announcement for read-only libraries.

- **2026-11-28, upstream v3.10.0 (`51a91d515`), 43 commits.** 34 conflicted files. Upstream added series
  units (`series_unit`, `series_volume_index`, `seriesUnitClassFilter`, migrations 0166 and 0167, a comic
  unit backfill at boot), per-medium download categories (`categoryForMedium`, `grabMedium`, 0163),
  request uploads (`source 'upload'`, `isOwnedByBookOrbit`, 0168), a per-book advisory lock for reading
  attempts (`bookTransaction`, `AttemptTransaction`), the library reading threshold for first reads, a
  dock exit seam (`onOwnedFileExit`), the editorial grid-card hover (`BookCardHoverPanel`,
  `useLongPress`, `BookCardLabel`), `progressPercentLabel`, permission labels through i18n keys,
  `file_format_snapshot` (0164), a page annotation format (0165) and pnpm 12.23.0. Migration 0168 rebuilds
  `book_request_downloads_source_chk`, which the fork extends with `shelfmark`: parking (see "Schema
  decoupling") parked 7 rows on the live copy and the Shelfmark bootstrap restored all 7 at boot. 0165
  and `upload_sessions_target_kind_chk` hold no fork value. The 59 verdict rows were checked twice (Opus,
  then Fable); the owner took Fable's recommendation on all 11 owner decisions.
  - **Replace.** The fork copy of `isContinuationVolume` in `request-import.service.ts` is gone for
    upstream's `release-plan` one. The fork `isTouch` branch and `isPrimaryClickAvailable` in
    `BookCoverCard.vue` went for upstream's click and touch handling. Watchlist cards
    (`MonitoredWorkCard.vue`, `MonitoredReleaseRow.vue`) use upstream's `useLongPress` with
    `consumeClick()` in place of vueuse `onLongPress` and a hand-made click-swallow window; a pointerdown
    wrapper skips the timer when the item cannot be picked, and long press is now touch only, as
    upstream's is. The pnpm pin row is gone: both Dockerfiles equal upstream at `pnpm@12.23.0`, and
    `services/novel-sources/Dockerfile` installs the same pin instead of `corepack enable`. The fork
    `novel_sources` CI job no longer passes the removed `pnpm-version` input.
  - **Wrap.** Held batch units now hear the dock through upstream's `onOwnedFileExit`:
    `batch-unit-filing.service.ts` `watchDockExits` reads the units waiting on those dock files
    (`findUnitsAwaitingDockFiles`), marks a filed unit filed, and sets a discarded unit `failed` with
    "Discarded in the Library Dock" and no dock file. The batch retry button and `BatchUnitList` moved out
    of upstream's rewritten `RequestDetailPanel.vue` into the fork `BatchRequestSection.vue`, mounted with
    one line after `RequestStatusCard`; the file's `-w` surface fell from 54/9 to 18/8.
  - **Adopt the method.** The fork's shared `handOff` takes `mediaKind` and computes
    `categoryForMedium(config, grabMedium(mediaKind, grab))`, so batch, Watchlist and web serial grabs file
    under the per-medium category; the batch grab passes its media kind. Deluge keeps `selectFiles` and
    then applies `release.category ?? config.category`. `download-removal.service.ts` `sharedLeft` returns
    early on `isOwnedByBookOrbit`. Torznab keeps the fork caps cache and adds upstream's MAM VIP flag.
    `recordActivity` and `importUnlinkedRead` run inside `bookTransaction`. The ABS pull applies the
    library reading threshold before it opens a first read (see the ABS overlay). `findOwnedVolumes`
    filters with `seriesUnitClassFilter(..., 'volume')`, so the Watchlist no longer counts a chapter as
    an owned print volume. Web serial chapter imports are filed as chapters (see the Web Serials overlay).
    The story guide tab uses `progressPercentLabel`, so 99.6% no longer reads 100%. The Watchlist work
    title uses `BookCardLabel`. The three fork permissions have i18n labels
    (`adminFeature.userForm.permissionLabels`), without which the user form showed raw keys.
  - **Keep.** `BookCoverCard.vue` keeps the fork's lazy overlay mount (`overlayReady`, revealed on
    `pointerenter` and `focusin`, and by `revealTouchOverlay` on long press), click-outside only while
    open, the root tab stop and no `will-change`; upstream's four hover classes use
    `group-focus-visible/card` and `group-has-focus-visible/card` instead of `group-focus-within`, so a
    mouse click does not leave the panel open. ABS `ingestSessions` keeps linking at insert (upstream's
    `linkDatedStats` only links unlinked rows on a unique date). A batch whose release mixes comics with
    other units is filed under the default category even when only comics are picked. `normalizeIsbn`
    is unchanged.
  - **Review fixes (Fable ruled, Codex fixed, a second Opus pass found nothing).** The ABS status
    watermark advances while a first read is held, so a held book leaves the 30 s hot tier after one run.
    The gate covers `want_to_read` as well as `unread`, which is upstream's "no active and no completed
    read". `durationMs` on `[web_serials.mark_chapter] [fail]` and `[book_request.batch_dock_exit] [end]`.
    `request-batch-import.service.ts` refuses an upload attempt on a batch request (row 14 below). Dead
    `changeListeners` scaffolding removed from `RequestDetailPanel.batch.spec.ts`. The root
    `typecheck:client:fork` script (see the conflict surface).
  - **Row 14: uploads on a batch request.** Upstream's upload routes accept a batch request; the fork UI
    hides the upload because `canGrab` excludes batches, and only the request's fulfiller can call the
    route. The batch import now throws `BadRequestException` for an attempt with `source 'upload'`;
    upstream's `failImport` marks the attempt and request failed and its `discardFailed` deletes the
    staged upload. The batch cannot then be retried, because retry reads the latest attempt and that is
    the upload. Refusing at upload start needs one line in each of two upstream controllers and stays an
    owner decision.
  - **Recorded, not fixed.** The ABS gate reads the raw library reading threshold, not upstream's clamp
    to the finish threshold; it differs only for a library whose reading threshold is above its finish
    threshold. A dock discard while a unit is still `placing` counts as placed (narrow). A unit discarded
    in the dock is `failed`, and "Retry import" places it again. KOReader page stats can open a reread the
    day after an ABS finish on the same record; that is upstream behaviour for every reader. Authz e2e:
    45 of 46 pass; the fork-permission allow-path case (30 vs 33 permissions) was already red before this
    merge, and 18 fork routes were added to `uncovered-routes.json`.
  - **Merge hazards fixed.** Crowdin re-added fork-removed `readAloudSync` keys to de, es, ru, uk (fork
    side taken) and pl (pruned to the keys in en.json). The shelfmark adapter fixture gained
    `audiobookCategory` and `comicCategory: null`; seven fork `recordActivity` test calls gained
    `readingThreshold: 5`.
  - **Absorb impact (fix in the absorb repo).** Codex reviewed Absorb `7ea2a27e` against this merge: 5
    breaks, 27 behaviour changes. The phone theme PUT drops `glowTexture`; series sort, previews and gaps
    ignore units and runs (`seriesVolumeIndex`, volume counts that exclude chapters); duration edits on a
    session whose file was deleted (`bookFileId` now null). The fifth, the 0168 rollout blocker on
    Shelfmark rows, is answered by parking, verified live.
  - **Tests and live run.** verify:fast green with the fork script; server 28,266 passed (1,488 files),
    client 12,739, read-aloud worker and novel-sources 103; architecture allowlist and library-scope
    guards pass. Live on a copy of the dev DB with outbound integrations off: 0163 to 0168 applied
    (ledger 171, no fork hashes), Shelfmark rows restored and the CHECK holding `upload` plus `shelfmark`,
    every fork bootstrap ran, and `findFirstReadGatesForBooks` (3,000 books, 6 ms),
    `findUnitsAwaitingDockFiles`, `findChapterUnitBackfillBookIds` and `findOwnedVolumes` ran against
    Postgres. 213 parameter-free GET routes: 179 OK; the rest were missing query parameters, OPDS Basic
    auth, upstream's `@RequireAppAttest()` routes and "run a cover sweep first". A Watchlist request
    (26) was closed by an upload: held for review by verification, filed from the dock, request
    `available`, attempt `imported`, with no download client involved (row 59). The live copy's 15 web
    serial chapters are CBZ in a library without path rules, so neither backfill touches them; they read
    as volumes, as before the merge.
  - **Follow-ups (each its own change).** Move fork admin routes into a fork admin controller and
    re-run the authz e2e (done, see "Fork admin controller and authorization matrix split"); fork authz
    probe rows for the three fork permissions and a fork-owned gap baseline file (both done, same
    section); find why the client typecheck peak grew; re-measure `BookCoverCard` scroll cost against
    upstream's overlay before deciding on the lazy mount.
  - **Follow-ups landed.** ABS read import extraction, conflict-surface reductions, batch discard
    handling, transactional chapter marking with a backfill flag, and narration controls centred
    within the reader content wrapper.
  - **Finding 1 dismissed.** Legacy dock discards stored as `failed` cannot exist because the
    2026-11-28 merge was never deployed and the dev database holds none.
- **2026-11-24, upstream `6905a755e`, 43 commits.** 23 conflicted files. Upstream groups linked books as
  editions of one work (`book_links`, edition strip and table, "Formats" card heading, per-work counts
  through `workKeySql`, an "Other editions" duplicate scan, migration 0162 with `edition_name` and
  `original_published_year`), idles background workers behind `IdlePoll`, opens cards, rows and tiles in
  a new tab (`ActivateLink`, `useOpenInNewTab`), moves the read-aloud worker to the `@storyteller/*`
  packages, splits scan Phase 3 into `readRegisteredMetadata` for the OPDS file repair, emits
  `audiobook.progress-changed` for StoryGraph and estimates audiobook progress while a track is
  unmeasured. Migration 0162 widens three upstream `*_kind_chk` CHECKs and touches no fork CHECK or
  bootstrap SQL (no parking). Verdicts per "Reviewing changes" rule 5:
  - **Replace.** `server/bin/kepubify/*`: upstream's rebuild is byte-identical to the fork's Go 1.27.4
    binaries, so the divergence and its "Propose upstream" entry are gone. `audiobook.module.ts` is
    upstream's again (it now imports `AchievementModule` itself); `audiobook.service.ts` takes upstream's
    required `AchievementEventsService` and drops the fork's `@Optional()`.
  - **Keep.** The fork's `book.progress-changed` emit from `putPlaybackState` stays beside upstream's
    narrower `audiobook.progress-changed` (`{ userId, bookId }`, StoryGraph only): alignment needs
    `bookFileId`, and the ABS push, Hardcover, achievements and `scan.gateway` listen to the fork event.
    `AUDIO_POSITION_DERIVED` in `saveAudioProgress` stays too, since upstream emits only when the rounded
    percentage changes. Upstream's unmeasured-track estimate (capped at 99) is not adopted by the
    whisper projection or the ABS push, which need exact seconds, and the fork emit fires only on a
    measured percentage (`measured && isStoredPercentageChanged`), as it did before the merge, when an
    unmeasured book kept its previous figure; otherwise Hardcover would be sent a guess. The editions grouping is the complement of the
    same-record model, not a replacement: formats stay in one record, separate editions use upstream's
    links, which the fork never removed. No fork module reads `book_links`.
  - **Merge hazards fixed.** `workers/read-aloud/src/rebuild.ts`, `rebuild-metadata.ts` and
    `test/rebuild.test.mjs` resolve `@storyteller/align` and, through it, `@storyteller/epub` (and its
    yazl, yauzl-promise and xmldom); the old names would have failed at module load. The Watchlist
    Amazon probe calls `amazonRequestHeaders(cookie)` after upstream dropped the referer argument. In
    `scanner.service.ts` the fork code git carried into `readRegisteredMetadata` needs `organizationMode`,
    a required parameter placed before upstream's optional `regexContext`; upstream's OPDS repair
    (`refreshRegisteredFile`) passes the library's mode with one added line, so the repair selects
    sources exactly as a scan does. Leaving the providers out of the repair was tried and rejected in
    review: it promotes `embedded` to the leading source, so a changed EPUB overwrote metadata.json
    fields (authors, genres, series) and the new file stamp then hid it from later scans. With the
    providers in, an unchanged sidecar is never flagged changed, so the repair reads nothing a scan of
    the same change would not, with one difference: upstream's repair flags a file changed on an
    inode-only replacement (same size and mtime) where a scan would not, so a regex library may re-read
    an unchanged metadata.json or re-import an unchanged cover.jpg. That is idempotent. In a regex
    library an unreadable metadata.json falls through to the EPUB, as it does on a scan.
    `importProvidedCover` takes `{ id, primaryFileId? }`. The batch retry (`book-request-batch.service.ts`) and the
    batch hold (`request-batch-import.service.ts`) emit `BOOK_REQUEST_DOWNLOAD_QUEUED`, because the
    download monitor now idles at 60 s until woken; upstream's own emit already sits in the fork's
    shared `handOff`, so batch grabs wake it too. The command palette keeps the fork's `select()` and
    takes upstream's click, aux-click and Ctrl/Cmd+Enter handling; the location mapping moved into
    `itemLocation` in `useCommandPaletteResults.ts`, which `activate` also uses, so Watchlist, web serial
    and Hardcover rows open in a new tab as well. Crowdin re-added the fork-removed `readAloudSync` keys
    to hu/ru; they were dropped again (this recurs every sync).
  - **Latent, recorded.** `0100b9037` holds an older edition filed against a newer edition's request
    by ISBN and year; fork batch rows and Watchlist requests carry no ISBN, so it cannot fire today.
    If batch rows ever carry ISBN and year, null them in the `batch-unit-filing.service.ts` call.
    `3c9c0e8db` now rewrites cover-page geometry on cover replacement, still inside the edition sync
    "metadata-only" contract (image-only pages fingerprint as empty text). Audio conversion's
    `requestMetadataFetch` inserts into the metadata queue without the orchestrator's wake, so that step
    can wait up to 60 s more; upstream exports no public wake. A batch retry that lands within 15 s of
    the monitor's last resume sweep waits up to 60 s even though it emits the wake (the sweep window is
    skipped, `completed` is not an active status, and the poll backs off); no data is lost, and fixing it
    needs either a one-line upstream edit in `onDownloadQueued` or a fork-side status change, so it is
    deferred. Upstream now stores the unmeasured estimate in `audiobook_progress.percentage`, and two fork
    readers still read that column: the ABS pull's first comparison (`syncedProgressAt` null, push off)
    can skip one newer remote position against a stale estimate (deferred: compare on the measured
    timeline), and the alignment projection decided "finished" from the stored percentage. The live run
    showed Kobo sync reads a projected 100% as Finished, so that one is fixed here: `projectAudioToEbook`
    measures the position against the file timeline and trusts the stored percentage only above 99,
    which an estimate can never reach (`UPSTREAM_ESTIMATE_CEILING` mirrors upstream's private
    `ESTIMATED_PERCENTAGE_CEILING`; a test reads `audiobook.service.ts` and fails if upstream changes
    it). A read status is not used: under the same-record model it is shared with the ebook, so a
    relisten of a read book would trust a stale estimate. KOReader never sends a finished status. The
    fork's `audio-convert.utils.test.ts` stall test ("faststart pass") is timing-flaky (about 1 run in
    3 in isolation); `audio-convert/` is untouched by this merge.
    Also deferred: an estimate followed by an equal measured figure emits no fork event.
  - **Follow-ups (each its own change, live-tested).** Rule 5 asks for adoptions in the same merge;
    these are deferred because each needs wake wiring and its own live run: adopt `IdlePoll` in `audio-convert-queue` (2 s) and `web-serials-job-runner` (3 s); audit fork
    counts that sit beside upstream's per-work counts; `ActivateLink` on Watchlist author and work
    cards; `description-content` in `BookSynopsis.vue`; the mobile no-zoom rule on fork search inputs
    and `MonitoredVirtualGrid.vue`; rename the edition sync "Sync # editions" copy to formats; the batch
    retry wake above; a public metadata-queue wake for audio conversion. Done in this merge instead: the
    Watchlist local author search and its monitor-modal fallback count works (`workCount ?? bookCount`),
    so linked editions no longer count twice, and the palette's fork rows have `itemLocation` and
    new-tab tests.
  - Fork spec drift: `CommandPalette.spec.ts` (`itemLocation` mock), `NeglectedGemsWidget` and
    `HighlightOfTheDayWidget` specs (`RouterLinkStub`), `BookEditionsCard.spec.ts` ("Formats"),
    `DetailsTab.audioConvert.spec.ts` (`useDeleteBook` editions), `AuthorTile.spec.ts` and three
    `BookCoverCard.spec.ts` cases that now hover first, as the fork card mounts its controls on hover.
    Upstream's own `AuthorDetailView.spec.ts` prints an unhandled `refreshLibraries is not a function`
    (its `useLibraries` mock predates `useLibraryCountsRefresh`); not ours.
- **2026-11-19, upstream v3.9.0 + 9 (`c1dd6b4f1`), 40 commits.** 55 conflicted files. Upstream added AI
  providers, story guides and photo scans; a Jobs area (`JobSourceRegistry`, `JobChangesService`, the
  `/jobs` socket, `bulk_runs`); a rebuilt request drawer, release picker and request list with views,
  search and bulk actions; per-library docks and the "Library Dock" name; stored read-along timelines
  and a timeline built from the audio a clip reaches; worker path mapping; a `display` cover variant;
  per-user hidden libraries; genre and tag pages; and name-key expression indexes. Migrations 0145 to
  0161 touch no fork CHECK constraint (no parking). Verdicts per "Reviewing changes" rule 5:
  - **Replace.** `ssrf.utils.ts` is upstream's again (fork `isLinkLocalAddress` deleted, the self-hosted
    URL check uses `isLinkLocalOrMetadataAddress` and throws `LinkLocalAddressException`). The cover
    stack and tint use upstream's `display` variant. The `main.ts` PDF prefetch went (upstream's
    `prefetchPdfReader`; the fork's imported a package upstream removed). `BookReadingActivityCard.vue`
    is upstream's. The request list column and overflow hunks went for upstream's `colgroup`.
    `seriesMembershipsFromForm` went for upstream's server-side `withPrimarySeries`.
    `RequestRowActions.vue`, `RequestDownloadProgress.vue` and `pairRowActions` are deleted with upstream.
  - **Wrap.** The track-boundary clip guard is now `clockItems`, an adapter that feeds the
    `itemDurations` clock to upstream's `locateItemByNarratedSeconds`, `timelineSecondsToNarratedSeconds`
    and `narratedSecondsToTimelineSeconds` (upstream's lookup still treats an unknown-length clip as
    open-ended). An unreadable download keeps the fork's two-path message and `readdir` check, thrown as
    upstream's `ClassifiedImportError` `DOWNLOAD_UNREADABLE` with `meta.path`, from the batch import too.
    The bulk cover re-extract runs as upstream's bulk run; `BULK_COVER_REFRESHER` gained an optional
    `prepareBulkRun` hook that `BookReExtractCoverBulkHandler` calls (8 lines added, 6 removed in
    `book-bulk-run-handlers.ts`), and the ABS service answers with upstream's `locked` / `no-source`
    outcomes and enqueues the cover reconciler. The fork's early app-info response was replaced by
    upstream's update-check state in the 2026-12-04 merge.
  - **Adopt the method.** The "never grab a batch" rule is one condition in upstream's
    `actionReaches('pick')` (`requestSelection.ts`), with `kind` on `BookRequestSelectionEntry` filled by
    `selectMatching` from `batches.findKinds`, replacing three scattered checks. `findPortraitCandidates`
    matches through `normalizeMetadataTextKeySql` and so uses `authors_name_normalized_key_idx`
    (`findIdByNormalizedName` does not: the indexed key can pick a different author than the
    punctuation-insensitive match, e.g. "JRR Tolkien" vs "J.R.R. Tolkien"). Edition sync's admin status
    reads `lastKnownHealthState()`; gating calls keep a fresh probe. Every fork long-running job registers as a Jobs source
    (`*-job-source.ts`, `*-job-page.repository.ts`, bootstrap indexes) and the fork pages follow the
    Jobs push through fork `followJobType`, with upstream's 15 s fallback only while the socket is down,
    in place of their 2 to 10 s polls: Web Serials downloads (`web-serial`), Convert to M4B
    (`audio-convert`, automatic conversions read as ownerless), edition sync index builds
    (`edition-sync`: one row per book, pinned books in claim order ranked over what the viewer can
    see, one backlog summary row as upstream's metadata queue does, Cancel only for the book being
    built), Watchlist updates (`watchlist-fetch`: the latest fetch per monitored author, owner-only,
    from the existing `fetch_state` columns plus nullable `fetch_queued_at` / `fetch_started_at`;
    state notifies are folded to one per owner per 10 s because upstream's gateway sends state events
    to the whole type room), the cover thumbnail backfill (`cover-thumbnail-backfill`, one row, Cancel
    stops the run and leaves the switch alone), Audiobookshelf sync (`audiobookshelf-sync`: the
    running run from memory plus the last full, reconcile or poll outcome from nullable
    `last_run_finished_at` / `last_run_kind` / `last_run_error`, which the 30 s hot tier never writes)
    and Whisper alignment builds (`whisper-alignment`, unalignable books settle in History and Retry
    runs only when files or settings changed). A batch download keeps upstream's `request-download`
    row: the optional `REQUEST_DOWNLOAD_JOB_DECORATOR` (3 lines added, 2 changed in
    `request-download-job-source.ts`, 3 in `book-request.module.ts`) lets
    `BatchDownloadJobDecorator` set kind `batch`, a `batch-downloading` phase, and "N of M in Library
    Dock" during the import. `packages/types/src/jobs.ts` gained 11 lines (7 job types, 4 view
    permissions; each source checks its own permission, so a view permission opens no other type).
  - **Keep.** Thumbnails stay on the fork's baseline options: upstream's `mozjpeg: true` is
    progressive, which upstream #782 found some OPDS clients cannot decode. Local work folders stay
    beside upstream's `READ_ALOUD_PATH_MAP` (both translations apply once; scratch is upstream's tmp
    folder). The picker keeps streamed search, ranking overrides, background inspection, the origin
    chip and batch grab; the drawer keeps batch units, batch import retry and the Shelfmark chip rules
    (now in `releaseMeta`); the list keeps batch rows. The Watchlist badge, the `#tabs` slot and
    `canFold` (now counting upstream's `#below` strip), the placeholder toggle, and the
    `BOOK_DOCK_BOOKS_FILED` emit stay. Fork queries (Watchlist ownership, edition sync, ABS) do not
    honour hidden libraries. `findFaceRows` computes `primaryFormat` and upstream's new
    `primaryReadAlong` in JS from the fork's format-priority ranking, not upstream's SQL join.
    Merge hazards fixed: `hasUpstreamActiveJobs` counts a queued read-aloud job only when upstream could
    claim it now (not paused, not cancel-requested, `next_attempt_at` reached; upstream 0153 `paused_at`
    would have made edition sync yield forever); the batch import rechecks its claim after a filename
    collision and before marking the attempt imported, `settleAvailable` fails in-flight attempts like
    upstream's manual fulfilment, and a batch retry clears `failureCode`; the batch import writes
    `failureCode: 'removed'` like the single import; `setupOverview.requests.kinds.shelfmark` exists;
    the Watchlist settings entry sits directly above Requests again (upstream's Setup entry landed
    between). One upstream bug is patched in passing at the owner's request: the list row passes its cover ratio to the artwork (see "Propose upstream"). Fork spec drift: `placeholder` in `audio-cover-embed.spec.ts`, `decidedByName` and
    `primaryReadAlong` in fork fixtures, `scratchDir` in the worker rebuild test, the scanner
    provider-cover test moved onto `makeService` (its positional args had shifted again and it would
    have passed vacuously), and the command-palette "all" count (upstream's Library Dock settings
    keywords now match "final"). `pnpm-lock.yaml` was rebuilt from upstream's (the textual merge was
    broken). Surface: 271 modified upstream source files, 10,613 semantic lines (was 271 / 10,603; 10,595 before the Jobs hooks).
    Verified: `verify:fast` green, server 26,524, client 12,160 and worker 150 tests green, and a production client build. Live run on a
    copy of the dev database (`bookorbit_merge`, outbound integrations blanked): migrations 0145 to 0161
    applied, the server booted with every fork bootstrap column and index created, all 18 job types
    answered in every view and scope, queue paging returned each row once in order, the `/jobs` socket
    pushed a fork type's change, and 248 of 314 callable GET routes returned 2xx with no merge-caused
    5xx. The live run found one bug every SQL-text test had passed: the Whisper alignment queue ordered
    by a bare `0`, which PostgreSQL reads as a select-list position, so the whole Jobs Queue view
    returned 500 (now `0::integer`). Not exercised live: the bulk cover run against an Audiobookshelf
    library, real downloads and imports, a real index build, and the client in a browser.
    A five-area Opus review of the whole fork followed, before the commit. Fixed in the merge: the ABS
    bootstrap no longer drops `bm_audible_id_idx` (upstream's migration 0158 now creates an index of that
    name; the fork had dropped its own old one by that name on every boot since August) and restores it
    only where a sibling index proves 0158 ran; the Whisper progress listener returns at once when the
    feature is off and probes for a ready alignment before doing any other work; a failing Web Serials
    job (and CBZ finalization) can no longer leave an unhandled rejection that exits the process; a Web
    Serials job move takes the per-user quota lock; the unread Web Serials heartbeat writes are gone (the
    column stays); a batch request is refused up front when its request has no destination library;
    the reader's `cancelScheduled()` clears its timer handle, so narration saves resume; and the ABS
    settings are re-read past the cache after a sync, rescan or clean-up. Deferred from that review, each
    as its own change: batch imports send none of upstream's notifications (`failDownload`,
    `notifyBookAvailable`) and leave `importedAt` unset; the Watchlist's `findIdByNormalizedName` ignores
    accents and disagrees with the fork's two other author keys (fix the key, then index it from the
    monitored bootstrap); narration chapters are one global slot any open reader overwrites; the sidebar
    Watchlist badge is fetched once and survives a sign-out; the Watchlist release stream is not aborted
    on leaving a work; the ABS pull maps positions with its own track order, not `AudioPlayOrderService`;
    release checks and catalog syncs are capped at fixed hourly batches; the command-palette title
    prefilter has no minimum length; `findFaceRows` loads every file row of a page's books; Convert to
    M4B's stall timer resets on any ffmpeg output (upstream counts only real progress) and its
    reference moving could use upstream's `retireFile`; the ABS client could connect through pinned
    `safeFetch`; `epub-zip-range.ts` duplicates upstream's `openEpubZipEntryRange`; several fork API
    wrappers could sit on upstream's `ApiError`; the Watchlist views could use `useCoalescedRefresh` and
    virtualized rows; four unused `monitored.*` strings, the revived `MediaScrubber.vue` extras, the
    uncalled `/monitored/books*` routes and a few unread returns are dead; and Web Serials admin install
    routes accept API keys while batch requests skip the self-serve cap (owner decisions). Known
    leftovers: a Jobs cancel on a batch download cancels the whole batch request; no fork job type offers `dismiss` in Jobs; the Jobs cancel confirmation is generic, so stopping an index build (which ends the whole run) and cancelling a batch download (which cancels the batch request) are not spelled out there (a per-row description would take 5 lines in upstream's `JobsActivityView.vue`); Watchlist and Audiobookshelf state events still reach every viewer of the type (an owner-scoped state option would take about 10 lines in upstream's `jobs.gateway.ts`); a Postgres trigger turns failed index rows stale without a Jobs notify; each Retry from Jobs recomputes the edition sync queue position; a request with auto-grab off is not counted in upstream's "awaiting manual
    pick" view; the reader's narration handoff waits at most 5 s for the book fetch; `ensureAppInfo`
    refetches on each call while the update check never resolves; a paused queued read-aloud job reads
    "Queued" in the fork's read-aloud row; `EpubService.extractSpineText` still buffers a spine
    document with no size bound (upstream's `BOOK_TEXT_LIMITS` could be adopted); the ABS client and the Web Serials engine fetches do not pin the resolved address (`safeFetch` `pinResolvedAddress`).

- **2026-11-14, upstream v3.8.0 + 6 (`c77966cc5`), 18 commits.** 17 conflicted files. Upstream added
  API keys (`api_keys`, `ApiKeyPolicyGuard`, `@InteractiveOnly` / `@KeyReadSafe`, `principalCacheKey`)
  and routed every requester library decision through `LibraryScopeService`; the TorBox cloud client
  (local staging, `stagedClientDir`); removal of finished usenet jobs after import; keeping finished
  torrents seeding when a request settles; named KOReader devices on sessions and highlights; ISBN
  candidates read from a book's text; and a concurrent scanner (`registerCandidate` +
  `readCandidateFiles` under `pipelineWithConcurrency`, audio lengths read in-process).
  Shelfmark and TorBox coexist in every `DownloadClientType` map (Shelfmark stages nothing, never
  deletes remote, never removes completed); upstream's generic apiKey check replaced the fork's
  Shelfmark credential branch. `download-removal.service.ts` runs the fork's shared/extended-torrent
  rule, then upstream's `keepsSeed`, then `detach`; an explicit `removeAttempt` applies only the
  shared rule, as upstream lets an operator remove a finished torrent; `cleanupStagedClientDownload`
  keeps a staged copy another unsettled attempt shares (`existsOtherForClientKey` gained a
  `statuses` argument). The scanner threads `reextractMetadata` into `registerCandidate` and
  `organizationMode` into `readCandidateFiles`, keeps the `processCandidate` wrapper for the fork's
  call sites, and keeps `!selfWriteInProgress` on upstream's new audio probe block. `auth.service.ts`
  keeps the parallel session/user lookup and returns upstream's `credential`. The read-aloud worker
  `Dockerfile` is upstream's again (same Debian upgrade fix as `be24a4255`).
  API-key adaptation of fork code: `LibraryService.verifyUserAccess` -> `verifyAccess` in Web Serials;
  the edition sync book list, count and retry take `LibraryScopeService.visibleIdsOrAll` (the
  `WANTING_USERS_CTE` fan-out is on upstream's `library-scope-guard.test.ts` allow-list); the Watchlist
  summary cache uses `principalCacheKey`; `MonitoredGateway` authenticates through upstream's
  `AuthenticatorService.authenticateSocket` and refuses API-key sockets (fetch events carry the
  owner's full scope), so `MonitoredModule` no longer registers its own `JwtModule`. Fork routes are
  stricter than upstream's own credential routes: `@InteractiveOnly` on ABS settings PATCH/DELETE and
  `test-connection` (it would send the stored token to a caller-chosen host) and Web Serials settings
  PUT; `@KeyReadSafe` on the Web Serials `print-state` POST. `isbn13To10` in the Hardcover edition
  evidence moved to upstream's `isbn10FromIsbn13` (which also checks the ISBN-13 checksum).
  Migration 0142 recreated `download_clients_adapter_type_chk`; the Shelfmark row was parked (dev DB
  ledger 143 -> 147). The 156 fork routes (fork controllers plus fork routes in upstream's cover,
  scanner and book-request controllers) are in the authorization matrix gap baseline
  `uncovered-routes.json`, taken from the live labels, so upstream's "every route is inventoried or in
  the gap baseline" check passes. Run the suite with an empty `SETUP_BOOTSTRAP_TOKEN` (the dev `.env`
  token makes setup fail with 403). Known leftovers: the suite's "proves allow-path for each
  permission" test fails, as it has since the fork added `audiobookshelf_sync`, `edition_sync` and
  `web_serial_access`, because no inventoried route carries them. A post-merge review (five lenses,
  verified by a senior pass, fixed, re-reviewed) then tightened fork access to upstream's levels:
  the sidecar-first single-book cover re-extract, `re-extract-metadata` and alignment build/cancel
  now need editor access to the library. A staging client (TorBox) is no longer held back by the
  shared-torrent rule when an earlier request already imported the same item. `startScan` accepts
  upstream's boolean `forceFullScan` again, so upstream e2e specs run the full scan they ask for.
  Dead fork helpers went (`resetAudioConvertSettings`, `normalizeEditionSyncOverride`,
  `monitoredDateTime`, `NarrationTimeline.clipStart`, the audio-convert `mapWithConcurrency`, now
  upstream's), and the unused `clientsEmpty.note` string is upstream's again. Deferred: moving the
  Hardcover client additions, batch import, `useMediaOverlay`, release inspection, router/nav
  entries and book-request repository methods into fork-owned files; the edition sync overlay
  permission check by principal; content filters on Watchlist match writes; the 409 for a fully
  locked single-book cover re-extract. Read-only keys can call `GET /monitored/authors/:id` and
  `GET /monitored/releases`, which run an idempotent availability repair that writes match rows;
  `audio-convert.utils.test.ts` "keeps a run that prints nothing" is timing-flaky under the full suite.

- **2026-11-08, upstream v3.7.0 (`6f8f5f481`), 33 commits.** Upstream added book merge
  (`BookConsolidationService`, the `book_merges` redirect), the rTorrent client, Book Dock joins, its
  own `AppChart` and static cache headers. The fork's perf work moved onto upstream's where they did
  the same job: all charts use upstream's `AppChart` (`lib/echarts-register.ts` deleted),
  `applyStaticCacheHeaders` replaced `cacheControlFor` in `main.ts`, and the fork keeps only the
  hashed foliate folder check in `static-cache.utils.ts` and the `vendor` chunk group beside upstream's
  `lucide-icons` in `vite.config.ts`. Upstream's merge deletes the source book and its FK guard only
  walks `db/schema`, so fork rows would have cascaded or gone null (a null match makes the Watchlist
  re-grab an owned work). Added the `BookConsolidationParticipants` seam (see Landed seams) with a
  participant per owning module and `book-merge-fork-rules.test.ts`, which fails when a fork table
  gains a FK to `books` without a rule. Watchlist rejections follow the merge: a rejection of the kept
  book is dropped from a work the source book owned, and a source rejection stays behind when its work
  now matches the kept book, both matched by provider identity key or `work_id`, so neither unmatches an
  owned work at the next refresh. A title-keyed rejection matches only through `work_id`. `main.ts` is
  byte-identical to upstream again, so the fork's 1h cache on `provider-icons` is gone.
  `BookMissingFormatRequest.vue` skips the Watchlist lookup in the owned state, because upstream's new
  linked-edition spec requires no network calls there. Known leftovers:
  S's edition index file stays on disk and on K's file list until removal learns merged-book
  provenance; `book_request_batch_units.book_id` has no FK and can dangle;
  fork routes do not follow merged-book aliases; a merge during a Whisper build is not blocked; an
  automatic Watchlist match does not survive a refresh when the kept book's title does not match the
  work (a link does, and the merge review lets the owner keep the matching title). The stored shelfmark
  client row is parked
  and restored across upstream's `download_clients_adapter_type_chk` rewrite.

- **2026-10-28, upstream v3.6.0 (`f2a7a111`), 27 commits.** 33 conflicted files. Upstream added in-app
  read-aloud generation (`workers/read-aloud`, its own `ReadAloudModule`, `read_aloud_*` notifications),
  so the Storyteller overlay was deleted (see its section) instead of carried. Upstream moved audiobook
  chapters into `AudiobookChaptersService` (the fork keeps only `abridged` in `metadata.service.ts`,
  the progress emit beside the new constructor arg in `audiobook.service.ts`) and added grouped
  `GET/PUT /reading-progress` routes: the fork's `progress-writer.ts` now reads through upstream's
  `fetchFileProgress` and saves the grouped write itself, because it needs a request timeout.
  `scanner.service.ts` takes upstream's `storedFilesAsRegistered` with the fork's `storedFileHash`
  field added to it. Upstream's undici/zod overrides replaced the fork's `cheerio>undici` line. The
  fork's earlier removal of the read-aloud sync card in `DetailsTab.vue` stands; upstream's
  `ReadAloudInviteChip` is taken as upstream renders it, beside the format chips. The route inventory is byte-identical to upstream again. Fork
  spec drift: `placeholder` in upstream cover-slot fixtures, the ABS `audibleId` clobber test now
  asserts chapters through `applyFileChapters`.
  A post-merge reuse review then moved fork copies onto upstream: `orderAudiobookTracks` for the
  read-along timeline and alignment repository (a sort-order tie used to diverge from the player),
  `audioToolsConfig.ffmpegPath`, `StatsCache` for both watchlist caches, `chunk`, `readBoundedBytes`
  for ABS covers, `BookReadService.findLibraryIdsByBookIds`, `normalizeTitleText`, `endpointUrl`,
  `BookCoverArtwork` on the watchlist card (a recycled card kept a broken cover's placeholder), and
  `jsonBody` / `readApiErrorDetail` in the ABS client. Upstream's own `carriesMedium`, `roleUnchanged`,
  narration item lookups and `MediaOverlayMiniPlayer.vue` were restored; dead `findMalformedSpineItem`
  and `offsetsSource` were deleted.
  Follow-up on 2026-10-29/30, before the merge commit: a second reuse pass (Tier 2) moved more fork
  copies onto upstream (`resolveStoredAudiobookChapters` for narration chapters, `buildComicInfoXml`
  for Web Serials CBZs, `isPublishedDateKey` for Watchlist dates, `mapWithConcurrency` in the ABS
  scheduler, `isDecodableImage` out of upstream's `cover.ts`). Then the owner moved to upstream's
  same-record model: one book record holds its EPUB, read-along EPUB and audio files, so everything
  that joined separate books was removed (the `edition-link` module and its routes, cross-book
  read-along sync, the merged reading log, Currently Reading stacks, the `EXTRA_PROGRESS_SOURCE`,
  `READ_ALONG_LINK_SOURCE`, `READ_ALONG_OFFSETS_STORE`, `READING_SESSION_SCOPE_SOURCE` and
  `CURRENTLY_READING_GROUP_SOURCE` seams, `read-along-chapter-mapping.ts` and `mp4-faststart.ts`),
  and `resolveAudioPlayOrder` moved from a hunk in `AudiobookChaptersService` to the fork-only
  `AudioPlayOrderService`. Three review and fix passes followed: whisper aligns only the plain EPUB,
  the ABS pull runs upstream's `syncEbookProgressForAudiobookPlayback`, the Watchlist background
  eligibility rule, the Web Serials quota lock and scoped move-to-top, the open-time resolver yields
  to upstream's read-aloud sync, the Position sync trigger shows only when there is something to
  sync, and dead fork code and i18n keys were deleted. Last, whisper was confined to books with no
  read-along (the live projection and the resume both skip a book holding a media-overlay EPUB),
  the panel orders ebook, read-along and audio so upstream's two read-aloud connectors sit between
  their files, upstream's `ReadAloudInviteChip` stays beside the format chips (upstream's one-click
  entry wins over the panel's Create read-along row, which stays too), and the uncalled `POST web-serials/novel/:matchId/batches` route went.
  A live test then found upstream's audio-to-text lookup treating a Storyteller track-boundary clip
  (one that ends before it begins, so its length is unknown) as open-ended: every later position
  landed on it. The fork now gives such a clip what its section's declared length leaves over, in
  both directions, so a boundary clip in the middle of a chapter ends in the right place too.
  On 2026-10-31 the panel's Create read-along ghost became a read-aloud slot driven by upstream's
  generator (`useReadAloud`): one-click Create with the dialog's defaults, Modify opening upstream's
  `ReadAloudDialog`, and the queued, processing (stepper and percent), review and failed states, with
  Review opening the Files tab with the job card's Details expanded.
- **2026-09-30, upstream `acce1e15`, 26 commits.** 7 conflicted files, all small. Upstream added a
  per-user Requests visibility toggle: `notification.repository.ts` `deleteAllForUser` now ANDs the
  fork's locked-row guard with upstream's request filter, and the sidebar still fetches the Monitored
  badge when requests are hidden (Monitored is not a request surface). Upstream's fractional finished
  thresholds replaced `formatPercent` in `LibraryDetailPanel.vue`; the fork keeps only the row
  `v-if`s for the narrower non-superuser projection (42 -> 37). Upstream exported
  `compareAudioTracks` from `book-media.utils.ts`, identical to the fork's `compareAudioPlayOrder`,
  so `common/utils/audio-play-order.utils.ts` was deleted and reading-alignment and Storyteller
  sort with upstream's. Migrations 0099 / 0100 touch neither fork CHECK constraint (no parking).
  Fork spec drift: the notification delete fixture now mocks the user-settings `select`. Verified:
  `verify:fast` green, server 17,240 and client 8,044 tests green apart from the upstream
  `SettingsNav` / `SettingsSidebar` failures above, dev DB migrated through 0100.
- **2026-09-26, upstream v3.1.0 + 12 (`0b2df6e3`), 27 commits.** 18 conflicted files. Upstream added
  an `android` reading-session source (unioned beside `audiobookshelf` in every enum, bucket and `IN`
  list; the ABS bootstrap's constraint list and `LIKE` guard now name `android`) and **separate ebook
  and audiobook cover slots** (`book_covers`, `BookCoverStore`, `CoverSlotReconciler`). The fork's
  sidecar cover now saves through upstream's store: `applyCoverSource` picks the slot with upstream's
  `chooseSidecarMedium`, checks that medium's lock (`cover` / `audioCover`) and saves with origin
  `opf`, **not** `folder_image`, because the reconciler re-resolves folder-image slots from embedded
  art on every file change and would undo sidecar precedence. `ensureThumbnailForBook` left
  `metadata.service.ts` with upstream (moved into the cover store). The ABS bulk cover refresher went
  from a stale copy to a wrapper around upstream (see "Investigated and rejected"). The library cover
  refresh keeps upstream's `refreshBookCovers` and only takes the sidecar read order for books with a
  sidecar. **Migration 0096 recreated `reading_sessions_source_chk` again**; row parking handled it
  (223 rows parked, restored byte-identical on the next boot - note a dev server already running
  boots before `db:migrate` finishes, so it needs one more restart to restore). Fork spec drift:
  `coverMedia` / `covers` / `coverVersion` in the `LinkBookControl` and `ReadingAlignmentControl`
  fixtures, the `EXTRA_PROGRESS_SOURCE` card mock (file query now ends in `orderBy`), and the
  provider-seam scanner test, whose positional constructor args had shifted onto upstream's new
  `coverStore` / `coverReconciler` slots and was passing vacuously. Semantic surface:
  `metadata.service.ts` 134 -> 140, `scanner.service.ts` 287 -> 288. Verified: `verify:fast` green,
  server 16,676 and client 7,712 tests green, dev DB migrated through 0098.
- **2026-09-22, upstream v3.0.0 + 5 (`970b1525`), 29 commits.** 29 conflicted files, all additive
  unions except the reader open path. Upstream added read-aloud / media-overlay playback,
  podcasts, a books/podcasts media mode, iOS and watchOS session sources, Prowlarr and SABnzbd,
  and a duplicates ledger. The merge shrank four hooks: upstream's single-query
  `countDistinctSources` reduced `achievement.repository.ts` to `'audiobookshelf'` in two `IN`
  lists (22 -> 4) and deleted `hasAudiobookshelfSession`; upstream shipped
  `StatsCache.clearForScopePrefix` (an item from the propose-upstream queue), so
  `dashboard-widget.service.ts` dropped its per-user scope tracking (36 -> 19); upstream's
  options-object `open()` let cross-format resume become one `crossFormatResume` field
  (`useFoliate.ts` 37 -> 15, `ReaderView.vue` 38 -> 29). `book.repository.ts` kept upstream's
  three-batch card hydration and fetches the extra progress source after it, so the pool bound
  upstream introduced still holds. The Monitored sidebar entry gained `modes: ['books']`.
  Fork spec drift caught up: `readAloudSync` in the `LinkBookControl` and
  `ReadingAlignmentControl` fixtures. **Migration 0091 recreated `reading_sessions_source_chk`**,
  the hazard "Schema decoupling" predicted; see the row-parking rule there. Migrations 0091 to
  0095 flowed in untouched. Verified: `verify:fast` green, server 15,896 and client 7,327 tests
  green, dev DB migrated with 223 ABS sessions parked and restored byte-identical.
- **2026-09-16, upstream v2.10.0 (`b10bb58a`), 14 commits.** Four conflicts. Upstream moved
  audio progress out of `book.service.ts` into a new `audiobook` module whose
  `putPlaybackState` does not emit `book:progress-changed`, so the fork's emit (needed by the
  alignment sync and the live-refreshing detail tabs) relocated into
  `audiobook/audiobook.service.ts` as an `@Optional()` `AchievementEventsService` injection
  plus one guarded emit, and `AudiobookModule` imports `AchievementModule`. Net effect:
  `book.service.ts` fell from 19 to 10 semantic lines and `audiobook.service.ts` gained 12.
  `ssrf.utils.ts` took upstream's `RemoteHostResolutionException` beside the fork's
  `blockLinkLocal` branch. Migrations 0088 to 0090 flowed in untouched (directory still
  byte-identical to upstream). Upstream's `audiobook_progress` rows now carry `revision`,
  `captured_at`, `operation_id` and `manifest_revision`; both fork writers now honour them
  (see "Current conflict surface").
- **2026-09-16, post-merge review pass** (three independent per-overlay reviews, then four
  implementation agents on disjoint files). Shrunk the surface from 1852 to 1607 semantic
  lines: monitored settings left `app-settings/*` for a monitored-owned table (95 -> 0),
  the orphan-author delete and a dead lookup left `authors.repository.ts` (73 -> 38), the
  quick-monitor bell moved into `useMonitorGroupAction()` (75 -> 20), the edition-link card
  merge went behind `EXTRA_PROGRESS_SOURCE` (61 -> 29), the Goodreads header-stack copy
  became a call to upstream's `fetchHtml`, and the detail tabs adopted upstream's
  `useBookProgressRefresh`. Correctness fixes found by the same reviews: ABS and alignment
  writes bump `audiobook_progress.revision`, alignment play order mirrors upstream's
  manifest comparator, the `.local` bypass of `blockLinkLocal` is closed, usenet releases in
  the monitored picker use upstream's `delivery` field, `release-window.ts` rejects
  impossible calendar dates, and the Audible bibliography mapper uses upstream's date and
  series normalizers.

## Issues, versions and releases

Upstream's process (`docs/RELEASE_PROCESS.md`, semantic-release, `BO-<n>` branches) does not
apply to the fork. The fork tracks work and ships releases like this.

### Issues

Every fork feature, bug and follow-up gets an issue on `ahmed-mohamed01/bookorbit` before work
starts.

- **Labels:** one `type:` (`feat`, `bug`, `chore`), one or more `area:` (`monitored`,
  `storyteller`, `abs`, `reader`, `metadata`, `docker`, `upstream-sync`), optional `status:`
  (`in-progress`, `blocked`).
- **Branches:** `F-<n>-<desc>` for fork issue `#n` (e.g. `F-12-abs-retry-backoff`). The `F-`
  prefix keeps fork numbers apart from upstream's `BO-` numbers. Land on `monitored` by rebase
  and `git merge --ff-only`; upstream syncs stay the only merge commits.
- **Commits:** reference the issue in the footer: `Closes #12`, or `Refs #12` for partial work.
- **Upstream bugs:** label `upstream` and link the `bookorbit/bookorbit` issue. Not ours to fix
  (see "Reviewing changes"); carry a fork patch only when it cannot wait.
- **Closing:** close an issue when its commit is on `monitored`, at the latest when the release
  that carries it ships.

### Versioning

Fork versions are `v<upstream base>-m<N>`, e.g. `v3.1.0-m2`.

- `<upstream base>` is the newest upstream release tag merged into `monitored`
  (`git describe --tags --abbrev=0 --exclude '*-m*' monitored`).
- `N` starts at 1 and increases with each fork release on that base. A merge that brings a new
  upstream release resets it: the next fork release is `v3.2.0-m1`.
- Merging untagged upstream `main` does not change the base; the notes list the synced commit.
- Tags are annotated, signed, and point at a commit on `monitored`.

### Changelog

`CHANGELOG.fork.md` holds fork changes only, newest first. Each entry opens with a hand-written
`### Highlights` list in upstream's style (`- **Title**: one to three user-facing sentences`),
followed by the drafted commit sections: commits on the fork but not upstream, grouped by type,
`Closes #n` references carried over, upstream syncs listed.

The fork's release list keeps upstream and fork changes apart, ordered by when monitored took them
in: `3.4.0`, `3.4.0-m1`, `3.4.0-m2`. A release's place in the list is its tag's date.

- **Upstream entries** (`BookOrbit 3.4.0`): upstream's own release notes, verbatim, never Latest.
  Fork Release creates one for each upstream release a fork release brings in
  (`release-notes.mjs <fork tag> --fresh-upstream`), as an annotated tag dated when monitored
  merged it, so it sorts just below that fork release.
- **Fork entries** (`BookOrbit 3.4.0-m2`) read top to bottom:
  1. **Highlights in `<version>`**: the entry's highlights.
  2. **Upstream changes in this release**, only when this release merged upstream code: a link to
     the upstream entry when the base moved, and the upstream `main` commits merged since the
     previous fork release that no upstream release carries yet.
  3. **Fork changes in `<version>`**: the rest of the `CHANGELOG.fork.md` entry.
  4. **Docker**: the `docker pull` line, for releases that tag an image.

Upstream `#123` references are rewritten to `bookorbit/bookorbit#123` so they do not link to fork
issues.

### Cutting a release (every push of `monitored`)

Every push of `monitored` is a release. `scripts/fork/release.mjs` runs it from the `monitored`
checkout with a clean tree:

1. `node scripts/fork/release.mjs prepare` fetches upstream and tags, picks the next version
   (`v<base>-m<N>`), drafts its entry at the top of `CHANGELOG.fork.md` from the commits since the
   previous fork tag, and prints the exact GitHub Release body. It stops with "nothing new" when
   there is nothing to release.
2. Replace the highlights placeholder, edit the entry, and re-check it with
   `node scripts/fork/release.mjs preview`. **The notes are approved before anything is pushed.**
3. `node scripts/fork/release.mjs publish v3.4.0-m2` commits `docs(release): v3.4.0-m2` (signed),
   pushes `monitored` through the pre-push gate, then creates and pushes the signed tag. It refuses
   a missing entry or a placeholder still in place.
4. `.github/workflows/fork-release.yml` waits for the Container Image build of that commit, tags it
   `ghcr.io/ahmed-mohamed01/bookorbit:3.4.0-m2` and `:latest` without rebuilding, and publishes the
   GitHub Release. The release image shows `3.4.0-m2` in the sidebar; a `monitored` build shows the
   newest changelog version plus its commit, such as `3.4.0-m2+1a2b3c4`.
5. Close any issues the release finished.

Fork images are built for `linux/amd64` only (2026-12-16): the one deployment is an amd64 Unraid server, and
arm64 packages can lag behind Alpine's amd64 security fixes and block the image scan. `container-image.yml` has
no arm64 jobs and `fork-release.yml` tags amd64 only. On a merge, drop upstream's arm64 job and digests again.

Only the highest fork tag moves `:latest` and is marked the latest release. A lower tag (a
backfill) gets a notes-only release: no image tag, not latest, and its changelog entry is read
from `monitored` when the tagged commit predates it. Releases before `v3.4.0-m2` were backfilled
this way: one per upstream base, each tagged at the last `monitored` commit before the next base
came in, plus `v3.4.0-m1` at `bbd8890b`. A tag push runs the workflow file as it was at the tagged commit, so a backfill tag on a commit older than this workflow runs the old one: publish backfills from a local checkout with `gh release create <tag> -R ahmed-mohamed01/bookorbit --verify-tag --latest=false --notes-file <file>`, building the notes with `release-notes.mjs <tag> --release-body --to <tag commit>`. Push at most three tags at once: GitHub sends no push events for larger tag pushes.

Rollback is deploying the previous version tag. Version tags are never rebuilt, so each one is
exactly the image that ran from `monitored`.

## Schema decoupling (done)

ABS schema is **not** a Drizzle migration. It is applied at runtime by
`AudiobookshelfSchemaBootstrapService` (`OnApplicationBootstrap`) from SQL embedded in
`modules/audiobookshelf/schema/audiobookshelf-schema.ts`.

- Idempotent: `CREATE TABLE IF NOT EXISTS`, plus `pg_constraint` / `information_schema`
  guards so a large `reading_sessions` is **never** revalidated on reboot (verified: a
  second boot is a ~6ms no-op with the constraint OID unchanged).
- ABS tables are invisible to drizzle-kit (not reachable from `db/schema/index.ts`), so
  `db:generate` reports "No schema changes".
- The SQL is embedded in TypeScript, not shipped as a `.sql` asset - the SWC watch
  builder does not reliably copy assets, and a missing file made the whole app fail to
  boot. Embedding also let `nest-cli.json` revert to upstream.
- Consequence: ABS tables use `db.select()`, **not** Drizzle's `db.query.<table>`
  relational API (which only knows tables in the schema barrel).

**Rules that keep the database switchable between this fork and the upstream image.**
Prod must survive a switch to the upstream container and a later return to the fork.
Every fork feature with schema (ABS, reading alignment, monitored, web serials) follows
these; the pattern is a deliberate fork exception to the CLAUDE.md rule "never hand-write
migration SQL", which exists for upstream contributions - fork schema never goes upstream.

- Never add files under `server/src/db/migrations/`. Fork schema is bootstrap SQL only, so
  new Drizzle ledger entries hold upstream hashes only. Drizzle applies every journal entry newer
  than the ledger's latest timestamp, so one fork migration in the ledger makes the
  upstream image silently skip any upstream migration generated before it.
  `scripts/fork/release.mjs` refuses to prepare or publish while `server/src/db/migrations/` or
  `server/src/db/schema/` differ from upstream at the merge-base, so a fork migration cannot ship.
- Fork tables live in `modules/<feature>/schema/` and are never exported from
  `db/schema/index.ts`.
- A fork column on an upstream table must be nullable, added with
  `ADD COLUMN IF NOT EXISTS` by the module that reads it, and read or written through a
  module-local `pgTable` declared for the same table name - never by editing the upstream
  schema file. Example: `book_requests.auto_grab` is owned by the book-request module
  (`modules/book-request/schema/book-request-auto-grab.schema.ts` plus its bootstrap, which
  runs in `onModuleInit` so the column exists before that module's crons tick).
- The historical pre-Shelfmark fork migrations below must have their ledger rows removed, or
  both images will skip upstream migrations older than them. Between 2026-09-04 and
  2026-09-06 the `monitored` branch shipped migrations 0086 to 0090; on any database that
  ran it (dev and test instances only, never prod), run once:
  `delete from drizzle.__drizzle_migrations where left(hash, 12) in ('960f1671810e',
'550a44aa480d', '8b83e5f0ee7b', '20c8ec37ddf6', 'c5c3e317e464');`
- Do not modify upstream CHECK constraints. The `audiobookshelf` value in
  `reading_sessions_source_chk` and `reading_attempts_origin_chk` is the first accepted
  exception. An upstream migration that recreates either constraint validates every row and
  would fail on those values, rolling the whole migration run back.
  - `reading_sessions.source` is handled automatically (it happened in v3.0.0, migration 0091).
    `scripts/check-constraint-row-parking.ts` runs from `migrate.ts` beside upstream's own
    pre-migrate compatibility steps: when a **pending** migration names the constraint, it records
    the affected row ids in `fork_parked_check_rows` and nulls the value (the column is nullable,
    NULL passes a CHECK, and NULL buckets as BookOrbit). The ABS bootstrap re-extends the
    constraint and then restores the labels and drains the table. If the database moves to the
    upstream image instead, the rows simply stay NULL until the fork returns.
  - `reading_session_deletions.source` is widened to `varchar(20)` by the same bootstrap. Upstream made it
    `varchar(10)`, and deleting an `audiobookshelf` session copies its source there.
  - When upstream adds a session source, add it to the bootstrap's constraint list **and** to its
    `LIKE` guard in `audiobookshelf-schema.ts`, or the bootstrap would re-extend with a stale list.
  - `reading_attempts.origin` is `NOT NULL`, so it cannot be parked this way. If upstream ever
    recreates `reading_attempts_origin_chk`, relabel those rows to a placeholder by hand, migrate,
    boot the fork, then restore them; extend the parking script only if it recurs.
- Shelfmark is the second accepted CHECK exception: `download_clients_adapter_type_chk` and
  `book_request_downloads_source_chk`. `ShelfmarkSchemaBootstrapService` OR-extends whatever
  definition upstream currently has with `shelfmark` (so new upstream client types survive) and adds
  the nullable `book_request_downloads.content_file_count` column, owned by
  `modules/book-request/schema/book-request-download-file-count.schema.ts`. A pending upstream
  migration that recreates either constraint first has the Shelfmark rows parked (adapter relabeled
  to `qbittorrent` with `enabled=false`, or source relabeled to `direct_url`, originals recorded),
  and the bootstrap restores them. Upstream's `db/schema/download-clients.schema.test.ts` is
  excluded in `server/vitest.config.ts`; `shelfmark/shelfmark-schema.test.ts` is its fork copy.
- Shelfmark first shipped as Drizzle migrations 0117/0118 (v3.4.0-m2 and m3) and was moved to the
  bootstrap afterwards. Their ledger rows stay on databases that ran them: their timestamps are
  older than upstream 0117 and everything after it, so Drizzle still applies upstream's
  migrations, and a rollback to an m2/m3 image does not rerun the non-idempotent ADD COLUMN.
  `hidden-migration-recovery.ts` reads the fork rows' recorded timestamps, not the journal, to
  replay upstream migrations a database skipped because it ran a fork row first.
- Bootstrap services log only when they create something or fail. A no-op boot is silent.

**Switching images on prod (fork to upstream and back)**

- `pg_dump -Fc` before any switch. That dump is the rollback.
- Upstream ignores fork tables and nullable fork columns, so switching to the upstream
  image loses nothing; fork features simply disappear from the UI until you return.
- Before returning to the fork, merge it forward to at least the upstream version that
  last ran against the database. Never run older code against a newer schema.

### Which Audiobookshelf books sync

- `audiobookshelf_user_settings.enabled` off means "only the books turned on", not "not set up". Two bootstrap
  columns carry the rest: `audiobookshelf_book_state.sync_included` and `audiobookshelf_user_settings.token_rejected_at`.
- A third, `audiobookshelf_book_state.catch_up_pending`, marks a book that still owes its older sessions and unsent
  position: just turned on, confirmed or linked, or its last own sync failed in part. Full runs work these off, 20 a run.
- A refused token only delays positions: they are marked as before and the first sync that works sends them.
- `sync-all` reads sessions from the first page and leaves the account's session cursor and watermark alone. A run
  saves those only while `enabled` is still what it started with, so switching to every book keeps its history reset.
- After the update, an account whose schedule was off keeps its setup and syncs nothing by itself until a book is turned on.
- One book or every book can be synced by hand in either mode (`books/:id/sync`, `sync-all`).
- `AudiobookshelfErrorInterceptor` turns Audiobookshelf failures into a `502` with a reason.
- The settings page is built from the shared pieces in `client/src/features/settings/fork/` (see Fork settings pages).
  Everything is in fork-owned files.

### Session edits and Audiobookshelf

Audiobookshelf sends the same sessions again on every sync, so ingest follows the rules upstream set for its own
writers in `server/src/db/reading-session-edits.ts`:

- A session its reader edited is never overwritten. The upsert only updates rows where `edited_at` is null.
- A session its reader deleted never comes back. The check runs after the upsert, not before: the upsert waits for a
  delete still in flight, and only then is its record visible. Deleted ids are not reported, so they reach neither
  achievements nor live refreshes.
- An edited row's gain is recomputed only when it was entered by hand, as in upstream's `settleFollowingGains`.
- A session's gain is worked out once, from the session before it. After that a session that plays on gains just that
  much, and the session after it is corrected only when it is new or ends elsewhere. An unchanged session keeps its gain
  when its reader moved or deleted the one before it. Working it out again would count the same progress twice. A session
  without a position has no gain, and an unedited one with a position but no gain is filled in on the next sync. One case still counts
  deleted progress: when a session before the deleted one changes or arrives late, the one after it is measured afresh.
- Sessions are stored as `listen`. The bootstrap corrects those stored as `read` before.
- When an item is linked to another book, its stored sessions keep their own book, file and read.
- Daily totals are rebuilt for the days of the stored row before and after, with the per-library locks taken in
  ascending library id, as upstream does.
- Ingest first takes the reading-attempt lock of every book its batch names or its sessions are stored under, in book
  order. Every change from the reading log or the Timeline holds that lock, so the two never wait for each other and a
  gain is never worked out from a session that is being edited. `PATCH user-statistics/session-timeline/:sessionId` does
  not hold it; the web app no longer calls that route.
  `server/test/audiobookshelf-session-edits.e2e-spec.ts` shows each case on real locks.

### Finishes taken back with their sessions

A player left running overnight finishes the book, and restarting it in the morning opens a second read. Deleting
those sessions, or changing where they ended, takes the finish back. `ReadingFalseFinishService`
(`user-book-status/reading-false-finish.service.ts`, SQL in `reading-false-finish.queries.ts`) runs from upstream's
`ReadingSessionRelinkService.recordChange`, on its transaction and under the book's read lock, for single and bulk
changes from the reading log and the Timeline.

- **Evidence.** `user_book_status.source` cannot tell a finish made by hand, so the sessions have to. A finish is
  taken back only when a changed session of that read (or one with no read) had reached the library's finish threshold,
  covers the day the read ended give or take one, and the read was not closed before that session began; and when no
  session left in the read reaches the threshold. A session entered by hand never takes a finish back, but one that
  reached the end keeps it, on purpose: the reader said so. A session that only moves, or
  only gets shorter while it still ends at the end, changes nothing.
- **Same-day restart.** A book finished at 01:00 and restarted at 08:00 has two reads on one day, and ingest files the
  finishing session under the later one. Such a session still counts for the finished read when it began before the restart
  was opened (`created_at`). A read's own session never takes back the finish before it as well, nor
  does one that undid a read with other sessions left. Only empty reads, which a player bouncing off the end leaves behind, share one.
- **Never touched:** finished reads with origin `manual`, `hardcover` or `migration`, and
  books whose status is anything but Read (no open read) or Reading/Rereading (open read). An open read that does not
  qualify protects the finished one before it too. Two reads that both carry a rating are not joined.
- **A restart by hand.** Lectern asks for the reread itself when a finished book is played again
  (`POST /books/:id/reading-attempts/start-reread`), and upstream stores that read as `manual`. Such an open read no
  longer protects the finish before it when it was created after the deleted session that reached the end began
  (`isRestartAfter`): the finish is folded into it like any other restart. One created before that session still
  protects it. A reread opened by hand over a finished read goes with the last of its listening, as one BookOrbit
  opened would (`isRestartOfFinished`; owner, 2026-12-28: a finished book played by accident is as it was once that
  listening is deleted). It stays when it is rated or follows a read that was not finished,
  and a first read opened by hand is never removed, even with no session left.
- **Hardcover links.** A link to Hardcover no longer protects a read (owner syncs to Hardcover, 2026-12-28). Its
  auto-sync links every read of a matched book about a second after a status change (`linkReadingAttempt`), so with the
  old rule nothing here ever applied to a synced book. Who made a read is told by its origin alone: one Hardcover
  brought has origin `hardcover`. A removed read keeps its link, as upstream's own delete does, so
  `importExternalRead` finds it deleted and an import does not bring it back.
- **Result.** The read is reopened, or folded into the open read after it with upstream's `mergeEarlierRead` and
  `absorb`, once per finish the night made. A read with no sessions left is removed, unless it is rated. An open read whose
  last session is deleted is removed too; it stays while a session of the shared day has no read, since that could be its
  own. The book then shows the open read, else the finish that ended last, else Unread, whatever was abandoned or skimmed since.
- **Position.** An audio position still at the end, put there since the deleted session began, goes to where the
  last session left in the read ended; `revision` moves on, so an open player is refused and reads it again. An ebook gets
  the percentage only: its CFI, page, Kobo, KOReader and narration places are cleared, and every reader opens at the
  percentage. Where the reading alignment wrote the percentage after the last read
  (`alignment_projected_at` not before `last_read_at`), the reader's own place and times stay and only the percentage moves. With no session left
  that knows its place, nothing moves.
- **Position follows the last session left** (owner's rule, 2026-12-27: "if I remove the last session, the one before
  it is the last session and its progress is the stored progress"). Apart from any finish, when the deleted or lowered
  sessions ended no earlier than every session left in the book (any read, any format), every position saved since the
  first of them began goes to the end of the last one left that knows its place (`findLastSessionPlace`), wherever it
  stood (`fallBack`, `movePositionsBack` with `tail`). A session edited to end later counts with its new end. The ebook
  rules above apply, with one more: an ebook's own place, unlike a percentage the alignment wrote, goes only when saved
  while the deleted sessions ran or up to 10 minutes after, since readers such as KOReader save places without logging
  sessions. Nothing moves when: the end of a session was raised or cleared; a session left is later than the deleted
  ones, even one that knows no place; the last one left reached the finish threshold while a read is open (a place at the end makes the next save a
  finish, so it goes there only on a book that stands Read with no read open);
  no session with a place is left; the deleted session was entered by hand or knew no place; or the position was saved
  before the deleted sessions began (another device recorded them). A position saved in the last 10 minutes
  (`PLAYER_SAVE_MS`), and more than 10 minutes after the deleted sessions ended, also stays: a player is at it now and
  its session does not show yet. The exception is a position saved while a session deleted earlier was running
  (`reading_session_deletions`, ended no sooner than the last session left): deleting test listening while a finish
  still stands moves nothing, and that place must still go when the finish is deleted minutes later. The status and the reads do not change with it; the log line is
  `[reading_session.fall_back]`.
- **Position, one delete at a time.** A position the undo wrote moves on with later deletes until something saves. The
  audio row's `operation_id` is a fixed UUID that ends in the row's own `revision`, so every save ends the mark; it has no
  UUID version, so playback validation refuses it from a player. An ebook row
  is recognised by its shape: no place at all, `text_updated_at` equal to `updated_at`, and `last_read_at` before both. Every
  save brings a place or moves one of those times. A percentage the alignment projected follows the audio.
- **Locks.** Reads first, then status, as upstream's `rebuildProjection` does without the book's lock.
- **Known limits,** accepted:
  - A sync or a player save that is halfway through while the finish is undone can bring it back.
  - An undo made while a sync is paused can hide a real finish that sync had not brought yet.
  - Two separate false finishes undone one by one, oldest first, leave the older one.
  - With push off and no position pulled before, a forced sync can bring back an old unfinished Audiobookshelf position
    when BookOrbit has none, or an older one that is less far along.
  - When only the ebook moves and the status does not change, Hardcover and open pages hear of it at the next change.
  - A sync reads the stamp once per book it applies.
  - Reading chosen by hand on a read activity had opened leaves no trace, so that read can still be removed.
  - A reread chosen by hand on the web after a finish cannot be told from Lectern's restart, so deleting the session
    that made that finish folds it into the reread too, and deleting all the listening of that reread removes it.
  - Sessions deleted before this rule shipped moved nothing, and nothing brings their books back: the owner sets the
    place and the reads by hand.
  - Deleting the last sessions of a book whose finish stands (entered by hand, or with no evidence) still moves its
    position back, so a Read book can hold a place short of the end.
  - An audio position saved with no session, more than 10 minutes ago, still follows the fallback. Sessions under 10
    seconds are not logged, and such a position is nearly always the deleted listening carried on.
  - A session whose times were edited and which is then deleted leaves a position saved at its original time.
  - Lectern logs a read-along sitting as two rows (`<id>` and `<id>-r`), so the place moves once both are deleted.
  - With a later session that knows no place, deleting the last one that does and then that later one, one at a time,
    leaves the position: the first delete is not of the last session, and the second had no place to take back.
    Deleting both at once moves it (read from the code, not tested).
  - A restart that is rated stays when its listening is deleted, with the place that listening left: nothing is put
    at the end under an open read.
  - Hardcover keeps what it was sent. Upstream's sync never deletes a read there and never clears a finish date
    (`upsertUserBookRead` leaves out an empty one), so a removed restart stays listed as an unfinished read and a finish
    taken back stays a finished one, until the reader removes them on Hardcover. An import from Hardcover does not
    bring them back: it skips a book whose status here is anything but Unread. Only a false finish that was the book's
    one read leaves it Unread, and an import started by hand then marks it Read again from Hardcover's status.
  - A book that goes back to Read sends no status event (see Announcing), so Hardcover still shows it as being read
    until its next status, progress or rating change, or a sync of that book by hand. StoryGraph hears of the moved
    place (`AUDIOBOOK_PROGRESS_CHANGED_EVENT`) and syncs when its progress sync is on.
  - A finish is dated the day the server records it. Listening uploaded two days or more after it happened leaves the
    finish and its session too far apart to be matched, so that finish stands (seen live on 2026-12-27; the position
    still falls back).
  - Read chosen by hand while a session was playing is undone if that session went on to the end and is deleted.
  - A restart whose only session is the misfiled one is removed with it, until its own sessions arrive.
  - Two real finishes on one day, where the first survives an undo, are stored as one Audiobookshelf finish.
  - A same-day restart first synced after its own sessions looks as if they came before it. Deleting one that reached the
    end then takes back the finish before it, unless a session of that finish still reaches the threshold.
  - Audiobookshelf can finish an item below the library's threshold; that finish stays, because no session reached it.
- **Audiobookshelf.** The service tells registered `ReadUndoParticipant`s on its transaction; the Audiobookshelf one
  stamps `audiobookshelf_book_state.read_undone_at` (bootstrap SQL). A finish dated up to then, or progress updated up to
  then, is ignored, forced syncs included. Our own position push raises the stamp, so it is not taken for listening.
  A place that falls back with no read open stamps it too: without it the push of that place un-finishes the item, and
  the next pull opens a reread on a book that stands Read (review, 2026-12-28).
  A finish deleted before the stamp does not block a later one on the same day.
- **Announcing.** After the commit, as `notifyAutoStatusChanged` does. A book that falls back to an earlier finish only
  reaches Kobo: a `read` status event would count towards achievements as a finish made now.

`findDeletedActiveByOrigin` no longer takes an open read that upstream's "merge with previous read" absorbed for one its
reader deleted: a live read that starts no later and ends after it began shows it was merged. Before, the next
listen opened a `manual` read dated today. `server/test/reading-false-finish.e2e-spec.ts` covers all of this.

## Landed seams - the pattern to copy

Both live in upstream files, contain **zero ABS identifiers**, and are supplied from
`modules/audiobookshelf/` through the `@Global` `AudiobookshelfMetadataModule`:

| Seam                 | Upstream file                             | Token                         |
| -------------------- | ----------------------------------------- | ----------------------------- |
| Format extractors    | `metadata/metadata-extraction.service.ts` | `EXTRA_METADATA_EXTRACTORS`   |
| Cover sources        | `metadata/cover-source-handler.ts`        | `EXTRA_COVER_SOURCE_HANDLERS` |
| Metadata sources     | `scanner/metadata-source-provider.ts`     | `EXTRA_METADATA_SOURCES`      |
| Bulk cover refresher | `book/bulk-cover-refresher.ts`            | `BULK_COVER_REFRESHER`        |

The token files themselves are fork-authored new files (zero conflict). The residual coupling the
seams could not remove lives in `scanner.service.ts` and `metadata.service.ts` and is tallied
below. The `EXTRA_PROGRESS_SOURCE` and `CURRENTLY_READING_GROUP_SOURCE` seams were deleted with
edition links on 2026-10-29/30.

**Book merge participants.** `BookConsolidationService` calls
`BookConsolidationParticipants.moveAll(tx, kept, source)` on its own transaction right before it deletes
a book, in `consolidate` and on the no-user-data path of `absorbDuplicate`. The registry is a fork-only
file. In upstream files, the service gains an `@Optional()` constructor argument and those two calls,
and `book-consolidation.module.ts` provides and exports the registry. Each fork module registers a
`*-book-consolidation.participant.ts` in `onModuleInit` and owns its SQL. The collision rule is that the
kept book wins. A new fork FK to `books` needs an entry in `book-merge-fork-rules.test.ts`, which fails
until it has one. Cover placeholders need no participant: the fork's hunk in `adoptSlots`
(`book-cover-store.service.ts`) carries the placeholder flag with the slot after commit, and on the
book-move and scanner paths the slot and flag cascade together.

## Current conflict surface (semantic, `-w`)

### Discover personal picks hooks

The After column measures the working tree with `git diff -w --numstat upstream/main`.
Before counts are from the previous entries.

| File                                                                                 |     Before |      After | Hook                                                                                                                           |
| ------------------------------------------------------------------------------------ | ---------: | ---------: | ------------------------------------------------------------------------------------------------------------------------------ |
| `packages/types/src/index.ts`                                                        |       15/3 |       17/0 | Re-exports the fork recommendations contract.                                                                                  |
| `packages/types/src/app-info.ts`                                                     |       2/16 |       14/0 | Advertises `recommendations` and `author-preview` in `SERVER_FEATURES`.                                                        |
| `server/src/app.module.ts`                                                           |       22/0 |       24/0 | Imports and registers `RecommendationsModule`.                                                                                 |
| `client/src/features/recommendations/`                                               | Fork-owned | Fork-owned | Owns the Discover feed, full lists, request buttons, archive, tastes, matching settings and the one Discovery page.            |
| `server/src/modules/recommendations/discover.service.ts`                             | Fork-owned | Fork-owned | Applies reader filters, annotates picks and schedules faster rebuilds after feedback.                                          |
| `server/src/modules/recommendations/browse/`                                         | Fork-owned | Fork-owned | Places shared Highly recommended by saved build and serves its preview and full row.                                           |
| `server/src/modules/recommendations/pipeline/`                                       | Fork-owned | Fork-owned | Selects continuations and taste evidence and scores list and comparison votes.                                                 |
| `server/src/modules/recommendations/picking/`                                        | Fork-owned | Fork-owned | Judges books by taste, makes the taste rows and orders them by recent reading.                                                 |
| `server/src/modules/recommendations/my-reviews/`                                     | Fork-owned | Fork-owned | Extracts evidence from private notes and checks each reply for answers no honest note gives.                                   |
| `server/src/modules/recommendations/schema/discover-schema.ts`                       | Fork-owned | Fork-owned | Bootstraps Discover tables, the nullable web article column and note-triggered rebuilds.                                       |
| `server/src/modules/recommendations/candidates/`                                     | Fork-owned | Fork-owned | Gets books ready to compare in the background and asks for early builds.                                                       |
| `server/src/modules/recommendations/feel/` and `critics/`                            | Fork-owned | Fork-owned | Writes book records and reads their review sources.                                                                            |
| `server/src/modules/recommendations/reviews/` and `providers/goodreads-*`            | Fork-owned | Fork-owned | Serves saved reviews, fetches Hardcover reviews on an open, and rotates recent Reddit additions by library.                    |
| `server/src/modules/metadata-fetch/providers/goodreads/goodreads.provider.test.ts`   |        0/0 |       52/0 | Verifies that the optional book page listener gets detail pages and preserves metadata results.                                |
| `server/src/modules/architecture/architecture-boundaries.test.ts`                    |       16/0 |       19/0 | Records the review-order repository's direct database injection.                                                               |
| `server/src/modules/recommendations/tastes/`                                         | Fork-owned | Fork-owned | Groups, names and saves tastes; calls the matching model.                                                                      |
| `server/src/scripts/` (replay, test reviews, load tastes)                            | Fork-owned | Fork-owned | Replays ranking on held-out reading and saved reviews, and loads hand-made tastes.                                             |
| `server/src/modules/recommendations/discover-refresh.service.ts`                     | Fork-owned | Fork-owned | Runs saved-data reorders on the existing Discover refresh timer.                                                               |
| `server/src/modules/book/book.service.ts`                                            |       33/4 |       34/4 | Adds the prior saved percentage to the existing progress event.                                                                |
| `server/src/modules/book/book.service.test.ts`                                       |     134/74 |     135/74 | Covers the prior percentage in the saved progress event.                                                                       |
| `server/src/modules/recommendations/schema/`                                         | Fork-owned | Fork-owned | Installs the taste and review tables; a foreign key and a note-change trigger rest on `user_book_notes`.                       |
| `server/src/modules/monitored/`                                                      | Fork-owned | Fork-owned | Exposes a batched Watchlist check for audiobook releases.                                                                      |
| `server/src/modules/recommendations/tiers/` and `schema/`                            | Fork-owned | Fork-owned | Validates and replaces tier ratings and excludes owned series.                                                                 |
| `server/src/modules/recommendations/threads/` and `schema/`                          | Fork-owned | Fork-owned | Builds Reddit rows and reviews with shared limits, resumable lookups, open top-ups with ordered retries and a monthly reserve. |
| `server/.env.example`                                                                |       22/0 |       24/0 | Documents the tier CSV directory and Reddit quota.                                                                             |
| `server/src/modules/recommendations/web/`                                            | Fork-owned | Fork-owned | Reads and counts article entries, verifies series for authorless matches, and retries failed lookups.                          |
| `server/src/modules/recommendations/latest/`                                         | Fork-owned | Fork-owned | Ranks cards, serves full article order and batches article visibility checks across the feed.                                  |
| `server/src/modules/recommendations/lists/`                                          | Fork-owned | Fork-owned | Budgets Goodreads requests, preserves club snapshots and schedules web article retries.                                        |
| `server/src/modules/recommendations/reader-state/`                                   | Fork-owned | Fork-owned | Mirrors saves and dismissals and registers optional cleanup.                                                                   |
| `server/src/modules/discover/discover.repository.ts`                                 |        0/0 |       14/4 | Four optional cleanup calls inside the save, unsave, hide and unhide transactions.                                             |
| `server/src/common/library-scope/library-scope-guard.test.ts`                        |        1/0 |        4/0 | Allows two direct grant reads: the daily web list search and the offline replay script.                                        |
| `packages/types/src/recommendations.ts`                                              | Fork-owned | Fork-owned | Defines recommendation responses, including neutral Reddit threads, article entries and optional visible article totals.       |
| `server/src/modules/recommendations/dto/discover-latest.dto.ts`                      | Fork-owned | Fork-owned | Validates card IDs for opening, saving and unsaving.                                                                           |
| `scripts/e2e/fork-suites.mjs`                                                        | Fork-owned | Fork-owned | Registers the recommendations suites, including the Reddit top-up and quota test.                                              |
| `scripts/e2e/suite-registry.mjs`                                                     |     28/112 |       30/0 | Loads fork suites through the registry.                                                                                        |
| `server/test/e2e/authorization-matrix/route-inventory/uncovered-routes.fork.json`    | Fork-owned | Fork-owned | Records the fork recommendation routes.                                                                                        |
| `client/src/router/fork-routes.ts`                                                   | Fork-owned | Fork-owned | Registers the Discover feed, archive, full list and fork settings routes.                                                      |
| `client/src/router/index.ts`                                                         |            |        9/2 | Moves upstream Discover to `/beyond-your-library` and redirects its Discovery page to the fork page.                           |
| `client/src/features/settings/lib/settings-nav.ts`                                   |            |        3/1 | Hides upstream's Discovery entry; its keywords are upstream's again and the fork entry absorbs them.                           |
| `client/src/features/settings/metadata-preferences/components/FieldRulesSaveBar.vue` |        0/0 |        3/0 | Shows optional text explaining why Save is blocked.                                                                            |
| `client/src/composables/useSidebarNav.ts`                                            |       28/1 |      37/11 | Links Discover to the recommendations routes.                                                                                  |
| `client/src/locales/en.json`                                                         |    3821/41 |    3854/41 | Taste controls, matching model, critic sites, AI call limits and reader review settings, including the monthly Reddit reserve. |
| `client/src/features/book/components/BookCardHoverPanel.vue`                         |        0/0 |        5/1 | Accepts an absent or disabled primary action and an actions slot.                                                              |
| `packages/types/src/ai.ts`                                                           |       16/1 |       21/1 | Registers `discover-opinions` with a `serverCallsPerDay` limit and `reviewCallsPerDay` kept for reviews.                       |
| `server/src/modules/ai/dto/ai-admin.dto.ts`                                          |        0/0 |        8/0 | Accepts `serverCallsPerDay` and `reviewCallsPerDay` among the feature limits.                                                  |
| `docs/AI_PROVIDERS.md`                                                               |        0/0 |        7/1 | Says Discover sends readers' own reviews to the AI, names its call limits and the feature's new label.                         |
| `server/src/modules/ai/ai.module.ts`                                                 |        0/0 |        1/0 | Exports upstream's `AiLimiterService`, so Discover's AI calls share each connection's limits.                                  |
| `client/src/features/ai/components/AiFeatureRow.vue`                                 |        0/0 |       12/3 | Lists both Discover call limits and renders the fork-owned `DiscoverAiCallsField.vue`.                                         |
| `client/src/features/ai/lib/ai-settings-ui.ts`                                       |        3/1 |        3/1 | Uses the existing feature icon for `discover-opinions`.                                                                        |
| `server/src/modules/ai/ai.setup-flow.test.ts`                                        |        1/1 |        1/1 | Includes book opinion summaries in the setup expectations.                                                                     |
| `client/src/composables/__tests__/useSidebarNav.spec.ts`                             |       54/2 |       75/8 | Covers placement, custom layouts and active Discover routes.                                                                   |
| `client/src/router/__tests__/route-meta-title.spec.ts`                               |        0/0 |       14/0 | Checks the route title rows.                                                                                                   |

The API, Audible lookups, cache, filtering, scoring, per-user build, refresh scheduler, ownership
annotation, awards, curated lists, learning, rating strip, preview and table bootstrap live in fork-owned files. Discover
uses the existing global guards and the services exported by the achievement, library, metadata fetch,
metadata preferences and book request modules. The routes are recorded in the fork authorization
inventory gap (`server/test/e2e/authorization-matrix/route-inventory/uncovered-routes.fork.json`).
The Discover e2e spec covers authentication for the award catalog and rating skip routes.
Curated list refresh, genre rows, learning, rating skips, Goodreads votes and section source labels add no upstream hooks. The web UI
lives in the fork-owned Discover feature. Its messages use `recommendations.*`, `discoverAi.*` and
`discoverCritics.*` in `client/src/locales/en.json`. Rating uses the existing book endpoint and achievement event.
The Highly recommended browse ranking, award index extension and Guardian year grouping are fork-owned
and add no upstream hooks.

### Late completion sweep and Watchlist pairing hooks

Measured with `git diff -w --numstat upstream/main`.

| File                                                     | Before | After | Hook                                                                                                                                                   |
| -------------------------------------------------------- | -----: | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/src/modules/book-request/book-request.module.ts` |   56/5 |  61/5 | `LateCompletionSweepService` import and provider beside the watchdog; `BookRequestCompanionLinkService` import, provider and export for the Watchlist. |

### TTS speed applied in the browser

The web TTS player asks the provider for normal-speed audio and applies the listener's speed to each
decoded block with a pitch-preserving time-stretch (WSOLA) in the fork-owned
`client/src/features/tts/lib/tts-time-stretch.ts`. Models told to talk faster drop syllables (Kokoro
at 1.5x), and Web Audio's `playbackRate` would raise the pitch. Every speed now shares one server
cache entry per block. A block starts and ends on the provider's own samples, so it joins the next
without a tick. Decoded audio is at the AudioContext's rate (usually 48 kHz): a 30-second block takes
about 39 ms at 1.5x and 215 ms at 0.25x on an M4 Pro, slower speeds costing more; a phone is a few
times slower. It runs on the main thread; a Worker is the next step if slow speeds stall phones. Lectern makes the same change on its side (`ForkServerTts`), so both clients ask for
1.0; the server still honours `speed` for older app builds. A speed change still re-requests the
queued blocks, as upstream's resync does; the server cache answers them. Merge hazard: if upstream
replaces the Web Audio scheduler or `decodeAudioBlob`, move the stretch onto the new decode point.

Measured with `git diff -w --numstat upstream/main`.

| File                                                       | Lines | Hook                                                                                |
| ---------------------------------------------------------- | ----: | ----------------------------------------------------------------------------------- |
| `client/src/features/tts/composables/useTtsPlayer.ts`      |   3/2 | Import, `stretchSpeech` around `decodeAudioData`, `speed: 1` in the synthesis call. |
| `client/src/features/tts/composables/useTtsPlayer.test.ts` |  12/5 | Identity mock of the stretch; requests expect `speed: 1`; stretch gets the speed.   |

### Absorb settings sync hooks

Measured with `git diff -w --numstat upstream/main`.

| File                              | Lines | Hook                                                                              |
| --------------------------------- | ----: | --------------------------------------------------------------------------------- |
| `server/src/app.module.ts`        |   2/0 | `AbsorbSettingsSyncModule` import and list entry, beside `CoverThumbnailsModule`. |
| `packages/types/src/index.ts`     |   1/0 | `export * from "./absorb-settings-sync"`.                                         |
| `client/src/locales/en.json`      |  49/0 | `absorbSettingsSync.*` block, including the export and own-copies strings.        |
| `settings-nav.spec.ts`            |  56/4 | Checks the Server group, the Fork settings pages and the hidden Discovery entry.  |
| `SettingsNav.spec.ts`             |   2/2 | The same.                                                                         |
| `SettingsSidebar.spec.ts`         |   2/2 | The same.                                                                         |
| `uncovered-routes.fork.json`      |   8/0 | Fork-only inventory entries for the sync, version and admin routes.               |
| `architecture-boundaries.test.ts` |   1/0 | Allowlist entry for the schema bootstrap service, which injects `DB` directly.    |

### Dashboard shelf covers hooks

Measured with `git diff -w --numstat 692ebcd06`.

| File                                                                  |   Before |    After | Hook                                                                                                         |
| --------------------------------------------------------------------- | -------: | -------: | ------------------------------------------------------------------------------------------------------------ |
| `client/src/features/dashboard/components/DashboardScroller.vue`      |      0/0 |      6/1 | Frames each book by `coverKindOf` and passes that to the card.                                               |
| `client/src/features/dashboard/components/arrange/ArrangeOptions.vue` |      0/0 |      8/1 | `ShelfCoversPicker` under the shelf layout.                                                                  |
| `client/src/features/dashboard/composables/useDashboardDraft.ts`      |      0/0 |     23/5 | `shelfCovers` is one of the options; saved through `saveShelfCovers`.                                        |
| `client/src/features/book/components/BookCoverCard.vue`               |    29/17 |    39/23 | `coverKind` prop: the cover, its frame effects and Regenerate Cover follow it, the action and badges do not. |
| `packages/types/src/auth.ts`                                          |      0/0 |      1/0 | `dashboardShelfCovers` in `UserSettings`.                                                                    |
| `packages/types/src/index.ts`                                         |     15/0 |     16/0 | Exports the fork-owned `dashboard-shelf-covers.ts`.                                                          |
| `client/src/locales/en.json`                                          | 3130/134 | 3137/131 | `dashboard.settings.shelfCovers`.                                                                            |

### False finish hooks

Measured with `git diff -w --numstat 692ebcd06`.

| File                                                                    | Before | After | Hook                                                                                                                                                                   |
| ----------------------------------------------------------------------- | -----: | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/modules/user-book-status/reading-session-relink.service.ts` |    0/0 |   8/5 | `ReadingFalseFinishService` as an `@Optional()` argument, called at the end of the transaction and after the commit; `endProgress` on both sides of a changed session. |
| `server/src/modules/user-book-status/user-book-status.module.ts`        |    8/1 |  11/1 | Provides and exports `ReadingFalseFinishService`.                                                                                                                      |
| `server/src/modules/reading-session/reading-session.repository.ts`      |    0/0 |   4/4 | `toReaderChange` carries `endProgress`.                                                                                                                                |
| `server/src/modules/reading-session/reading-session.repository.test.ts` |    0/0 |  10/4 | Three expectations carry `endProgress`.                                                                                                                                |
| `scripts/e2e/suite-registry.mjs`                                        |   27/0 |  30/0 | Spreads `FORK_E2E_SUITES` from the fork-owned `fork-suites.mjs`. New fork suites go there.                                                                             |

### 2026-12-25 upstream merge hooks

Measured with `git diff -w --numstat 692ebcd06`. Before is HEAD against its merge base.

| File                                                                        | Before |  After | Hook                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------- | -----: | -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/modules/book-request/fulfillment/request-automation.service.ts` |  86/11 |  90/15 | Releases that do not name the requested narrator stay out of the inspection sweep. Releases the sweep never reached still count as recordings, and decide between "narrator not found" and "profile excluded all". The decisions are in `release-inspection-sweep.ts`. |
| `server/src/modules/book-request/indexers/indexer-search.service.ts`        | 218/47 | 219/47 | `skipsTitleOnlyRetry` on upstream's spelling attempts.                                                                                                                                                                                                                 |
| `server/src/modules/user-book-status/user-book-status.module.ts`            |    1/1 |    8/1 | The same one export; the list no longer fits on a line.                                                                                                                                                                                                                |
| `server/src/modules/ai-jobs/ai-job-runner.service.ts`                       |   16/7 |   17/8 | `AiOutsideHours` is exported, so the Plus narrator step passes it on instead of storing "no answer".                                                                                                                                                                   |
| `client/src/features/dashboard/composables/useDashboardScroller.ts`         |   30/2 |   31/2 | Collection shelves refresh on reading progress too.                                                                                                                                                                                                                    |
| `client/src/features/reading-timeline/__tests__/TimelineToolbar.spec.ts`    |    0/0 |    1/0 | Audiobookshelf is one of the devices.                                                                                                                                                                                                                                  |
| `server/package.json`                                                       |    6/2 |    6/2 | Server lint heap 12 GB: it ran out at 8 GB.                                                                                                                                                                                                                            |
| `client/src/features/book/components/detail/tabs/ReadingLogTab.vue`         |    9/0 |   10/0 | Progress refreshes use upstream's `refreshLoaded`, so the loaded rows stay.                                                                                                                                                                                            |
| `client/src/features/book/composables/useBookReadingLog.ts`                 |    0/0 |    1/0 | `refreshLoaded` is returned.                                                                                                                                                                                                                                           |

### 2026-12-23 upstream merge hooks

Measured with `git diff -w --numstat d977950a2`. Before is HEAD against its merge base.

| File                                                                | Before | After | Hook                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | -----: | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/App.vue`                                                |   20/8 |  13/6 | `MediaOverlayDock` once outside upstream's player block; the floating TTS bar only when it owns the bar.                                                                                                                                                                                                               |
| `client/src/features/audio-player/components/NowPlayingSlot.vue`    |    0/0 | 10/12 | `useNowPlayingOwner` picks the single bar; a bar that hands over leaves at once.                                                                                                                                                                                                                                       |
| `client/src/features/audio-player/components/PlayerDock.vue`        |    0/0 |   3/1 | Visible only while the audiobook owns the bar.                                                                                                                                                                                                                                                                         |
| `client/src/features/audio-player/composables/useNowPlayingSlot.ts` |    0/0 |   4/2 | Measures the slot, not the bar, which is still sliding in when it is measured after a reload.                                                                                                                                                                                                                          |
| `client/src/features/book/composables/useBookViewWindow.ts`         |   19/2 |   5/7 | `useForkGridRefresh`. The server announces each progress change again as `books:changed`, which names no cause; an echo within 2 seconds waits out the 30-second progress interval. A real edit in that window shows up to 30 seconds late.                                                                            |
| `client/src/components/SelectionActionBar.vue`                      |    6/1 |   6/1 | Clears the docked player and TTS bar too.                                                                                                                                                                                                                                                                              |
| `client/src/features/auth/composables/useAuth.ts`                   |    6/5 |   7/5 | Parallel hydration inside upstream's demo check.                                                                                                                                                                                                                                                                       |
| `server/src/modules/user-book-status/reading-attempt.service.ts`    |   47/7 |  58/8 | One reread gate; see the merge log.                                                                                                                                                                                                                                                                                    |
| `server/src/modules/reader/epub/epub.controller.ts`                 |  36/11 | 36/12 | Range contract with upstream's resource policy.                                                                                                                                                                                                                                                                        |
| `server/src/modules/metadata-fetch/metadata-fetch-pipeline.ts`      |  67/18 | 68/19 | `otherSeries` counts as a rule that lets an audiobook source answer for an ebook.                                                                                                                                                                                                                                      |
| `server/src/modules/metadata-fetch/metadata-fetch.module.ts`        |    9/1 |   3/0 | Exports `HardcoverClient`, `GoodreadsProvider` and `AmazonProvider`.                                                                                                                                                                                                                                                   |
| `server/src/db/book-sort-title-writers.test.ts`                     |    0/0 |   1/0 | Lists the audio-convert repository as a writer that leaves sort inputs alone.                                                                                                                                                                                                                                          |
| `server/src/scripts/migrate.ts`                                     |    4/0 |  11/0 | Migration connections run with `max_parallel_maintenance_workers=0`. Migration 0189 rebuilds the `book_metadata` indexes in parallel, which failed at 52,287 books on Docker's default 64 MB `/dev/shm`; with the hook all pending migrations take 9 seconds. The setting needs a direct or session-pooled connection. |

Resolved by hand with the same size as before: `ai-job-runner.service.ts`,
`epub.service.ts`, `DetailsTab.vue`, `BookDetailTabs.vue`, `useSidebarNav.ts` and `RequestSearchPanel.vue`.

### End-to-end tests that follow fork behaviour

Measured with `git diff -w --numstat d977950a2`. Before is HEAD against its merge base.

| File                                       | Before | After | Hook                                                                                                                                                                           |
| ------------------------------------------ | -----: | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/test/e2e/app-harness.ts`           |    0/0 |   4/0 | The metadata stand-in gains `getCoverSource` and `applyCoverSource`, which the fork scanner calls.                                                                             |
| `server/test/jobs.e2e-spec.ts`             |    0/0 |   9/4 | Editors also see `whisper-alignment`, so they may ask for everyone's jobs and still see only their own of the other types; request users also see their own `watchlist-fetch`. |
| `server/test/reading-attempts.e2e-spec.ts` |    0/0 |   2/2 | The first read ends in the past, because the fork ignores reading dated no later than the last finish.                                                                         |
| `server/test/story-guides.e2e-spec.ts`     |    0/0 |   2/0 | Speeds for the Plus steps `strands` and `guises`, without which a build has no time estimate.                                                                                  |
| `server/test/ai-admin.e2e-spec.ts`         |    0/0 |   1/0 | `book-knowledge` in the feature list.                                                                                                                                          |

### 2026-12-17 upstream merge hooks

Measured with `git diff -w --numstat upstream/main`. Before is HEAD against its merge base.

| File                                                                                        |         Before |   After | Hook                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | -------------: | ------: | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/src/modules/reader/epub/epub-media-overlay.ts`                                      |            0/0 |     4/2 | `audioStoredElsewhere`: a timing index keeps no audio.                                                                                           |
| `client/src/features/reader/media-overlay/composables/useMediaOverlayPlaylist.ts`           |            0/0 |     4/4 | Loads through the fork's cached playlist loader; a failed load can be retried.                                                                   |
| `client/src/features/reader/ReaderView.vue`                                                 |         345/46 |  342/35 | Narration warm-up waits for upstream's playlist check.                                                                                           |
| `server/src/modules/book/audiobook-ebook-progress-sync.service.ts`                          |         100/16 |  103/17 | Passes `audioStoredElsewhere` for a timing index.                                                                                                |
| `server/src/modules/metadata/metadata.service.ts`                                           |           94/9 |   101/9 | `applyCoverSource` takes `regenerate`; `json` naming an issue takes the book path. `extraCoverSourceHandlers` is the last constructor parameter. |
| `server/src/modules/book/book.controller.ts`                                                |            5/1 |     5/1 | `re-extract-cover` calls `bulkCoverRefresher.reExtractCover`.                                                                                    |
| `server/src/modules/dashboard/dashboard-widget.service.ts`                                  |           16/1 |    19/1 | Status cache listener as overrides on upstream's `DashboardWidgetSource`.                                                                        |
| `client/src/features/dashboard/composables/useDashboardScroller.ts`                         |           23/1 |    30/2 | No-flash refresh, now with `stacks`.                                                                                                             |
| `client/src/features/dashboard/components/DashboardScroller.vue`, `DashboardView.vue`       |           3/28 |     0/0 | Equal to upstream.                                                                                                                               |
| `client/src/features/story-guide/lib/story-guide-presentation.ts`                           |            3/1 |     0/0 | Equal to upstream; the publish switch is gone.                                                                                                   |
| `client/src/features/notifications/components/NotificationItem.vue`                         |         129/10 |     5/0 | Lazy `MonitoredReleaseActions` import and one mount line.                                                                                        |
| `client/src/features/notifications/composables/useNotificationPresentation.ts` and its test |            0/0 |    14/1 | Watchlist icon; the test lists fork types that show server text.                                                                                 |
| `client/src/features/book/components/detail/tabs/DetailsTab.vue`                            |        149/152 | 154/174 | Fork sections on upstream's new layout.                                                                                                          |
| `client/src/features/statistics/my-reading/lib/devices.ts`, `BookReadingActivityCard.vue`   |            0/0 |     3/0 | `audiobookshelf` source labels.                                                                                                                  |
| `client/src/features/command-palette/composables/useCommandPaletteResults.ts`               |         320/77 |  321/77 | `seriesLocation` for magazines.                                                                                                                  |
| Locales other than `en.json`                                                                | few lines each |     0/0 | Equal to upstream.                                                                                                                               |

### 2026-12-06 upstream merge hooks

Measured with `git diff -w --numstat upstream/main`. Before is HEAD against its merge base.

| File                                                                |     Before |      After | Hook                                                                                                                              |
| ------------------------------------------------------------------- | ---------: | ---------: | --------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/App.vue`                                                |      23/10 |       20/8 | Fork dialogs and narration dock offsets beside upstream's read-aloud menu.                                                        |
| `client/src/features/story-guide/lib/story-guide-presentation.ts`   |        0/0 |        3/1 | `storyGuidePublishing.enabled` gate on `canPublish`, set false by the fork tab.                                                   |
| `client/src/features/series/components/SeriesGridCard.vue`          |        3/3 |        2/2 | Fork shadow and blur classes only; covers come from upstream.                                                                     |
| `client/src/features/series/components/SeriesIndexRow.vue`          |        1/1 |        0/0 | Upstream versioned covers.                                                                                                        |
| `client/src/features/series/views/SeriesDetailView.vue`             |        5/1 |        0/0 | Upstream versioned covers.                                                                                                        |
| `client/src/features/command-palette/components/CommandPalette.vue` |     264/52 |     264/53 | Fork `PaletteCover` uses upstream's `seriesCoverVersion`.                                                                         |
| `packages/types/src/series.ts`, `packages/types/src/dashboard.ts`   |        5/0 |        0/0 | Upstream cover versions.                                                                                                          |
| `server/src/modules/dashboard/dashboard-widget.service.ts`          |       39/7 |       16/1 | Only the reading-status cache listener remains.                                                                                   |
| `server/src/modules/dashboard/dashboard-widget.repository.ts`       |        6/7 |        0/0 | Equals upstream.                                                                                                                  |
| `server/src/modules/series/series.service.ts`                       |       13/0 |       11/0 | Only `findOwnedVolumes` remains.                                                                                                  |
| `server/src/modules/book/audiobook-ebook-progress-sync.service.ts`  |      99/16 |     100/16 | Overlay source resolver, timing index and fork clock beside upstream's generated timeline; cache key from `generatedTimelineKey`. |
| `server/src/modules/read-aloud/read-aloud.module.ts`                |        1/0 |        1/1 | Fork worker exports beside upstream's `ReadAloudService`.                                                                         |
| `server/src/modules/ai-jobs/ai-jobs.service.ts`                     |        4/3 |        2/2 | `forPipeline` beside upstream's `firstBuildId`.                                                                                   |
| `pnpm-workspace.yaml`                                               |        2/0 |        2/0 | Align patch beside upstream's epub and ghost-story patches.                                                                       |
| `server/src/modules/edition-sync/edition-sync-read-aloud-hashes.ts` | fork-owned | fork-owned | Writes upstream's `read_aloud_jobs.input.sourceHashes`; recheck every merge.                                                      |

### 2026-12-04 upstream merge hooks

Measured with `git diff -w --numstat upstream/main`. Before is HEAD against its merge base.

| File                                                                   |            Before |      After | Hook                                                                                                  |
| ---------------------------------------------------------------------- | ----------------: | ---------: | ----------------------------------------------------------------------------------------------------- |
| `client/src/App.vue`                                                   |              15/9 |      23/10 | Keep the fork shell and clear both chapter saving and the narration dock.                             |
| `client/src/features/book/components/BookCoverCard.vue`                |             29/14 |      29/17 | Keep lazy mount and keyboard focus classes alongside upstream scroll behavior.                        |
| `client/src/features/book/components/detail/tabs/DetailsTab.vue`       |           158/153 |    149/152 | Hide the upstream card when the fork tab is available. Keep the edition sync and conversion controls. |
| `client/src/locales/sv.json`                                           |               0/0 |       0/10 | Drop obsolete read-aloud sync messages revived by translation sync.                                   |
| `client/src/features/book-requests/__tests__/useReleasePicker.spec.ts` |            237/21 |     244/26 | Use the fork-owned typed release fixture.                                                             |
| `client/src/features/settings/composables/useAppInfo.ts` and its test  | fork update check |        0/0 | Use upstream app info.                                                                                |
| `server/src/modules/app-info/app-info.service.ts` and its test         |              22/5 |        0/0 | Use upstream app info.                                                                                |
| `server/src/modules/smart-scope/smart-scope.service.ts`                |              15/1 |        0/0 | Upstream counts books and works. The fork cache and filter helper are gone.                           |
| `server/src/modules/story-guides/story-guides.module.ts`               |               3/1 |        3/0 | Import the selection module and apply its providers after upstream's.                                 |
| `server/src/modules/story-guides/story-guides.service.ts`              |               1/0 |        1/0 | Attach build stats from the basis artifact.                                                           |
| `client/src/features/story-guide-tab/`                                 |        fork-owned | fork-owned | Offer and import notices and sharing actions stay in the tab.                                         |
| `server/package.json`                                                  |               4/0 |        6/2 | Give `lint:check` and `lint:fix` an 8 GB heap; at 6 GB ESLint runs out of memory on the merged code.  |

### 2026-11-29 upstream merge hooks

Measured with `git diff -w --numstat upstream/main`. Before is HEAD against its merge base.
The table includes unchanged conflict resolutions for reference.

| Upstream file                                                                                | Before |  After | Hook                                                                                  |
| -------------------------------------------------------------------------------------------- | -----: | -----: | ------------------------------------------------------------------------------------- |
| `client/src/features/command-palette/components/CommandPalette.vue`                          | 265/57 | 264/52 | Fork rows and activation share upstream's Dock tabs and pagination.                   |
| `client/src/features/command-palette/composables/useCommandPaletteResults.ts`                | 311/75 | 320/77 | Dock is a separate search mode using the same query box and location mapping.         |
| `client/src/features/command-palette/composables/__tests__/useCommandPaletteResults.spec.ts` |  806/8 |  810/9 | Fork provider fixtures plus route and isolation assertions on the upstream Dock case. |
| `client/src/features/settings/libraries/components/LibraryRowActions.vue`                    |    9/1 |    9/1 | Re-extract metadata action retained above upstream's restricted Sync Files action.    |
| `server/src/modules/ai/ai-client.service.ts`                                                 |    1/0 |    2/1 | Per-request temperature; `omitted` is not private, so review calls share it.          |
| `server/src/modules/book-dock/book-dock-finalize.service.ts`                                 |    4/1 |    4/1 | Filed audio book event preserved after guarded placement.                             |
| `server/src/modules/book-request/book-request.module.ts`                                     |   56/5 |   56/5 | The fork's batch and inspection providers coexist with upstream's PathModule import.  |
| `server/src/modules/book-request/fulfillment/request-import.service.ts`                      |  42/12 |  42/11 | Batch hook and shared placement method remain available.                              |

### Upstream v3.10.0 merge hooks

Measured with `git diff -w --numstat upstream/main` on 2026-11-28 (before is the same file against the
previous merge base `6905a755e`). The `ReaderView.vue` row compares the v3.10.0 merge tree with the
follow-ups against the same upstream baseline. Fork-owned files are left out.

| Upstream file                                                                | Before |  After | Hook                                                                                              |
| ---------------------------------------------------------------------------- | -----: | -----: | ------------------------------------------------------------------------------------------------- |
| `client/src/features/book-requests/components/RequestDetailPanel.vue`        |   54/9 |   18/8 | One `BatchRequestSection` mount; the retry block and `BatchUnitList` live in the fork component   |
| `client/src/features/reader/ReaderView.vue`                                  | 344/46 | 343/46 | Mounts the narration start button and dock target inside the reader content wrapper               |
| `client/src/features/book/components/BookCoverCard.vue`                      |  24/11 |  29/14 | Lazy overlay mount, click-outside while open, root tab stop, focus-visible hover classes          |
| `client/src/features/settings/DownloadClientsPanel.vue`                      |    9/5 |   10/6 | `!isShelfmark` on upstream's new audiobook and comic category fields                              |
| `server/src/modules/book-request/fulfillment/request-fulfillment.service.ts` | 394/48 | 398/48 | `handOff` takes `mediaKind` and returns the per-medium category                                   |
| `server/src/modules/book-request/fulfillment/download-removal.service.ts`    |   83/8 |   84/9 | `sharedLeft` returns early on `isOwnedByBookOrbit`                                                |
| `server/src/modules/book-request/fulfillment/request-import.service.ts`      |  42/12 |  42/12 | Unchanged size; the fork `isContinuationVolume` copy was replaced by upstream's in the same lines |
| `server/src/modules/series/series.repository.ts`                             |   23/0 |   24/0 | `seriesUnitClassFilter` in the fork `findOwnedVolumes`                                            |
| `server/src/modules/user-book-status/reading-attempt.service.ts`             |  154/6 |  160/6 | `bookTransaction` in `importUnlinkedRead`; `recordActivity` takes upstream's threshold gate       |
| `server/src/modules/user-book-status/reading-attempt.repository.ts`          |   65/2 |   64/1 | Upstream's `AttemptTransaction` type lines verbatim                                               |
| `package.json` (root)                                                        |   11/5 |   12/5 | `typecheck:client:fork`                                                                           |

**`typecheck:client:fork`.** Upstream's client `type-check` caps vue-tsc at 6144 MB, and with this merge
the fork's client build peaks at about 6.7 GB, so `verify:fast` and the pre-push hook ran out of memory
(`NODE_OPTIONS` cannot lift a command-line flag). Upstream now allows 8192 MB, and since the 2026-12-17 merge
the fork peaks near 10 GB. The root script runs the same two steps with 12288 MB,
and the root `typecheck` and `typecheck:full` lines, already fork-modified for `typecheck:novel-sources`,
call it instead of `typecheck:client`. `client/package.json` stays byte-identical to upstream. Delete the
script once upstream raises its cap to 12288 or more, or the client peak falls back under upstream's cap.

### Fork admin controller and authorization matrix split

Measured with `git diff -w --numstat upstream/main` on 2026-11-28, closing three follow-ups of the
v3.10.0 merge.

| Upstream file                                                                | Before | After | Where the fork code went                                                                                |
| ---------------------------------------------------------------------------- | -----: | ----: | ------------------------------------------------------------------------------------------------------- |
| `server/src/modules/book-request/book-request-admin.controller.ts`           |   48/3 |   2/2 | `book-request-admin-fork.controller.ts`: release stream, batch create, retry and units                  |
| `server/src/modules/book-request/book-request.module.ts`                     |   54/5 |  56/5 | One import and one `controllers` entry for `BookRequestAdminForkController`                             |
| `server/test/e2e/authorization-matrix/route-inventory/uncovered-routes.json` |  175/1 |   0/0 | `uncovered-routes.fork.json` (171 fork routes); upstream's file is byte-identical again                 |
| `server/test/authorization-matrix.e2e-spec.ts`                               |    0/0 |   6/3 | Loads `routes.fork.json` and `uncovered-routes.fork.json`, spreads `forkPermissionProbes` into `probes` |

**Admin controller.** `BookRequestAdminForkController` keeps `admin/book-requests` and class-level
`ManageBookRequests`, with the same `@HttpCode` and `@Auditable` options, so paths, guards and audit rows
do not change. What stays upstream is `inspectRelease` passing `@CurrentUser()` to the fork's
`inspectRelease(id, dto, user)`. The fork-only `book-request-admin.controller.test.ts` became
`book-request-admin-fork.controller.test.ts`. Checked live on a copy DB with outbound integrations off:
22 calls (each moved route as a superuser and as a user without `ManageBookRequests`, plus bad ids and
bodies and the SSE stream) gave the same status and body on the old and new code, apart from the stream's
`searchedAt`.

**Authorization matrix.** `test/e2e/authorization-matrix/fork-authorization-matrix.ts` owns the fork
inventory rows (`route-inventory/routes.fork.json`: `GET /audiobookshelf/settings`,
`GET /edition-sync/settings`, `GET /web-serials/capabilities`), the fork gap baseline and the allow-path
probes for `audiobookshelf_sync`, `edition_sync` and `web_serial_access`. The "allow-path for each
permission" case, red at 30 vs 33 permissions since before the merge, is green: 46 of 46 with an empty
`SETUP_BOOTSTRAP_TOKEN`. A new fork route goes into `uncovered-routes.fork.json` (or `routes.fork.json`),
never upstream's baseline.

### Audiobookshelf read import extraction

Measured before and after against the same `upstream/main` with `git diff -w --numstat`.
The six files went from 803 changed lines to 350, counting additions and deletions.

| Upstream file                                                         | Before (+/-) | After (+/-) | Remaining hook                                                                                                                      |
| --------------------------------------------------------------------- | -----------: | ----------: | ----------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/modules/user-book-status/reading-attempt.service.ts`      |        160/6 |        47/7 | Core activity handling calls the shared reopen helpers. Date validation and UTC date conversion are exposed for reuse.              |
| `server/src/modules/user-book-status/reading-attempt.service.test.ts` |        531/1 |       285/4 | Core activity and projection coverage; ABS import cases moved to the fork suite.                                                    |
| `server/src/modules/user-book-status/reading-attempt.repository.ts`   |         64/1 |         0/0 | Matches upstream byte for byte.                                                                                                     |
| `server/src/modules/user-book-status/user-book-status.service.ts`     |         18/0 |         4/1 | Passes activity timestamps into `recordActivity` and exposes the existing best-effort Kobo projection for ABS reopen notifications. |
| `server/src/modules/user-book-status/user-book-status.module.ts`      |          0/0 |         1/1 | Exports `ReadingAttemptRepository`.                                                                                                 |
| `server/test/helpers/reading-attempt-repository.fake.ts`              |         21/1 |         0/0 | Matches upstream byte for byte.                                                                                                     |

### v3.10.0 conflict-surface reductions

Measured with `git diff -w --numstat upstream/main`. Before is the v3.10.0 merge tree and after
includes the follow-up fixes.

| Upstream file                                                                        | Before (+/-) | After (+/-) | Remaining hook                                                                                                 |
| ------------------------------------------------------------------------------------ | -----------: | ----------: | -------------------------------------------------------------------------------------------------------------- |
| `server/src/modules/book-request/indexers/adapters/torznab.adapter.ts`               |         79/5 |        13/6 | Calls the fork-owned `torznab-category-names.ts` cache.                                                        |
| `packages/types/src/indexer.ts`                                                      |         92/1 |        18/1 | Uses types from `fork-indexer.ts`.                                                                             |
| `packages/types/src/index.ts`                                                        |         13/0 |        14/0 | Re-exports `fork-indexer.ts`.                                                                                  |
| `server/src/modules/metadata/metadata.service.ts`                                    |        143/9 |        96/9 | Passes series memberships, lock state and the optional identity normalizer to `series-membership-merge.ts`.    |
| `server/src/modules/book-request/fulfillment/request-fulfillment.service.test.ts`    |       560/21 |       47/18 | Fork-only cases moved to `request-fulfillment-fork.service.test.ts`.                                           |
| `server/src/modules/book-metadata-fetch/book-metadata-fetch-orchestrator.service.ts` |          5/0 |         8/0 | Reads with `seriesMemberships.findByBookId` and writes fetched series memberships through the metadata writer. |

### Batch discard outcome

Measured against the same merge tree and upstream baseline.

| Upstream file                                            | Before (+/-) | After (+/-) | Remaining hook                                                                        |
| -------------------------------------------------------- | -----------: | ----------: | ------------------------------------------------------------------------------------- |
| `client/src/features/book-requests/requestOutcome.ts`    |          2/0 |         7/0 | Uses the batch summary for the all-discarded outcome and the count still in the Dock. |
| `client/src/features/book-requests/requestStatusCard.ts` |          0/0 |         4/1 | Reuses the batch predicate and outcome copy for the detail card.                      |
| `client/src/locales/en.json`                             |      2888/48 |     2895/49 | Adds labels and summaries for dock discards and print download history.               |

### Story guide pipeline switch

Measured on 2026-12-04 after the merge of upstream 9f59146e3. Counts are per hook, not whole-file:
`git diff -w --numstat MERGE_HEAD` of a file shared with other hooks also counts the Plus-specific hooks tracked in their own rows below.

| Upstream file                                              | Added | Removed | Hook                                                                                                                                                                  |
| ---------------------------------------------------------- | ----: | ------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/modules/story-guides/story-guides.module.ts`   |     3 |       0 | Import `StoryGuideSelectionModule` and `storyGuideSelectionProviders`, add the module as `Selection` to imports, and list the providers after the ones they override. |
| `server/src/modules/ai-jobs/ai-feature.ts`                 |     2 |       0 | Optional `coverageOf(artifact)` on `AiFeature`.                                                                                                                       |
| `server/src/modules/ai-jobs/ai-job-runner.service.ts`      |     1 |       1 | Assembly stores `Math.min(coverage, run.feature.coverageOf?.(artifact) ?? 1)`.                                                                                        |
| `server/src/modules/ai-jobs/ai-job-runner.service.test.ts` |    11 |       0 | Check the combined coverage with a lower, higher or absent feature value.                                                                                             |
| `client/src/locales/en.json`                               |     8 |       0 | English labels and feedback for the pipeline settings card.                                                                                                           |

The Book Knowledge file-selection hooks in `book.repository.ts` and `book-read.service.ts` are gone. The query is
`BookKnowledgeRepository.knowledgeFileCandidates`.

### Story Guide Plus OpenRouter request overrides

| Upstream file                                           | Added | Removed | Hook                                                                                             |
| ------------------------------------------------------- | ----: | ------: | ------------------------------------------------------------------------------------------------ |
| `server/src/modules/ai/adapters/openai-chat.adapter.ts` |     2 |       0 | Import and call the fork-owned OpenRouter override helper with the adapter's retry omission set. |

### Story Guide Plus batch 1

| Upstream file | Hook                                                                                  | Footprint |
| ------------- | ------------------------------------------------------------------------------------- | --------- |
| None          | Standalone factory and replay bench under `server/src/modules/fork-story-guide/plus/` | 0 lines   |

### Story Guide Plus batch 2

The existing provider registration in `story-guides.module.ts` serves both pipeline choices.
Batch 2 adds the following line replacements. Counts are relative to the end of batch 1.

| Upstream file                                         | Added | Removed | Hook                                                                                                  |
| ----------------------------------------------------- | ----: | ------: | ----------------------------------------------------------------------------------------------------- |
| `server/src/modules/ai-jobs/ai-jobs.service.ts`       |     2 |       2 | Capture a concrete pipeline for a new request and check a failed retry against its recorded pipeline. |
| `server/src/modules/ai-jobs/ai-job-runner.service.ts` |     1 |       1 | Resolve the job's recorded pipeline once before the worker checks the subject, slots or steps.        |
| `server/src/modules/ai-jobs/ai-job-pauses.service.ts` |     1 |       1 | Resolve missing slots for the recorded pipeline during manual and automatic resume.                   |

### Story Guide Plus batch 4

| Upstream file | Hook                                                                                    | Footprint |
| ------------- | --------------------------------------------------------------------------------------- | --------- |
| None          | Nonfiction retention and cards, plus dated abbreviation joins, live in the Plus overlay | 0 lines   |

### Story Guide Plus batch 5

| Upstream file | Hook                                                                                                                       | Footprint |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- | --------- |
| None          | Dated cards, strand labels, narrator ledger, persona detection and cards, and nonfiction sections live in the Plus overlay | 0 lines   |
| None          | Fiction opening checks and labelled world evidence live in the Plus overlay                                                | 0 lines   |

### Story Guide Plus often-together links

| Upstream file | Hook                                                                                          | Footprint |
| ------------- | --------------------------------------------------------------------------------------------- | --------- |
| None          | `plus/often-together.ts` reuses Book Knowledge's `windowLinks`; one call in the Plus assembly | 0 lines   |

### Story Guide Plus tie and join guards

| Upstream file | Hook                                                                                                                             | Footprint |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------- |
| None          | Narrator mention rules, the family join guard, the cover-story rule and the nonfiction concept link cap live in the Plus overlay | 0 lines   |

### Story Guide Plus character timeline

| Upstream file | Hook                                                                                               | Footprint |
| ------------- | -------------------------------------------------------------------------------------------------- | --------- |
| None          | The people card step's optional `note` and `plus/card/card-timeline.ts` build the fork `chronicle` | 0 lines   |

### Story Guide Plus narrator titles

| Upstream file | Hook                                                         | Footprint |
| ------------- | ------------------------------------------------------------ | --------- |
| None          | The Plus people cards and assembly use dated narrator titles | 0 lines   |

### Story Guide Plus beta fixes

| Upstream file | Hook                                                                                    | Footprint |
| ------------- | --------------------------------------------------------------------------------------- | --------- |
| None          | Pipeline, content cache, estimation, reader cuts and card batch recovery use fork files | 0 lines   |

### Story Guide Plus narrator misreadings

| Upstream file | Hook                                                                                               | Footprint |
| ------------- | -------------------------------------------------------------------------------------------------- | --------- |
| None          | Plus corrects narrator readings before merge, reuses them for ties and keeps dominant names public | 0 lines   |

### Story Guide Plus narrator, card and request fixes

| Upstream file | Added | Removed | Hook                                                                           |
| ------------- | ----: | ------: | ------------------------------------------------------------------------------ |
| None          |     0 |       0 | Split narrator decisions and full-card line recovery live in the Plus overlay. |

### Story Guide Plus main-line series

| Upstream file | Hook                                                                                                                        | Footprint |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | --------- |
| None          | Series replay, cross-book event windows, card guards and carried identity prompts live in Plus.                             | 0 lines   |
| None          | Carried people identity facts and their web profile section live in fork files.                                             | 0 lines   |
| None          | Seeded bench replay, cut seed resolution and series identity in cut and focus builds live in fork-owned Plus files.         | 0 lines   |
| None          | Event labels, earlier-book cause ownership, fact restatement and the looks and nature window live in fork-owned Plus files. | 0 lines   |
| None          | Series prompt order, link labels and the cause and retiring rules live in fork-owned Plus files.                            | 0 lines   |
| None          | Series state recovery, candidate budgeting and removal of the closing focus input live in fork-owned files.                 | 0 lines   |
| None          | Same-book cause places and their landing anchors are set in fork-owned assembly (`assemble-cards.ts`).                      | 0 lines   |

### Story Guide Plus chains side by side

Measured with `git diff -w --numstat` against `e7a8b8fb9` (the fork before this branch) on 2026-12-03; the
feature column is this change alone. The total against `upstream/main` is 19 / 9 and includes the model
choices hook above.

| Upstream file                                         | Feature added / removed | Hook                                                                                                                                         |
| ----------------------------------------------------- | ----------------------: | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/modules/ai-jobs/ai-job-runner.service.ts` |                  12 / 5 | Run contiguous `alongside` followers with their leader, check once per group, and report the first rejection in step order after all settle. |

### Story Guide Plus people cap and strand readiness

| Upstream file                                         | Feature added / removed | Hook                                                                                                                                       |
| ----------------------------------------------------- | ----------------------: | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/src/modules/ai-jobs/ai-job-runner.service.ts` |                   2 / 0 | Await optional step preparation before unit enumeration and optional readiness before each sequential unit's fingerprint and cache lookup. |

### Story Guide Plus chapter-grounded portraits

| Upstream file | Hook                                                                                                                                                      | Footprint |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| None          | Character openings, series evidence ordering for deeds, nature and bonds, term and place descriptions, and the star map card sections live in fork files. | 0 lines   |

### Web Story Guide tab

Measured with `git diff -w --numstat upstream/main` on 2026-11-27, the `en.json` and `DetailsTab.vue`
rows on 2026-11-30. The feature column isolates this tab's changes from earlier fork changes in the same files.

| Upstream file                                                    | Feature added / removed | Total added / removed | Hook                                                                                         |
| ---------------------------------------------------------------- | ----------------------: | --------------------: | -------------------------------------------------------------------------------------------- |
| `client/src/features/book/lib/book-detail-tabs.ts`               |                   1 / 1 |                 1 / 1 | Recognize the tab query value                                                                |
| `client/src/features/book/components/detail/BookDetailTabs.vue`  |                   5 / 1 |                 5 / 1 | Read the optional availability flag and insert the tab after Chapters                        |
| `client/src/views/BookDetailView.vue`                            |                   7 / 1 |                21 / 7 | Provide availability, lazy-load the tab and fall back to Details                             |
| `client/src/features/book/components/detail/tabs/DetailsTab.vue` |                   4 / 2 |             158 / 153 | Hide upstream's `StoryGuideCard` while the tab is available (`useStoryGuideCardOnDetails`)   |
| `packages/types/src/index.ts`                                    |                   1 / 0 |                13 / 0 | Re-export the fork recap contract                                                            |
| `client/src/locales/en.json`                                     |                 178 / 0 |             2914 / 47 | Tab, window title, section, toolbar, map, profile card, name fold and unavailable-state copy |

The cut-based ranking lives entirely in the tab overlay and adds no upstream hooks.

While the Story Guide tab is available, the Details tab drops upstream's `StoryGuideCard`: the tab
already shows the same progress, update banner, actions menu and built note. Without the tab the card
returns, so a server without story guides loses nothing.

### Story guide build stats

Measured with `git diff -w --numstat upstream/main` on 2026-11-30. The feature column isolates this
change from earlier fork changes in the same files.

| Upstream file                                             | Feature added / removed | Total added / removed | Hook                                                                                                 |
| --------------------------------------------------------- | ----------------------: | --------------------: | ---------------------------------------------------------------------------------------------------- |
| `server/src/modules/ai-jobs/ai-job-worker.service.ts`     |                   1 / 0 |                 1 / 0 | After a completed job's timings are learned, call the registered feature's optional `published(row)` |
| `server/src/modules/story-guides/story-guides.service.ts` |                   1 / 0 |                 1 / 0 | `statusFor` merges the feature's optional `buildStats(artifact, withCost)` into `guide`              |
| `client/src/locales/en.json`                              |                  10 / 0 |             2913 / 47 | `book.detail.storyGuideTab.buildStats` copy                                                          |

The `StoryGuideInfo.build` field is a module augmentation in the fork types file
`packages/types/src/fork-story-guide-build.ts`, re-exported from `fork-story-recap.ts`, so
`packages/types/src/story-guide.ts` and `index.ts` are unchanged.

### Story guide fact info box

Card facts show only their text. Where a fact has a cause or provenance, a small info button
(`StoryGuideFactInfo.vue`, upstream's `ui/popover`) opens a box with Caused by, First mentioned and
Mentioned again, built by `factInfo` in `story-guide-series.ts`. Each point of an opening has its own
button with the evidence it rests on and the chapter of each item (`evidenceInfo`, drawn by
`StoryGuideOpening.vue`). A point whose evidence all lies past the reader's place is left out. The role,
Now and text sections keep their inline marks. The box sits outside the reader panel, so
`useStoryGuideInfoBoxes.ts` tells the panel's `useModal` to leave Escape and Tab alone while one is open.

The `en.json` row counts the fact info box and the peek links together, once. Measured with
`git diff -w --numstat e7a8b8fb9` on 2026-12-03 (the removed line is `namedFact`, which gained a
trailing comma). The file's total against `upstream/main` is 2924 / 44.

| Upstream file                | Feature added / removed | Hook                                                                              |
| ---------------------------- | ----------------------: | --------------------------------------------------------------------------------- |
| `client/src/locales/en.json` |                  15 / 1 | `book.detail.storyGuideTab.profile.factInfo` and `book.detail.storyGuideTab.peek` |

### Story guide peek links

Each place in the fact info box opens the reader in Peek mode at that spot when the server can map it
(see "Peek links" in the Web Story Guide tab overlay). Measured with `git diff -w --numstat e7a8b8fb9`
on 2026-12-03; the feature column is this change alone. Its `en.json` lines are counted once, in the
fact info box row above.

| Upstream file                               | Feature added / removed | Hook                                                                                     |
| ------------------------------------------- | ----------------------: | ---------------------------------------------------------------------------------------- |
| `client/src/features/reader/ReaderView.vue` |                   2 / 0 | Import and mount the fork's `StoryGuidePeekNotice` inside the EPUB reader's content area |

### Story guide reader panel

The reader panel (see "Reader panel" in the Web Story Guide tab overlay) hooks only fork-owned files
except for its copy. Measured with `git diff -w --numstat HEAD` on 2026-12-05 for the feature column (the
removed line is `clear`, which gained a trailing comma) and `git diff -w --numstat upstream/main` for the
total.

| Upstream file                | Feature added / removed | Total added / removed | Hook                                    |
| ---------------------------- | ----------------------: | --------------------: | --------------------------------------- |
| `client/src/locales/en.json` |                  11 / 1 |            3070 / 171 | `book.detail.storyGuideTab.reader` copy |

### Jobs queue action and request drawer hooks

Measured with `git diff -w upstream/main --numstat`. Totals include the existing fork changes in each file.

| Upstream file                                                      | Added | Removed | Hook                                                                                                            |
| ------------------------------------------------------------------ | ----: | ------: | --------------------------------------------------------------------------------------------------------------- |
| `server/src/app.module.ts`                                         |    16 |       0 | Registers fork modules, including `ForkJobReorderModule`                                                        |
| `packages/types/src/index.ts`                                      |    11 |       0 | Exports fork contracts, including `fork-job-reorder`                                                            |
| `packages/types/src/jobs.ts`                                       |    13 |       1 | Shared action kinds for adjacent movement and starting                                                          |
| `client/src/features/jobs/lib/job-presentation.ts`                 |     9 |       3 | Start uses an action button, adjacent moves stay on the grip, and front-of-queue actions stay in the row menu   |
| `client/src/features/jobs/lib/job-copy.ts`                         |     8 |       7 | Optional per-type action labels and result messages                                                             |
| `client/src/features/jobs/components/JobTableRow.vue`              |    45 |      13 | Reorder grip, Open/Review link with Jobs drawer routing for request URLs, menu-only actions and per-type labels |
| `client/src/features/jobs/views/JobsActivityView.vue`              |    21 |       7 | Drag bindings, per-type results for single-type targets, and the request drawer host in displayed row order     |
| `client/src/features/jobs/views/JobsActivityView.test.ts`          |    37 |       4 | Covers row-only movement, Start in the selection bar and keyboard access during progress refresh                |
| `client/src/router/index.ts`                                       |    18 |       0 | Fork routes, including the request detail child of Jobs Activity                                                |
| `client/src/components/AppLayout.vue`                              |     3 |       0 | Keeps the app view keyed to Jobs Activity while the request drawer is open                                      |
| `client/src/features/book-requests/composables/useRequestQueue.ts` |     1 |       1 | Lets the shared stepper accept Jobs rows adapted to request IDs                                                 |
| `client/src/locales/en.json`                                       |  2753 |     143 | Grip labels, movement results and per-type Move to top copy, alongside existing fork copy                       |

### Release picker: file panel width and Shelfmark search budget

| Upstream file                                                                     | Added | Removed | Hook                                                                                                                                                         |
| --------------------------------------------------------------------------------- | ----: | ------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client/src/features/book-requests/components/ReleaseFileInspectionPanel.vue`     |   141 |      47 | Includes `min-w-0` on the root box so the fork's one-line file names in `ReleaseFileTree.vue` scroll in place instead of widening the release card on phones |
| `server/src/modules/book-request/indexers/indexer-adapter.ts`                     |    26 |       0 | Optional `ReleaseQuery.interactive`, set when a person is waiting on the search                                                                              |
| `server/src/modules/book-request/indexers/indexer-config.service.ts`              |     4 |       1 | Reads the fork's standalone timeout and uses the standard indexer settings error for invalid values on save                                                  |
| `server/src/modules/book-request/indexers/indexer-config.service.test.ts`         |    67 |       0 | Covers timeout resolution, manager precedence, unset values and the save error code on create and update                                                     |
| `server/src/modules/book-request/indexers/indexer-search.service.ts`              |   217 |      45 | Adds the interactive flag to the existing cache key and adapter query, with a helper for the automatic cache fallback                                        |
| `server/src/modules/book-request/indexers/indexer-search.service.test.ts`         |   415 |       9 | Covers flag propagation, one-way cache reuse, refresh, expiry and the query used for candidate refresh                                                       |
| `server/src/modules/book-request/fulfillment/request-fulfillment.service.ts`      |   394 |      48 | `prepareReleaseSearch` marks its search interactive; automation calls `search` directly and leaves it unset                                                  |
| `server/src/modules/book-request/fulfillment/request-fulfillment.service.test.ts` |   482 |      21 | Checks the release picker passes the interactive flag                                                                                                        |

The fork owns `indexer-search-cache.ts`, `indexer-search-timeout.ts` and their tests
under `server/src/modules/book-request/indexers/`.

The fork's `shelfmark.adapter.ts` marks slow sources during automatic searches and cuts their
automatic search budget to 4 seconds. The Requests and Watchlist release pickers and Watchlist
grab warm-up use the full per-source budget, and their failures leave the slow mark alone.
Standalone Shelfmark indexers accept 5 to 180 whole seconds on save and default to 20 seconds.
Picker searches read only their own cache entries. An automatic search without a refresh can
reuse a fresh picker result for the same request, overrides, indexer mode and source IDs when
its own result is missing or expired. The fallback derives the picker key from the existing
cache key by changing its final `interactive` field. This avoids sending another search to private trackers.

The fork-owned `client/src/features/book-requests/__tests__/releaseCandidateFixture.ts` builds full
`ReleaseCandidateItem` fixtures for Requests, Watchlist and Web Serials composable tests.

### 2026-11-14 surface shrink after the v3.8.0 merge

Measured on the v3.8.0 merge tree (`70c6a7cb0`, upstream `c77966cc5`) with
`git diff -w --numstat --diff-filter=M upstream/main`, excluding locales, `*.md`, `*.json`, tests and
`server/test`: **271 modified upstream source files, 11,544 semantic lines before and 10,603 after
(-941).** With tests and locales included, the total fell from 25,939 to 24,169 lines (-1,770). The
2026-11-14 merge review's figure of 257 files and 9,995 lines used a different filter, so compare
against the numbers here.

| Upstream file                                                  | Before | After | Where the fork code went                                                                      |
| -------------------------------------------------------------- | ------ | ----- | --------------------------------------------------------------------------------------------- |
| `metadata-fetch/providers/hardcover/hardcover.client.ts`       | 231    | 51    | `monitored/providers/hardcover-catalog.client.ts` calls upstream `post` (now public)          |
| `metadata-fetch/providers/hardcover/hardcover.types.ts`        | 126    | 5     | `monitored/providers/hardcover-catalog.types.ts`                                              |
| `book-request/fulfillment/request-import.service.ts`           | 402    | 46    | `batch/request-batch-import.service.ts` behind `@Optional() REQUEST_IMPORT_HOOK`              |
| `book-request/fulfillment/book-request-download.repository.ts` | 81     | 7     | `book-request-download-fork.repository.ts` (base class)                                       |
| `book-request/indexers/indexer-operation-lock.ts`              | 47     | 4     | `indexer-shared-slots.ts` (base class, own `runShared` state)                                 |
| `book-request/book-request-self-fulfil.controller.ts`          | 57     | 2     | `book-request-self-fulfil-fork.controller.ts` (same prefix, guards and decorators)            |
| `book-request/book-request.module.ts`                          | 51     | 56    | registers the fork controller and the import hook                                             |
| client `router/index.ts`                                       | 79     | 16    | `router/fork-routes.ts`, spread in place                                                      |
| client `settings/lib/settings-nav.ts`                          | 49     | 12    | `settings/lib/fork-settings-nav.ts`, spread in place                                          |
| `book/audiobook-ebook-progress-sync.service.ts`                | 114    | 98    | `resolveAudioBookPosition` moved to `audiobookshelf/audiobookshelf-audio-position.service.ts` |
| `book/book.service.ts`                                         | 41     | 37    | `resolveAudiobookPositionForExternalSync` pass-through deleted                                |

What stays in upstream files, and why:

- `hardcover.client.ts` keeps the `surfaceFailures` / `timeoutMs` options inside `post` (they
  change how the request itself fails), `queueDelayMs`, the `book_series` line in `BOOK_FIELDS`, and
  exports of `BOOK_FIELDS` and `releasedBy` for the fork queries. `post` takes `op: string`.
- `request-import.service.ts` keeps one optional hook argument and two call lines (`contentPath`, then
  `importBatch`), `claimDestination` / `placeUnit` made public, the `MAX_UNIQUE_SUFFIX_ATTEMPTS`
  export, and the fork's single-download changes that were never batch code (`clientPath`, the
  `readdir` check, `unreadableDownloadMessage`). With the hook absent the import path is upstream's.
- `BookRequestDownloadRepository` and `IndexerOperationLock` now `extend` fork base classes. Their
  fork methods are called from upstream files (`download-monitor`, `download-removal`,
  `request-fulfillment`, `indexer-search`) that already depended on them, so injecting separate fork
  classes would keep the same dependency for about two more lines per caller. This is a deliberate
  exception to the `@Optional()` seam pattern, not a new coupling: removing the fork still means
  editing those callers, exactly as before.

Not attempted in this pass (ask the owner first): `useMediaOverlay.ts` as a fork copy (~430) and
the release inspection extras in `request-fulfillment.service.ts` (~150).

> **2026-10-28: the Storyteller overlay was removed** (see its section). Its 2026-09-24 note on 38
> semantic lines across 6 upstream files is history: the `packages/types` export, the `.env.example`
> Storyteller block and the route, nav and tab entries are gone.
>
> **2026-10-30: the rows below were re-checked after the same-record switch** where the review named
> them; the rest of the table still carries the 2026-09-22 numbers (see "Where the remaining work is"
> for the current total).

Measured 2026-09-22, after the upstream v3.0.0 merge (`970b1525`). Source files only (locales,
tests and docs excluded); per-file numbers are added+removed with `-w`. **80 modified upstream
source files, 1614 semantic lines.** The v3.0.0 merge removed about 68 lines of hooks; the total
is level with 2026-09-16 (1607) only because the per-format release-date work that landed in
between added about 75 lines to the Hardcover client. Fork-authored new files never conflict and
are excluded.

| File                                                                                                     | Semantic          | Owner         | Status                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------- | ----------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scanner/scanner.service.ts`                                                                             | 353 (2026-11-24)  | ABS           | Phase B (fork-internal shrink only; see rejected list)                                                                                                                                                                    |
| `metadata/metadata.service.ts`                                                                           | 134               | ABS           | cover/sidecar precedence, no ABS identifiers                                                                                                                                                                              |
| `metadata-fetch/providers/hardcover/hardcover.client.ts` + `.types.ts`                                   | 168 / 114         | monitored     | author search, contributions, per-format editions; reuse `BOOK_FIELDS`                                                                                                                                                    |
| `user-book-status/reading-attempt.service.ts` / `.repository.ts`                                         | 54 / 0            | ABS           | 2026-11-28 read import extraction; core activity handling remains in the service                                                                                                                                          |
| `book-request/book-request.repository.ts` / `.service.ts` / dto                                          | 47 / 18 / 8       | monitored     | `auto_grab` column, research filter, create passthrough                                                                                                                                                                   |
| `reader/epub/epub.service.ts`                                                                            | 128               | alignment     | `extractSpineText` seam + Range/ETag/HEAD streaming via fork-only `EpubMediaStreamService`                                                                                                                                |
| client `settings/LibrariesSettings.vue` / `LibraryRowActions.vue`                                        | 39 / 10           | ABS           | re-extract metadata library action                                                                                                                                                                                        |
| `authors/authors.repository.ts`                                                                          | 38                | monitored     | name lookup/create + portrait candidates (was 73)                                                                                                                                                                         |
| client `reader/ReaderView.vue` / `epub/composables/useFoliate.ts`                                        | 29 / 15           | alignment     | resume ladder via the `crossFormatResume` open option (was 38 / 37)                                                                                                                                                       |
| `dashboard/dashboard-widget.service.ts`                                                                  | 17                | ABS           | status-change listener (generic, propose upstream)                                                                                                                                                                        |
| client `author/views/AuthorsView.vue` / `AuthorTile.vue` / `AuthorIndexRow.vue`                          | 35 / 25 / 25      | monitored     | monitor action via `useMonitorAuthorAction()`                                                                                                                                                                             |
| `.github/workflows/container-image.yml`                                                                  | 32                | fork          | deliberate: any-branch manual builds + stable branch-name image tag; `APP_VERSION` is the newest `CHANGELOG.fork.md` version plus the commit (`3.12.0-m1+fe2bd7f`, else `sha-<12>`) so the sidebar names the fork release |
| client `router/index.ts` / `useSidebarNav.ts` / `settings-nav.ts` / `AppSidebar.vue`                     | 28 / 21 / 19 / 12 | mixed         | route, nav and badge registration (ABS + monitored)                                                                                                                                                                       |
| `achievement/achievement.repository.ts`                                                                  | 4                 | ABS           | `'audiobookshelf'` in upstream's two source `IN` lists (was 22)                                                                                                                                                           |
| `common/utils/ssrf.utils.ts`                                                                             | 0 (was 21)        | ABS           | byte-identical to upstream since 2026-11-19; fork callers use upstream's `isLinkLocalOrMetadataAddress`                                                                                                                   |
| client `book-requests/components/RequestSearchPanel.vue`                                                 | 20                | monitored     | quick-monitor bell via `useMonitorGroupAction()` (was 75)                                                                                                                                                                 |
| `.env.example` / `Dockerfile` / `config/config.ts`                                                       | 17 / 15 / 6       | alignment     | whisper stage + alignment config, additive                                                                                                                                                                                |
| `audiobook/audiobook.service.ts` / `.module.ts`                                                          | 12 / 0            | ABS+alignment | `book:progress-changed` emit from `putPlaybackState` - **propose upstream**                                                                                                                                               |
| `book-request/fulfillment/request-automation.service.ts` / `indexers/indexer-search.service.ts` / module | 13 / 11 / 4       | monitored     | `grabAllowed`, `IndexerSearchRequest` Pick, exports                                                                                                                                                                       |
| client `book/.../tabs/DetailsTab.vue`                                                                    | 191 (30+/161-)    | alignment     | `LinkBookControl` + `useBookProgressRefresh`; upstream read-aloud sync popover removed                                                                                                                                    |
| `metadata/metadata-extraction.service.ts`                                                                | 12                | ABS           | the extractor seam itself                                                                                                                                                                                                 |
| client `useLibraryCreator.ts`                                                                            | 12                | ABS           | UI registration                                                                                                                                                                                                           |
| `book/book.service.ts` / `book.controller.ts`                                                            | 10 / 8            | ABS           | progress emit for file progress; `BULK_COVER_REFRESHER` seam (was 19)                                                                                                                                                     |
| `authors/authors.module.ts` / `author-enrichment-executor.service.ts`                                    | 9 / 8             | monitored     | export + `allowOrphan` flag                                                                                                                                                                                               |
| `app.module.ts`                                                                                          | 20                | all           | fork module registrations, including `ForkStoryGuideModule` (2 lines)                                                                                                                                                     |
| `position-converter/position-converter.module.ts`                                                        | 1 (1+/1-)         | story guides  | exports `EpubDomService` for the recap route                                                                                                                                                                              |
| `notification/notification.service.ts`                                                                   | 34                | web serials   | `groupKey` passthrough and `upsertByGroupKey` (rewrite a group's newest row in place)                                                                                                                                     |
| `notification/notification.repository.ts`                                                                | 20                | web serials   | `updateLatestByGroupKey`, type taken from `excluded` on the group upsert                                                                                                                                                  |
| client `notifications/components/NotificationItem.vue`                                                   | 139               | monitored     | release-available icon and the request action on Watchlist release notifications                                                                                                                                          |
| `packages/types/src/notification.ts`                                                                     | 10                | mixed         | four enum members, two categories and their meta entries (monitored, web serials)                                                                                                                                         |
| `packages/types/src/notification.ts`, `system-notification-copy.ts` (Reddit alert)                       | 2 / 3             | mixed         | one type and its meta entry; one import and one case; its test grows by 22 lines                                                                                                                                          |
| `scripts/migrate.ts`                                                                                     | 2                 | ABS           | pre-migrate row parking call (generic name, no ABS identifiers)                                                                                                                                                           |
| `scanner/scanner.controller.ts` / `scanner.repository.ts`                                                | 7 / 2             | ABS           | re-extract endpoint                                                                                                                                                                                                       |
| `achievement-events.service.ts` / `koreader.service.ts`                                                  | 6 / 3             | ABS+alignment | `occurredAt` widening - **propose upstream**                                                                                                                                                                              |
| `metadata-fetch.module.ts` / `providers/goodreads/goodreads.provider.ts`                                 | 2 / +3/-1         | mixed         | `GoodreadsProvider` exported, `fetchHtml` public (was a copy), and optional `onBookPage` observer                                                                                                                         |
| `metadata-fetch.module.ts` / `providers/amazon/amazon.provider.ts`, `amazon.scraper.ts` and its test     | small; test 51/0  | mixed         | `AmazonProvider` exported, optional `onReviewSummary` observer, one `reviewSummary` field                                                                                                                                 |
| `scanner/lib/classify.ts`                                                                                | 1                 | ABS           | `metadata.json` sidecar recognition (was 6)                                                                                                                                                                               |
| Book Knowledge: 17 files, `ReaderView.vue` 27 the largest (2026-11-24, uncommitted)                      | 91 total          | knowledge     | see the per-file table in its overlay section                                                                                                                                                                             |
| Book Knowledge entry and description rules                                                               | 0 added           | knowledge     | fiction role review skips names, context filtering, shared-line retries and description refresh                                                                                                                           |
| Book Knowledge fiction line prompts                                                                      | 0 added           | knowledge     | lasting details by kind and stat or skill labels visible at the unit cutoff                                                                                                                                               |
| Book Knowledge About and Now prose                                                                       | 0 added           | knowledge     | core identity facts, situational Now lines, and fiction prose checks in fork-owned files                                                                                                                                  |
| everything else                                                                                          | <= 6 each         | mixed         | enum members, `Record<Union>` exhaustiveness, trivial registrations                                                                                                                                                       |
| `client/src/locales/*.json`                                                                              | ~60 each          | all           | i18n keys, trivial conflicts                                                                                                                                                                                              |

Zeroed on 2026-09-16: `app-settings/app-settings.service.ts` (62 -> 0), `app-settings.controller.ts`
(17 -> 0), `common/constants/app-settings.constants.ts` (16 -> 0) and `seed/seed.service.ts`
(2 -> 0) - monitored settings moved into a monitored-owned table; `metadata-fetch/providers/goodreads/*`
header-stack copy replaced by a call to upstream's now-public `fetchHtml`. Earlier zeroings (v2.7.0):
`hardcover/hardcover-import.service.ts`, `metadata/extractors/audio.extractor.ts`, client
`LibraryCreatorMetadata.vue`.

**`ReadingLogTab.vue` / `DetailsTab.vue` live refresh (adopted from upstream).** Both tabs call
upstream's `useBookProgressRefresh()` (the same `book:progress-changed` subscription, debounced
250 ms), so the reading-log and details tabs live-update for **every** progress source. The fork's
earlier inline subscription filtered by `bookId`; upstream's callback carries no payload, so that
guard is gone and a burst of any book's progress costs one refetch of the open tab. Proposing that
upstream pass the event to the callback would restore the guard for free.

One backend line travels with it: the ABS sync emits `book:progress-changed` with `source:
'audiobookshelf'`, which required adding `'audiobookshelf'` to the `BookProgressChangedEvent.source`
union (`packages/types/src/scanner.ts`) and its server twin (`achievement-events.service.ts`). This is
the **same enum-widening pattern** already carried for `reading_sessions.source` /
`reading_attempts.origin` (commit `be8bd0e0`): a provider naming itself in a shared enum, additive and
removable (drop the plugin and the member is simply unused). It belongs on the same **propose-upstream**
list as those enum members - the alternative, reusing a false `web_reader`/`koreader` literal, would
write dishonest source data.

**ABS never writes `reading_attempts.external_provider`/`external_id`.** That slot is upstream
Hardcover's link target (`hardcover.repository.ts` `linkReadingAttempt` only stamps an attempt whose
slot is empty or already Hardcover's, else reports a conflict), and an earlier version of ABS sync
stamped it too, so every ABS-touched book permanently failed Hardcover sync with `read_link_conflict`.
ABS provenance is `origin: 'audiobookshelf'` alone. `AudiobookshelfReadingAttemptService.importUnlinkedRead` dedupes
finished imports by origin plus finish date, checking soft-deleted rows too so a user-deleted import
stays deleted instead of resurrecting on the next sync. The schema-bootstrap overlay in
`audiobookshelf-schema.ts` runs an idempotent `UPDATE` on every boot to clear any legacy stamps left
by the old behaviour.

**Read import ownership.** The fork service in `user-book-status/audiobookshelf-reading-attempt.service.ts`
is registered by `AudiobookshelfModule` and uses the upstream per-book transaction and date validation.
`UserBookStatusModule` exports `ReadingAttemptRepository` for that transaction. The ABS service owns the
reopen status event and best-effort Kobo projection through `UserBookStatusService.projectToKobo`.
`reading-attempt-history.queries.ts` owns the transaction-scoped history reads, and
`reading-attempt-reopen.ts` shares the repeat and recent-finish rules with core `recordActivity`.
The ABS import suite uses the upstream fake's attempt rows through a fork-owned history fake.

**First reads respect the library reading threshold (since the v3.10.0 merge).** Upstream's
`recordActivity` opens no attempt below the threshold when the book has no active and no completed read.
The ABS pull mirrors it before `importUnlinkedRead`: for an unfinished listen on an `unread` or
`want_to_read` book with no completed read (`findFirstReadGatesForBooks`, one chunked query per run), it
applies the position but opens no attempt and changes no status until the progress reaches the threshold.
The status watermark still advances, so a held book is not re-processed every hot-tier tick; a later
listen moves `mp.lastUpdate` and makes it due again. A lowered library threshold therefore applies from
the next listen or a forced sync. The raw `reading_threshold` is used, not upstream's clamp to the finish
threshold.

**`audiobook_progress` is shared with upstream's web player (since v2.10.0).** The row carries
`revision` (optimistic concurrency: the player sends `baseRevision` and reloads on 409),
`captured_at`, `operation_id` and `manifest_revision`. Both fork writers honour it: ABS
(`upsertAudioProgressGuarded`) uses `revision` as its compare-and-set base, bumps it, and stamps
`captured_at` from the ABS media-progress time; the alignment projection
(`projectAudiobookProgress`) keeps its newest-wins `updatedAt` guard but also bumps `revision` and
stamps `captured_at`. Neither touches `operation_id` or `manifest_revision`. Do not route either
writer through `AudiobookService.putPlaybackState`: it derives read status from percentage (ABS
decides on "finished" instead) and has no freshness guard (the projection needs one).

**`dashboard-widget.service.ts` live-cache invalidation (generic, not ABS-coupled).** The
"Currently Reading" header is served from a 120s `liveCache`, while the scrollers
(`dashboard.service.ts`, e.g. Continue Listening) are uncached. So a status change - from **any**
source - surfaced on the scrollers up to two minutes before the header. The fix subscribes
`DashboardWidgetService` to the _existing_ `book.status-changed` event (Node `EventEmitter`, same
`.on()` pattern as `StorygraphEventListener`) and calls upstream's `liveCache.clearForScopePrefix`
(shipped in v3.0.0, which let the fork drop its own per-user scope tracking), so the header
refetches the moment status flips. `dashboard.module.ts` imports `AchievementModule` (already
exported) to inject the emitter. Nothing here is Audiobookshelf-specific - it fixes the lag for Kobo,
KOReader and manual edits too - so it is a **generic upstream improvement and should be proposed
upstream**. It survives plugin removal untouched. Carried because the ABS reread flip is what made the
lag visible.

## Reading-alignment overlay (second permanent feature)

The fork carries a **second** overlay beside Audiobookshelf: **ebook <-> audiobook cross-format
alignment**. A Whisper build samples the audiobook, matches transcripts to EPUB spine text, and stores
anchors; a progress-sync listener projects progress across the plain EPUB and the audio files of one
book - gated by a movement
classifier that only trusts an actively-read side (sudden seeks are quarantined until reading
continues from them for two minutes) - and an open-time resolver
returns a precise ebook resume point. Whisper aligns the book's plain EPUB only: `findEbookFile` skips
EPUBs with a media overlay, and `ReadingAlignmentPairService` reports no pair for any book that holds
one (`hasReadAlong`), so nothing builds, resolves or projects whisper there, because upstream's read-aloud sync already joins a read-along to the audio and to
the plain EPUB exactly through its SMIL playlist. Upstream has no analogue for a book without a
read-along, so this is maintained here indefinitely under the same rules as ABS.

The Position sync UI still uses the read-aloud status and error messages in English. After a
translation sync, remove any revived `book.detail.details.readAloudSync` keys absent from English.

**Owned (fork-only) modules - never conflict:** `server/src/modules/reading-alignment/`,
`packages/types/src/reading-alignment.ts` (including the `CrossFormatResume` response),
`server/src/modules/audiobook-chapters/audio-play-order.service.ts`,
`server/src/common/utils/audio-timeline.utils.ts`, and the client feature files
(`features/reader/shared/composables/useCrossFormatResume.ts`,
`features/reader/epub/composables/crossFormatResumeNav.ts`, and the `*Control.vue` components). The
Position sync panel is owned as well, all under `client/src/features/book/`:
`components/detail/tabs/edition-link/` (`chain-ui.ts`, `EditionCover.vue`, `PositionSyncTicks.vue` and
every `SyncChain*.vue`: `SyncChainAbsDetails`, `SyncChainAbsSearch`, `SyncChainActionButton`,
`SyncChainCard`, `SyncChainChevron`, `SyncChainConnector`, `SyncChainGhost`, `SyncChainPanel`,
`SyncChainPlaceholder`, `SyncChainRailSwitch`, `SyncChainReadAloudSlot`, `SyncChainReadAloudStepper`,
`SyncChainRow`, `SyncChainSettingsLink`), `composables/` (`useSyncChainPanel.ts`,
`useSyncChainReadAloud.ts`, `useAudiobookshelfSyncActions.ts`, `useAudiobookshelfSyncLink.ts`,
`useReadingAlignment.ts`) and `lib/` (`sync-chain.ts`, `sync-chain-messages.ts`, `sync-chain-view.ts`,
`read-aloud-defaults.ts`, `abs-sync-status.ts`, `position-sync.ts`). The `edition-link/` folder name and the
`book.detail.editionLink.*` i18n namespace are kept as misnomers; renaming them would only churn.
The trigger shows only when there is something to sync or set up: two of EPUB, read-along and audio,
or Audiobookshelf set up for the book's audio. With a read-along the chain reads ebook, read-along,
audio, joined by upstream's read-aloud sync; without one, ebook and audio are joined by whisper and a
read-aloud slot trails the audio. The slot runs upstream's generator (`useReadAloud`, gated like the
Files tab: `library_generate_read_aloud` and not a demo account) and hides wherever upstream hides its
entry, unless a job is running or failed. Create starts a job in one click with the defaults
upstream's `ReadAloudDialog` would start with (`lib/read-aloud-defaults.ts`) and opens the dialog
instead when no supported language is known; Modify opens the dialog, rendered by `LinkBookControl`
outside the popover; a job shows queued, processing (upstream's steps and percent), review or failed,
and Review opens the Files tab with `?readAloud=details`. A published job reloads the book so the chain
switches to ebook, read-aloud, audio.

**Schema decoupling (same pattern as ABS):** two tables - `audiobook_alignment` and
`audiobook_alignment_anchor` - are applied at runtime by `ReadingAlignmentSchemaBootstrapService`
(`OnApplicationBootstrap`) from SQL embedded in the module's `schema/*-schema.ts`. They are **not** reachable from
`db/schema/index.ts` (drizzle-kit ignores them; `db:generate` reports no changes), use `db.select()`,
and add no migration to `server/src/db/migrations/`. `ReadingAlignmentSchemaBootstrapService` also resets
interrupted `building` rows on boot. `book_edition_links`, `book_edition_read_along_offsets` and the
`storyteller_*` tables stay in existing databases unreferenced; nothing creates or reads them.

**Live ebook projection (fork column `reading_progress.alignment_projected_at`):** when the audiobook
side advances, the sync writes the mapped percentage onto the ebook's `reading_progress` row so every
view of the ebook's progress agrees with the audiobook. It never touches `cfi`, and on update it leaves
`updated_at` and `last_read_at` alone, so the open-time resolver still fires and the reader's Undo still
has its target. A row is a projection while `alignment_projected_at >= last_read_at`; any real read bumps
`last_read_at` through the upstream table's `$onUpdateFn`, so no writer ever clears the column. Per the
fork-column rule it is nullable, added with `ADD COLUMN IF NOT EXISTS` from the module's own bootstrap
SQL, and read or written only through the module-local `pgTable` in
`modules/reading-alignment/schema/reading-progress-projection.schema.ts`.

**Seams / hooks in shared files (keep minimal + generic):**

| Shared file                                             | Hook                                                                                                                                                                                                    | Conflict cost                                                                                                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.module.ts`                                         | register `ReadingAlignmentModule` (20 lines across all fork registrations, including `ForkStoryGuideModule`)                                                                                            | 2 lines, trivial                                                                                                                                                                                                |
| `reader/epub/epub.service.ts`                           | `extractSpineText()` added (spine text for matching/backfill); Range/ETag/HEAD streaming of EPUB media through `EpubMediaStreamService` (`epub-media-stream.service.ts`, `epub-zip-range.ts`)           | real; generic methods - keep them generic                                                                                                                                                                       |
| `config/config.ts`                                      | `whisperPath`/`whisperModel`/`ffmpegPath`/`readingAlignment*` on `appConfig`                                                                                                                            | additive                                                                                                                                                                                                        |
| `achievement-events.service.ts` + `koreader.service.ts` | `occurredAt` (effective activity time) on the progress event                                                                                                                                            | **generic, shared with ABS**, additive/removable - propose upstream                                                                                                                                             |
| `packages/types/src/index.ts`                           | `export * from "./reading-alignment"`                                                                                                                                                                   | 1 line, trivial                                                                                                                                                                                                 |
| client `DetailsTab.vue`                                 | `<LinkBookControl>` in the action bar, replacing upstream's read-aloud sync popover (the invite chip stays upstream's); passes `editionProgress`, forwards `saved`                                      | keep additive (do not relocate upstream buttons)                                                                                                                                                                |
| client `read-aloud/components/ReadAloudJobCard.vue`     | optional `initialDetailsOpen` prop seeding `detailsOpen`, so the panel's Review lands with Details expanded                                                                                             | 2 lines, trivial                                                                                                                                                                                                |
| client `book/.../tabs/FilesTab.vue`                     | consumes `?readAloud=details` once (like upstream's `readAloud=create`), passes `initial-details-open` to the job card and scrolls it into view                                                         | ~12 lines, additive                                                                                                                                                                                             |
| client `ReaderView.vue`                                 | open-time `fetchEbookCrossFormatResume(bookId, fileId)`, passed to `useFoliate` as the `crossFormatResume` open option; the server answers only for the aligned plain EPUB of a book with no read-along | one option field, one branch, a `{ crossFormatResumed }` return                                                                                                                                                 |
| `audiobook-chapters/audiobook-chapters.module.ts`       | register and export `AudioPlayOrderService`                                                                                                                                                             | 2 lines, trivial                                                                                                                                                                                                |
| `book/audiobook-ebook-progress-sync.service.ts`         | `resolveAudioBookPosition` + the `AudioPlayOrderService` injection, feeds the ABS push; `itemDurations` gives a track-boundary clip of unknown length the rest of its section's declared length         | ~30 lines; since 2026-11-19 the guard is `clockItems`, an adapter over upstream's `locateItemByNarratedSeconds` and timeline helpers; drop it once upstream stops treating an unknown-length clip as open-ended |
| client `ReadingLogLedger.vue` / `ReadingLogTab.vue`     | one `audiobookshelf` pill token (ABS); `useBookProgressRefresh` (6 lines)                                                                                                                               | trivial                                                                                                                                                                                                         |
| `Dockerfile`                                            | `whisper-builder` stage compiles whisper.cpp `v1.9.1` (CPU-only, static) -> `whisper-cli`; runtime adds `libstdc++`/`libgomp`                                                                           | isolated stage + one COPY                                                                                                                                                                                       |

**Runtime deps (feature is OFF by default):** `whisper-cli` (bundled) + `ffmpeg` (already present) +
a GGML model, downloaded automatically on first build into `<APP_DATA_PATH>/models` (`WhisperModelService`;
`WHISPER_MODEL` defaults to `base.en`, accepts any whisper.cpp model name or an absolute file path).
Enable with `READING_ALIGNMENT_ENABLED=true`; `WHISPER_PATH` defaults to the bundled binary;
`FFMPEG_PATH` defaults to `ffmpeg`. See `.env.example`.

**Plugin removal:** unregister `ReadingAlignmentModule` in `app.module.ts`. The app still builds and
runs: the resolver route 404s and the client falls back to its normal saved-position restore; the
progress-sync listener simply isn't registered; the Position sync panel still shows its ABS and
read-aloud rows, and only the whisper connector shows "Not aligned" with no backend (the status route
404s). The fork Vue component files must remain for the client to compile (expected UI-registration
coupling). The two tables are left in place, unused.

**Watched cross-module import:** `audiobookshelf-match.utils.ts` (ABS) imports the pure helpers
`applyPathMappings`/`pathMatchesPrefix` (and the `PathMapping` type) from upstream's `migration/planner/`
for the path-mapping match tier, rather than reimplementing it. Signature drift (a rename, a moved file, a
changed parameter) breaks it at typecheck; behaviour drift that keeps the signature is caught by the
upstream-contract tests in `audiobookshelf-upstream-contract.test.ts`, which pin the no-match passthrough,
longest-source-prefix ordering, the skipping of a prefix that normalizes to empty, and
`pathMatchesPrefix`'s trailing-slash handling. Re-point or inline the two functions if they move.
Audio-format predicates in ABS and `reading-alignment` come from
`@bookorbit/types` (`AUDIO_FORMAT_LIST` / `isAudioFormat`), not from `scanner/lib/classify.ts`.

**Audio play order must match upstream's manifest.** Every consumer of an absolute audio position
(the ABS push through `resolveAudioBookPosition`, and the whisper build, resolve, sync and pair
services through `reading-alignment.repository.ts`) gets the clock from the fork-only
`AudioPlayOrderService` (`audiobook-chapters/audio-play-order.service.ts`). It orders tracks with
upstream's `orderAudiobookTracks`, resolves stored chapters with `resolveStoredAudiobookChapters` and
snaps rounded file boundaries onto chapter starts with `snapAudioFileStarts`
(`common/utils/audio-timeline.utils.ts`); `buildAudioTimeline` consumes the result. A divergent order
or start silently writes wrong percentages. A snapped start is part of the alignment content hash, so
a book whose boundaries move is rebuilt; starts that match the summed durations are left out of the
hash, so alignments built before snapping stay fresh. The projection's percentage divides by the sum
of file durations (upstream's player prefers `book_metadata.duration_seconds`); they differ only when
that column is overridden.

**Merge notes:** the progress-sync projection into reading-state is the irreducible core coupling (like
ABS). `extractSpineText` on `epub.service.ts` is the one seam worth watching on an upstream EPUB
refactor. The `occurredAt` widening is shared with ABS - resolve it once. The `BOOK_PROGRESS_CHANGED`
emit in the ABS pull is ordered after upstream's `syncEbookProgressForAudiobookPlayback`, like
`audiobook.service.ts`.

## Monitored overlay (third permanent feature)

Picked Watchlist grabs check the joined request destination with upstream's library file policy before warming the release or starting a download.
The author monitor's ebook and audiobook destination pickers disable read-only libraries and display upstream's translated label.

The fork carries a **third** overlay: Sonarr-style monitoring of authors and individual books.
Bibliographies are reconciled from Hardcover, Goodreads and Audible (Google Books corroborates),
each work gets per-format (ebook / audio) release dates, a release watcher notifies the owner when
a monitored release becomes available, and per-format auto-download rides the upstream
book-requests pipeline through a fork-owned nullable `book_requests.auto_grab` column. Upstream has
no analogue (its release profiles filter releases per request; they do not watch authors), so this
is maintained here indefinitely under the same rules as ABS.

**Owned (fork-only) code - never conflicts:** `server/src/modules/monitored/` (providers, reconcile,
schema, settings, release watcher, notifier, scheduler), `client/src/features/monitored/`,
`packages/types/src/monitored.ts` and `monitored-settings.ts`, and the book-request auto-grab
bootstrap plus its module-local `pgTable` under `server/src/modules/book-request/schema/`.

**Schema decoupling (same pattern as ABS):** eight monitored tables plus `monitored_settings` are
applied at runtime by `MonitoredSchemaBootstrapService` from SQL embedded in
`modules/monitored/schema/monitored-schema.ts`, never reachable from `db/schema/index.ts`, and read
through `db.select()` on module-local `pgTable` declarations. Monitored settings live in the
monitored-owned table, not in `app_settings` (they did until 2026-09-16; the legacy keys are read
once to seed the table and then ignored).

**Covers:** a work's `coverUrl` comes from Hardcover only (`cluster-merger.ts`). Audible's art is
kept apart as `audioCoverUrl` (`author_catalog_works.audio_cover_url`, added by the bootstrap) so a
client can show the audiobook cover of a release it does not own yet; existing works fill it on
their next catalog refresh.

**Seams / hooks in shared files (keep minimal + generic):**

| Shared file                                                                       | Hook                                                                                                | Conflict cost                                               |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `metadata-fetch/providers/hardcover/hardcover.client.ts` + types                  | author search + contributions queries, opt-in `surfaceFailures`; reuses `BOOK_FIELDS`               | real; the largest monitored hook, generic GraphQL           |
| `book-request/book-request.repository.ts`                                         | `auto_grab` column join, create passthrough, `findDueForResearch(instanceAutomationOn, ...)`        | real                                                        |
| `book-request/fulfillment/request-automation.service.ts`                          | `grabAllowed(request, settings)` = `request.autoGrab ?? settings.autoGrabEnabled`                   | real; see the auto-search note below                        |
| `book-request/indexers/indexer-search.service.ts`                                 | `IndexerSearchRequest` Pick so monitored can search without a full request row                      | additive                                                    |
| `book-request/book-request.service.ts` + `dto/`                                   | thread `autoGrab` / `deferAutomation`                                                               | additive                                                    |
| `book-request/book-request.module.ts`, `authors/authors.module.ts`                | exports used by the monitored module                                                                | trivial                                                     |
| `authors/author-enrichment-executor.service.ts`                                   | `allowOrphan` flag                                                                                  | additive                                                    |
| `authors/authors.repository.ts`                                                   | name lookup/create + portrait candidates (orphan delete moved to the monitored store on 2026-09-16) | real                                                        |
| `packages/types/src/notification.ts`, client notification groups                  | one notification type + category                                                                    | trivial (enum-widening, same pattern as ABS)                |
| client `book-requests/components/RequestSearchPanel.vue`                          | quick-monitor bell, state in `useMonitorGroupAction()`                                              | additive                                                    |
| client `author/views/AuthorsView.vue`, `AuthorTile.vue`, `AuthorIndexRow.vue`     | monitor action + menu item via `useMonitorAuthorAction()`                                           | additive                                                    |
| client `router/index.ts`, `useSidebarNav.ts`, `AppSidebar.vue`, `settings-nav.ts` | route / nav / badge registration                                                                    | additive (upstream restructures these; expect small merges) |

**Auto-search decision (deliberate, revisit if it bites).** Upstream skips unattended re-search when
either instance toggle (auto search, auto grab) is off. The fork's `findDueForResearch` uses
`coalesce(auto_grab, instanceAutomationOn)`, so a monitored request (`auto_grab = true`) keeps being
re-searched even when the operator turns instance auto-search off; ordinary requests still follow
the instance toggles. Monitoring is itself the opt-in that spends those indexer queries, and
turning monitoring off stops it. If you want the instance toggle to win, gate as
`autoSearchEnabled && coalesce(auto_grab, autoGrabEnabled)`.

**Ownership.** Monitored rows are owner-scoped with no superuser bypass (stricter than
`SmartScopeService`); every mutating route is permission-gated. Upstream's delegated-admin fix
(v2.10.0) does not apply: monitored uses `isSuperuser` only to widen library visibility, matching
upstream's own `findCards` idiom.

**Plugin removal:** unregister `MonitoredModule` in `app.module.ts`. Nothing upstream depends on the
monitored tables any more (the last raw `monitored_authors` reference in `authors.repository.ts`
moved into the monitored store on 2026-09-16). The client's route and sidebar registrations remain
as expected UI-registration coupling.

**Deferred (known, not yet done):**

- `reconcile/observation-matcher.ts` `normalizeText` is ASCII-only where upstream's
  `common/text-match/title-match.ts` `normalizeTitleText` is Unicode-aware; non-Latin titles
  normalize to empty and fall back to the degenerate-core guards. Adopting upstream changes
  clustering keys for existing catalogs, so it needs a re-reconcile test first.
- `leaseReleaseEvent` in `monitored-store.service.ts` is not transactional with `notify()`; a crash
  between lease and dispatch leaves `notifiedAt` set and the notification is never retried.
  A stale-lease reaper would close it.

**Release picker.** The Watchlist search routes and the grab route's warm-up mark their indexer
searches interactive so that Shelfmark uses the full per-source budget.

**Background eligibility.** Every background path that can submit a request on an owner's behalf
(the fetch job, fetch-event items, follow-ups, the release watcher and its recheck before fan-out,
and `fanOut` itself) checks `isEligibleMonitoredUser` (`monitored/monitored-user.utils.ts`): the owner
is active and is a superuser or holds `BookRequestAccess`. The owner is reloaded where a step runs
later, so a permission revoked between announce and fan-out stops the request. The only ungated
submitters are the controller routes, which carry `@RequirePermission(Permission.BookRequestAccess)`.

**Release patterns.** The release probe classifies each work as same-day, ebook-first, audio-first or
audio-only so far (spec: `docs/specs/release-pattern-classifier.md`). The class comes from the work's own
dates, a dated print edition, the Audible Original flag (`author_catalog_works.audio_program`, from
`program_participation` / `OR_ORIG_` SKU in `product_attrs`), or the monitor's own series and author
history, read in one bounded query per probe batch. It drives a guessed expected date and the recheck
cadence (daily for 28 days around the sibling format's release, every 6 hours around a same-day release)
and defines `monitoredWorkIsAudiobookOnly`. The guess lives in its own `pattern_*` / `expected_*` columns
on `author_catalog_work_releases` and never reaches `release_date`, the catalog columns, the overlay or
the ledger. Hardcover edition evidence also reads `edition_format`, so a Kindle edition misfiled as print
counts as an ebook. A format the probe has not classified yet is never audiobook-only, and a single
work request never refuses an ebook; only bulk requests skip audio-only works. The scheduled probe checks
up to 100 works an hour. A manual author refresh also rechecks that author's undated formats (Hardcover
only, up to 50 works, newest first) instead of waiting for each row's turn; a refresh pressed while a
scheduled fetch is still queued upgrades it, and the fetch job sends its idle event after the follow-ups
rather than before, so a page settling on that event shows the new dates. Undated ebooks it rechecks get Apple on the next sweep. All code is fork-owned. The one upstream
file touched is `client/src/locales/en.json`, which gains the `monitored.slot.pattern.*` keys (additive,
inside the fork's `monitored` block).

### Author books without following

`GET /monitored/author-preview?authorName=&localAuthorId=` (`MonitoredAuthorPreviewService`) lists every
book of an author nobody has to follow. It runs the followed authors' own reconciliation
(`MonitoredCatalogService.previewCatalog`) with the reader's provider keys and writes nothing: no monitor,
releases, requests or notifications. The list is kept in memory for a day (an hour when Audible or Goodreads
failed, 10 minutes when empty), shared by every reader, at most 100 authors and two fetches at a time. A failure
is kept 15 seconds, for the reader whose keys it came from. Ownership is matched per read, only among books the
reader's libraries and content filters let through (`MonitoredStoreService.visibleBooksCondition`). A fetch longer than 8 seconds answers
`fetchState: "fetching"` and the client asks again. Lectern reads it when `SERVER_FEATURES` has
`author-preview`, which is the only line outside fork-owned files.

### One book per work across formats

The Watchlist files the formats of a work into one book record, the way the request form's "both" and
a book page's Request button do. `monitored-autorequest.service.ts` owns all of it:

- Backfill (`fanOut`), the release watcher and bulk request group their candidates by work
  (`submitThrottledByWork`), so the two formats of a work that are due in the same pass reach
  `submitWork` together. With the same sources they go through upstream's `submitPair`, which links
  the two requests as companions. A refused pair falls back to one format at a time, and each format
  is settled and reported on its own, so a broken destination for one format still files the other
  and stops only that format for the rest of the pass. Deferral still counts requests, so a pass of
  pairs starts no more searches at once than a pass of singles.
- A single format whose other format is already a library book (`matchedBookIds`, or the book the
  other format's request landed as when the work's match has not caught up) is submitted with that
  book as `targetBookId`, upstream's request-from-book-page path, but only when the book is in the
  library configured for this format (any library when none is). A `SUBMIT_TARGET_BOOK_*` refusal
  files it again without the book.
- A single format whose other format has a request on the work but no library book yet is paired with
  that request after submit, through the fork-owned `BookRequestCompanionLinkService`, which wraps
  upstream's `linkCompanions` and only links to a live partner. Upstream's `RequestCompanionService`
  then lands whichever arrives second in the first one's book.

Both formats must target the same library: upstream never joins a book across libraries unless the
request names the book.

## Discover personal picks overlay

Discover recommends catalog and curated titles based on each reader's finished and rated books. The
fork owns `server/src/modules/recommendations/` (API under `/recommendations`, catalog pipeline, storage and
scheduling), `client/src/features/recommendations/` and `packages/types/src/recommendations.ts` (the response
contract). Upstream's own Discover owns `discover` paths; see the 2026-12-26 merge log entry. The pure pipeline matches works with the shared title helpers and selects seeds from one user's reading rows, folding
editions by database group key or by title and author, preferring the proper edition's title and
Audible ID. Work matching ignores leading English articles and trailing edition phrases. Two titles
whose brackets hold different volume, book or part numbers are different works, and that number is part
of the work key; a title without one still matches either. The shared types barrel has one fork export for the response contract.

The recommendation feed adds moods from saved feel profiles, including with feel ranking off.
Personal picks can include Next after, More like, Something lighter and Finish a series you started.
Today's pick holds one work per reader in the provider cache, refreshes its ownership and request state
at serve time, and shares the `discoverDay` helper (the server's local day, so it turns over near
local midnight) with exposure rotation. List signals and `GET /api/v1/recommendations/lists` share a stable
`key` for each category within a source, with counts that match Show all after dismissals and series
filtering, without scheduling a personal build. The series row offers only the next volume above
the highest finished volume, including fractional numbering. It drops dismissed works, rejects
an owned next candidate and refuses to jump over a missing whole volume. An abandoned or
two-star-or-lower edition at or above the highest finish stops continuation.
The row displaces a work elsewhere only when it serves that work.
Dark books stay out of Something lighter. Today's pick stays in its row on the server, so clients
that ignore `today` still show it; the web For you view leaves it out of its rows there.

The Highly recommended browse draft combines work mentions across the browse list window and the
award archive. A work needs at least three distinct sources. NPR, Goodreads Choice, the Guardian, Hardcover,
and each award ID count once, except that the eight Audie categories count once together. The draft ranks works by source count and then newest mention. Its
source labels show each award's strongest result and newest year for that result, and each list
source's newest year. The award index exposes its catalog books so works can qualify through awards
alone. A list with no usable year still counts as a source without contributing to recency. Browse
reads the saved lists and ranks this draft once for five minutes across readers
(`SHARED_ROWS_TTL_MS`); each reader's dismissals are applied on top. The award index holds no covers, so the cover, year,
description, series and ISBN an award year saved are read for the ranked works only and fill what a list left out. The
Audible ID is not filled, because saved opinions are keyed by it.

When the saved build contains a taste row, Browse sends the shared Highly recommended preview as
`everyone` on page one. The web client puts it first in the All group of Lists and awards. For you
interleaves the personal rows in build order with the existing list feed. A fallback build keeps
the shared row pinned on For you. Show all uses the same browse header route in either case.

Lists and awards shows catalog shortcuts and opens the existing collection picker from More.
Latest uses fixed portrait cover frames, a full-width lead and up to three columns based on available
width. Its opened list uses the API's best/rest split, the existing request and dismissal actions, and
the same saved-list state. Search results keep their browse controls under the existing query route.
`DiscoverView.spec.ts` compares the rendered toolbar selectors so failures show which controls are
missing from For you or unexpectedly present on Latest.

The Discover settings routes save hidden sources and awards, page size, and the selected library
per reader in the fork-owned `discover_browse_settings` table. The routes add no upstream hooks.

**One Discovery settings page.** The Library-group Discovery page and the fork Discovery page are now one page at
Settings > Fork settings > Discovery (`/settings/fork/discovery`, route `settings-fork-discovery`). It opens for
Manage metadata config or Manage app settings, shows each section only with the permission its own endpoints ask for,
and has one save bar that sends only the parts that changed; a part that fails keeps its edits while the others save.
In order, the page holds the enable switch; Your picks (the `discover-opinions` state and link to the AI page, then
Taste ranking with its matching-model line and in-place provider/model choice, or a typed model when the provider
lists none); Sources; Critic reviews; Reader reviews; Book lists from the web; Who does the AI work; and where
recommendations appear. The old `/settings/discovery` address redirects here, and upstream's Discovery rail entry is
hidden while its search keywords move to the fork entry. Because upstream's own Discovery settings page is not
reachable, a merge that changes it must carry those changes into `DiscoveryEngineSettings.vue` and its section
components. `composables/useDiscoveryEnginePage.ts` loads, saves and discards every section. Saving a new search
server address refreshes the critic sites and keeps their unsaved edits, and Discard keeps a load error and its Retry.

`GET /recommendations/browse` searches, sorts and pages the historical list headers and newest award years.
With `byYear=1`, which the web page sends, every stored year of every award with known books is a header too,
ended awards included, and the sources of one year come in turn, undated lists first. `sort` then only picks
newest or oldest year first. The stored years are cached with the shared rows and read again when an award gets a
newer year. `group` narrows the headers before paging, and `award` narrows `group=awards` further. Clients that
do not send `byYear` keep the older answer.
It has eight books per preview and keeps the rate strip, learning summary and pinned picks on page one.
The learning summary uses the same reader and content visibility checks as the legacy endpoint.
List headers on the browse page include every book on the list in Show all, unlike the legacy rows.
`GET /recommendations/browse/headers/:id` serves 50 books per page. Both routes annotate reader state and
attach saved opinion sentiment for returned books. The library picker scopes ownership to an
accessible library, falling back to all accessible libraries for a stale ID. A serialized fixture
guards the `GET /api/v1/recommendations` response and its existing list window.
Each header also says where its books come from, with no later fetch: personal rows carry `sources`
and a genre row its `lane`, and award headers carry `about`, the award's one-line summary. Clients
word the line under the title; list headers need no field, as their source and year say it.

The web browse API adapter and composable are fork-owned and add no upstream hooks. The composable
keeps page, sort, search and explicit library selections in the URL. It saves source, award, row-count
and library choices per reader and resets to page one after a save. Each settings save fetches
current settings before sending the update. Returning to the feed refreshes it. Search preserves
typed whitespace and sends a trimmed query after 300 ms. Leaving Browse clears pending search. The last successful page stays visible while the next request
runs or fails. A quiet refresh of the same page, sort, search, library and settings updates book
annotations in place and saves the fresh rows and rating queue for the next visit. Content-filter
changes and newly built personal picks are applied immediately. Failed quiet refreshes are silent.
A failed user change shows a toast when content is visible. The Retry panel appears on initial load
failure. A server-clamped page updates the URL without a second fetch. Card previews fit one line,
with up to eight covers and a link to the full list when books are omitted.

Discover uses the existing Audible throttled fetch helper for catalog lookups, with a serial request
queue and a 14-day cache scoped by Audible domain. A missing seed match and an empty suggestion list are
kept for one day. Seed match keys hash the folded title and first author, followed by the book's Audible
ID when it has one, so adding or correcting the ID asks again. The pipeline filters dramatized editions,
radio dramas and parts by title and subtitle, and moves series votes to book one. It looks up first
volumes in groups of four and checks failures in order before starting another group. A collection that
opens an unstarted series can be offered. The Because row uses the first ten suggestion positions,
requires five picks after filtering and excludes seeds rated 3. A qualifying finish from the past
30 days gets priority and supplies the title for "Because you finished".
Pick reasons and Because headings use the matched Audible title. The builder walks the ordered
candidates, giving every series or single book its first seed before any gets a second, and skipping
those already over the library series or author caps before matching, then
checking the matched Audible primary series as well. It stops at 60 match attempts or 30 accepted
seeds, capped at two per series and three per author. Displayed titles omit bracketed edition,
tie-in and narrator notes.
Audible keeps a stand-in for some books it does not sell, dated 2200 with no cover. A year more than ten
years ahead is read as unknown, and such a listing without a cover is never matched or shown: a series
whose first book is one uses another edition when a search finds it, and is left out otherwise. Years,
list details and picks saved before this rule are corrected when read (`pipeline/listed-year.ts`).
Seed search strips bracketed title parts, skips excluded editions and uses an exact title first, then
the most-rated proper match, with ties settled by provider order. Two seeds never use one Audible title.

Ranking v2 scores a pick from 0 to 100 as `(45 S + 20 G + 15 Q + 20 L) * exposure * author`. All weights are in
`discover.constants.ts`, and the formulas are pure code in `recommendations/pipeline/`.

| File                | Job                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `seed-weight.ts`    | What the reader thinks of a book (-1 to 1), one capped weight per series, and the recency that halves in a year down to a quarter. |
| `genre-lane.ts`     | LitRPG by words or shelves, then fiction and nonfiction by Audible categories and curated tags, and their fit (G).                 |
| `score.ts`          | Similar-title votes (S), settled Audible rating (Q), list mentions (L) and the total.                                              |
| `seed-selection.ts` | Folds editions into works and works into series units, and orders the liked and disliked seeds.                                    |

S takes the best vote per series voice. The five newest disliked units (rated 1 or 2, or given up) have their
similar titles looked up too and take half a vote off. They never add a pick. G reads the reader's finished
books from Audible by ID, 40 a call and at most the newest 1,000, cached for 30 days. A failure there logs as
`discover.reader_titles`. Lane fit uses a 120-day half-life. L counts each stored award or curated list
once. An author is marked down to 0.5 when the reader rated one of their books 1, or 0.7 when they
dismissed one. The dismissal changes the author penalty as soon as the next build uses it,
including during the Undo window. For you needs 35 points and S above 0 or L of at least 0.5. Genre lanes need 25 points
and omit picks already in For you. The nonfiction lane uses curated mentions, rating and recency
until the reader has finished five nonfiction works. Each pick stores up to three `signals`, strongest
first. Seed titles in reasons and headings follow the reader's library access and content filters.

Audible cache keys end in `DISCOVER_CACHE_VERSION`, Goodreads ones in `GOODREADS_CACHE_VERSION`. Raise the first
whenever `DiscoverTitle` gains a field, or saved answers are read without that field for up to 30 days. Category names
outside the two lists in `genre-lane.ts` count as "other", and the offline check prints any it meets.

Goodreads readers' similar books provide a second vote at 0.7 of Audible's weight. The best votes
per source and series voice combine with a 0.3 multiplier on the smaller vote. Goodreads book IDs
come from reading metadata. Discover resolves work IDs and caches similar lists for 30 days, including
a redirect to a book page as an empty result. A server build reads saved answers while a background
fill shares the Goodreads list budget and robots rules. Deferred: saved Goodreads votes also stop
when the daily Goodreads budget is spent. The preview can wait for a fill and save the
same answers for offline evaluation. Rankings match Goodreads-only titles on Audible only within
the provisional top 60, then apply the same filters and series rules. Section sources are computed
from the personal items actually returned or from the curated list or award. The Goodreads detail
signal names a seed only if the reader can still see it.

An Audible 429 stops the build. A 5xx, network error or timeout skips the affected seed or series, and a
second in a row stops the build. Other 4xx responses, malformed or missing lists, lists with no readable
entry and oversized bodies also skip the seed or series. A product asked for by ID that comes back with
only its ID is one Audible no longer sells. Failed lookups stay out of
the cache. If lookup failures skip more than half the attempted seeds, the build stops with a
source-wide failure and keeps the saved picks. A genuine match miss counts as an attempt and can
be cached. A build whose seeds brought no suggestion at all is marked `noAnswers`: saving it keeps
non-empty sections and their time while they are under 30 days old, except a page made by taste while the
switch is off (see "The Discovery switch"). Build logs report skipped seed and series counts without titles.

The builder reads books with a status or rating for the requested user, including books with
missing files, and reuses the shared database work key for linked editions. Known books are
excluded by work identity or Audible ID. An unnumbered title also counts as a started-series
companion when its title contains a known multiword series token as whole words and shares an author.
Seeds are ordered by weight and recency, so a recent unrated finish can go before an old five. The fork-owned `server/src/scripts/preview-discover.ts`
runs it with an in-memory cache and a read-only pool. A domain override allows previewing on a
database copy without provider settings. The command can also list user IDs and their reading
counts from the same catalog, status and rating tables. Pick output lists each voting voice and
its seeds' Audible and Goodreads suggestion positions.

`RecommendationsModule` boots fork-owned tables from idempotent SQL in `server/src/modules/recommendations/schema/`.

| Table                         | Contents                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `discover_provider_cache`     | JSON text keyed by lookup kind, domain and key. Reads enforce the 30, 14 and 1-day TTLs.                    |
| `discover_user_state`         | Sections, lane weights, recent learning, and generation, attempt, due and last-view timestamps per user.    |
| `discover_dismissals`         | Title, authors, optional series and creation time keyed by user and server-computed work key.               |
| `discover_awards`             | Newest result and refresh schedule per award, plus a light projection for catalog reads.                    |
| `discover_award_years`        | Earlier results keyed by award and year, with separate page facts, provider details and retry state.        |
| `discover_lists`              | List facts, provider details, dates, refresh claims and failure history.                                    |
| `discover_list_budget`        | Per-source request history and pause state, shared across processes and retained across restarts.           |
| `discover_exposures`          | Daily impressions, resting windows and permanent rating skips keyed by reader and work.                     |
| `discover_likes`              | Title, authors, optional series and Audible ID keyed by user and work key, newest first ("More like this"). |
| `discover_browse_settings`    | Per-reader source, award, library and page settings.                                                        |
| `discover_saved_books`        | Per-reader saved work snapshots and upstream hashes.                                                        |
| `discover_saved_lists`        | Per-reader saved list snapshots keyed by card ID.                                                           |
| `discover_latest_seen`        | First-seen dates for lists and entries.                                                                     |
| `discover_latest_state`       | Ranked cards and ranking fingerprints per reader.                                                           |
| `discover_latest_opens`       | List opens per reader.                                                                                      |
| `discover_reddit_reads`       | Paid Reddit reads reserved per UTC month.                                                                   |
| `discover_tier_import`        | Tier dataset import metadata.                                                                               |
| `discover_tier_series`        | Series named by the tier-list CSV.                                                                          |
| `discover_tier_ratings`       | Anonymous letter ratings by list and series.                                                                |
| `discover_tastes`             | Each reader's tastes.                                                                                       |
| `discover_my_review_settings` | Whether a reader's notes are used.                                                                          |
| `discover_my_reviews`         | What was read from each note.                                                                               |

The user foreign keys cascade on deletion. Bootstrap fills the light projection from both legacy
newest-result formats and makes those awards due, so an upgraded server starts fetching earlier
years at once. It also indexes, on the upstream `book_metadata` and `authors` tables, the normalized
Audible ID, ISBN-13 and author-name expressions the ownership query compares. Those three indexes sit
in one `DO` block that raises a warning instead of failing startup. The API uses the current signed-in
user on all routes.

| Route                                                | Behavior                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /api/v1/recommendations`                        | Records the view and returns visible picks, recent learning and the rating strip. |
| `GET /api/v1/recommendations/awards`                 | Lists awards and their saved years, with counts for the reader.                   |
| `GET /api/v1/recommendations/awards/:awardId/years`  | Returns years at or below optional `from`, up to `limit` (1 to 8, default 4).     |
| `GET /api/v1/recommendations/library-awards`         | Returns the award mentions of each library book the reader can see, by book ID.   |
| `POST /api/v1/recommendations/dismissals`            | Stores title, authors and an optional series name and returns the work key.       |
| `DELETE /api/v1/recommendations/dismissals/:workKey` | Undoes that user's dismissal and returns 204, including on repeat.                |
| `POST /api/v1/recommendations/likes`                 | Stores a liked work (as a dismissal is posted) and returns the work key.          |
| `DELETE /api/v1/recommendations/likes/:workKey`      | Undoes that user's like and returns 204, including on repeat.                     |
| `POST /api/v1/recommendations/rate-skips`            | Takes a book ID, skips the work for this reader and returns 204.                  |

The GET reads the current Audible switch. While off it returns `source_off` and preserves the
last saved build. An enabled first view records the view before making it due. A missing or
over-30-day-old build returns `building` and becomes due, unless a claim or the wait after a failure
still holds the row (up to 125 minutes after the last attempt). Re-enabling a stored `source_off`
makes it due and serves fresh saved sections if present. `generatedAt` reports the last good
build, or null. A completed build without seeds returns `needs_seeds`. The GET hides all dismissed
picks immediately. A supplied series name also hides works by the same author in that series.
Every dismissal hides its work key, and an author-less one also the key made from its saved title, so dismissals from
before a key change still hold. A series is also matched with the phone app's looser author and series tokens
(`pipeline/dismissed-work.ts`), so the server leaves out whatever the app would. `/browse` reads an unknown `group` or
`award` as not given. `restricted` is true for an account with content filters. For you needs
four picks after filters, Because needs five, genre needs six, and curated lists need four.
A dismissed work stops supplying reading seeds, anchors and Because rows at once. It stays known
and counts as a dislike in the taste pool. The build excludes ordinary candidates after the 24-hour
Undo window, so recent dismissals can stay in the saved build for immediate restoration. Undo
makes the next build due now. Liking clears the dismissal and dismissing clears the like. A like,
unlike or dismissal brings the next build due within two minutes, including during an active claim.
A matching library work takes precedence over a like as taste evidence. Eligible likes can still
seed lookups ahead of library seeds. Items carry `liked` when the reader liked them.

Exposure never hides a book and is never read as a dislike: only "Not interested" removes one. A work
counts as shown, once per day (the server's local day), while it sits in the first four spots of a served personal row. When
a page is served, the first four spots are re-chosen from the row's first eight saved items by saved
strength times a rotation factor: 0.35 for a book shown in the top spots today, recovering over 2 to 6
days, sooner for stronger matches. A book pushed out of the top spots moves to just after them and stays
in its row. List, award and Highly recommended rows do not rotate, and builds no longer read exposure. Recent requests are matched against works served by Discover because existing book
requests carry no Discover source field. Up to five eligible requests contribute a 0.5 seed for 90
days. The response names up to five visible recent learning events.

The rating strip reads up to three visible, unrated works finished in the past 60 days, newest first.
Editions collapse into one work. `POST /api/v1/recommendations/rate-skips` skips that work for the reader.
The existing `PATCH /api/v1/books/:id/personal-rating` updates the strip and schedules the rebuild
through the rating event.

Status and rating events use the achievement event emitter and mark an existing row due within
two minutes. A due mark only moves the timestamp earlier. The minute job claims at most five
users atomically with a one-hour lease and builds serially. Success schedules the next run in
seven days (rating, finishing, liking or dismissing a book asks for one sooner) and preserves an earlier due time set during the build. A failed attempt keeps the
saved build. An unexpected error retries the affected user in one hour and lets the batch continue.
A source-wide failure stops the batch and defers the remaining claimed users for one hour. The
failed user retries five minutes after them. The scheduler removes users who have neither viewed
Discover nor had a session in 30 days until their next view. It uses `reading_sessions.started_at`
for session activity.
The daily 03:00 job purges provider cache entries older than 30 days, except the opinion and NPR kinds
kept until they are replaced. Failures log as `discover.refresh`, `discover.schedule` (marking a user
due after an event) and `discover.cache_purge`, with the error's own message.

Ownership checks use a single page query over present books with eligible content files. The query
uses the existing library scope and content filter clauses, and finds candidates by normalized Audible
ID, ISBN-13 or author. PostgreSQL folds both the stored and the wanted author names. An ID is a direct
match; an author match also needs the same work, and skips a dramatization, part, collection, companion
or graphic novel unless the pick is one. Users with tag or genre filters see only picks they own
in at least one format. Their checked works are kept in memory for five minutes, for up to 200
readers, so paging and searching check only books not seen yet. The reader's own book behind each pick is saved as `seed` for access checks.
If that book is hidden, its Because row is omitted and other items lose the seed reason and signal.
Request annotation uses the request search permission and the existing
availability service in batches of up to 50 format queries, independently of library ownership. Both
formats send the Audible ID. Only a request the reader made or joined is reported.
If request availability fails, the response keeps picks and ownership with empty request fields.

The page puts For you first, then the best-fitting fiction lane, the Because row, nonfiction, the
remaining fiction lanes, curated lists and awards. Curated rows use the newest year per list,
preserve source order and include only books the reader can act on. Restricted readers see
only works available to them through the library. The two Goodreads shelves contribute to LitRPG
classification and ranking for both library and catalog titles. They have no rows of their own.
A curated candidate without an Audible match is looked up only within the provisional top 60.
Print-only books can still qualify for the nonfiction lane.

List refresh claims run in the background, one job a minute. NPR keeps one file per year back to 2013,
with at least two seconds between requests. Goodreads Choice keeps four categories per year back to
2011, the first year Goodreads still serves; its pages are `best-<category>-<year>` until 2023 and
`readers-favorite-<category>-<year>` from 2024. The current year refreshes weekly from November
through January and monthly otherwise, and past years quarterly; ranking reads only the last five NPR
and three Choice years. Goodreads shelves refresh weekly. While Goodreads is paused or its budget is
spent, its jobs are not scheduled, so they stay due rather than fail. List matching saves reusable
provider details through the award title matcher, up to 20 lookups and 30 cover checks in 45 seconds
each minute, and pauses for an hour when three or more lookups in a tick fail with none found. A list
whose refresh fails keeps the last good copy, shown for up to 30 days of failures. The Guardian
contributes the newest qualifying recent science fiction and fantasy roundup. It checks at most daily
with `GUARDIAN_API_KEY` in the request header, one request a second shared with book reviews, and
keeps title, author and publication data from the article. Its row is absent without the key.

Hardcover's trending list comes through the metadata provider's `HardcoverClient`, with its key, rate
limiter and host, and only while that provider is on with a key. Every three days one request reads the
ids of the 40 books Hardcover readers finished most this month and a second reads those books.
Hardcover's own cover is the book's `coverUrl`. Trending gets a home row and a browse header and counts
as a list mention with weight 0.5, like a Goodreads shelf. Its books join the shared lookup queue and
its per-tick budget. The trending list is hidden after 30 days without a refresh. Hardcover's most liked
lists are not read: checked on 17 December 2026, its API shows a key only its owner's own lists.

Discover honors the admin Goodreads switch. Its shared budget allows 150 requests per 24 hours,
with at least a minute between them. A refusal pauses requests for 24 hours. Two refusals in
seven days disable Goodreads in Discover for 30 days. The page client checks requested paths
against cached robots rules. Choice and shelf refresh read response status from the existing provider
call record. Similar-book requests use the same headers and timeout, read a bounded response body
and check redirects before making another budgeted request.

Award rows follow curated lists in every `personal` state, one per award, newest first by year,
then by the month the award is given. They hold the latest result with a winner and at least three
books, winner first. A dismissed work leaves the award rows. Other books the reader owns or has
finished stay, with ownership or read state marked. A row expires after 30 days without a refresh.
A failure reading awards leaves the personal rows.

| File in `recommendations/awards/` | Job                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `award.config.ts`                 | The twenty-two awards, with the header names, winner column and minimum size a page needs. |
| `award-about.ts`                  | Supplies the summary and background for each catalog entry.                                |
| `wikipedia.client.ts`             | Fetches one page's wikitext.                                                               |
| `wikitext-table.ts`               | Reads wikitext tables into plain cells.                                                    |
| `award-parser.ts`                 | Finds the complete results, newest first.                                                  |
| `award-matcher.service.ts`        | Adds a cover, IDs and description from the metadata providers.                             |
| `award-store.repository.ts`       | Claims and saves newest results and historical years.                                      |
| `award-refresh.service.ts`        | Runs the schedule.                                                                         |
| `award-year.ts`                   | Keeps page facts and provider details separate when years change.                          |
| `award-detail-reuse.ts`           | Finds existing details for the same work in other awards.                                  |
| `award-catalog.service.ts`        | Counts and pages the years each reader can see.                                            |
| `award-mentions.service.ts`       | Indexes the light catalog for work matching on response items.                             |
| `library-awards.service.ts`       | Answers `library-awards` for a reader's own books, for Lectern's book page.                |

Award results come from `en.wikipedia.org`. It gets page names and a generic
client name. Enabled metadata providers other than Goodreads get titles and authors. A candidate in another language
is skipped, and only ISBNs starting 978-0, 978-1 or 979-8 are taken, since these awards are for books
published in English.

Each minute a job claims at most one due award with a 15-minute lease and `for update skip locked`,
so several server instances never refresh the same one. It claims nothing unless someone opened
Discover in the last 30 days. An award is due again in a week, in a day while a book is unmatched or
a provider failed during its search, and in six hours after a failure. A failed fetch, an incomplete
page and a year after the current one leave the saved row alone. So does a page whose newest result,
or a later year, has an author inside a template the reader does not know. A newer year is taken
when the saved winner is still listed under its own year, which also covers an award skipped for a
year. If the saved winner is not listed at all, only the next year is taken. If it is listed only
under another year, the page was relabelled and is refused; check `yearOffset`. An older year is
taken once the page has given it for seven days. Until then it is noted as `older` beside the books
in the `items` JSON, and any other answer from the page starts the wait again. Matched books keep
their match and take their title, authors and result from the page; only new books and those without
a match, without a cover or with a failed search are searched, and details already found are kept.
An accepted page also saves its complete earlier years in the same transaction. Earlier years
absent from the page remain, and a replaced newest result moves to history with its details. An
accepted rollback removes historical rows at or above the accepted year. Each accepted correction
keeps the details and retry state for unchanged works.

Historical lookups run only after the newest-result claim finds no due work. A transaction advisory
lock coordinates both claim paths. The active newest claims and the historical 15-minute lease prevent
overlap across instances. Each saved book renews the historical lease, and shutdown gives back the work in hand, since a
lease left behind stops every award lookup. Historical claims run one year at a time, years with a book never looked up
first (newest year first), then the year due longest, and use the same recent-view rule as newest refreshes.
A released year waits at least ten minutes before its next claim, whatever state it was left in, and a
year that caused a pause waits a further day after it, so no year can hold up the others.
A claim also sets the next attempt past its lease, in case the process dies. Within a year,
books never looked up go before those that failed. Each book updates its details and
next attempt under the held lease. Complete matches are done, provider failures retry after a day
and genuine misses after 30 days. A match from another award is reused. A cover
judged a placeholder is remembered as `rejectedCovers` in the book's details, so it comes back neither
from another award nor from a new lookup. A partial match carries its details into the next retry.
Up to four books are looked up at once, starting at least 1.5 seconds
apart, since Hardcover allows 60 searches a minute; their saves go one at a time, because each renews the lease. A run
takes years for five minutes. Apple (about 20 searches a minute), Amazon and Kobo (about ten seconds a book) are asked,
one book at a time, only when the other providers leave a book without a match, a cover other than Google's, a
description or an ID. List books do the same. So a user who ranks Amazon or Kobo first gets another provider's cover when those
others are complete.
Historical lookups pause for a day only when three or more lookups in one run fail with none found, or ten fail in a row;
a single failed book waits for its own retry. A claimed year with nothing due yet (a cover waiting out
its retry time) has its next attempt moved forward, so it is not claimed again at once. The startup
pass that makes years with unchecked covers due skips covers still inside their retry time.

The catalog routes record views and use the same ownership and content filters as the Discover
page. A restricted reader's empty years are omitted from both responses. Only the returned page
gets ownership and request annotations. Historical books can be shown while provider details are
pending. All returned items have award mentions, winners first and then newest first, including
personal picks. A one-minute cache of page titles, authors and results keeps the lookup off the
full provider payload and sees saves made by other instances after expiry.

Award items always carry `language: "en"`. Match failures log as `discover.award_match`, newest
refreshes as `discover.award_refresh` and historical lookups as `discover.award_history`.
`app-info` advertises `discover` in `features`, and clients skip unknown section kinds and award IDs.

From `server/`, list readers with `npx tsx --env-file-if-exists=.env src/scripts/preview-discover.ts`
or append a user ID to preview picks. Append `--audible-domain=com` to supply a catalog domain
when previewing a copy without provider settings. The preview uses Audible for catalog lookups.
It also lists open books with no reading session for 60 days, which have no effect on the picks.
`--as-of=2026-06-30` builds from the reading as it stood at the end of that day, and `--cache-dir=<dir>` keeps Audible's
answers as files with no expiry.

Check a ranking change against real reading with `<userId> --eval`. It cuts the history 270 and 180 days ago, builds
from what was known then, and looks for the new starts of the next 90 days in the top 60. Stored curated
lists qualify only when their publication date or year precedes the cut. Undated shelves are excluded.
It compares with the ranking of 13 December 2026 and with rating count alone, then prints the
design's pass or fail marks. Tune only on those two folds. `--folds=all` adds the newest fold for a
single run at the end. Answers are kept in `--cache-dir`, or in `bookorbit-discover-eval` in the system's
temporary directory. A run that reports failed lookups is incomplete.

| File in `server/src/scripts/` | Job                                                    |
| ----------------------------- | ------------------------------------------------------ |
| `discover-eval.ts`            | Pure: history at a date, new starts, places and marks. |
| `discover-eval-run.ts`        | Runs the folds and prints them.                        |
| `discover-eval-baseline.ts`   | The old ranking, frozen for comparison.                |
| `discover-file-cache.ts`      | The file cache for repeated runs.                      |

Use `--awards` alone to print the latest book award results read from Wikipedia and their metadata
matches. It reads provider settings from the database, bypasses the metadata cache and writes nothing.

From the repository root, run `pnpm run e2e:run -- discover` against the dedicated PostgreSQL test
database. The suite in `server/test/recommendations.e2e-spec.ts` uses `server/test/e2e/app-harness.ts`, stubs
the Discover Audible client, seeds award and curated rows, and calls `DiscoverRefreshService.refreshDue()`
directly. It covers row order, access, dismissal and undo, exposure, the rating strip, the award archive,
legacy bootstrap and competing claims with PostgreSQL. The intervals and purge job are disabled in test mode.

The Locus rows use June and the ceremony year printed in the tables, so their offset is zero.
The two parser fixtures reconstruct the table structure offline.

The National Book Award (Fiction), Pulitzer Prize (Fiction), Edgar (Best Novel), Bram Stoker (Novel),
BSFA (Best Novel) and RITA pages use the same reader. The Stoker and BSFA tables print the year of
publication, so their offset is one. The Pulitzer table marks winners by row colour alone, so a filled
genre cell marks the winner, and its early years count with a winner alone. Stoker names its author
column "Recipient", and the BSFA and Pulitzer tables name the title column "Work". A row whose one cell
spans the author and title is a note and is skipped. The RITA Award ended in 2019; it stays in the award
archive but gets no Discover shelf. Its successor, the Vivian, has no table on Wikipedia and is not read.

The Audie Awards come from eight category pages: Audiobook of the Year, Fiction, Fantasy, Science
Fiction, Mystery, Thriller or Suspense, Romance, and History or Biography. Each is its own award with a
shelf, given in March, with the ceremony year printed, so the offset is zero. Their tables name the title
column "Audiobook" on most pages and the year column "Year of Release" (Fantasy) or "Award Year"
(Fiction). On these pages only (`audiobookNotes`), the reader drops a release year in brackets after a
title, and a translator, adapter, illustrator, editor, preface, foreword or co-writer credited after the
author. Each category's shelf is named with its category. A year that marks no winner is skipped, as Audiobook of
the Year 2025 is. One Mystery table labels its author column "Narrator", so those years are not read.

### Book opinions

`GET /api/v1/recommendations/opinions?title=&author=&audibleId=` uses the existing signed-in guards.
The fork-owned opinions overlay uses Discover's Audible catalog client and matching search. It asks
the configured store for helpful and critical reviews and checks the US store once when fewer than
five distinct reviews are available. The rating links to the store that supplied it. It shows up to
35 helpful and 15 critical reviews (one to three stars), from pages of 50 and 30.
The Guardian client uses `GUARDIAN_API_KEY` to look up book reviews. It requires the author's surname
for short or common titles and excerpts the relevant text of a roundup before sending it to the model.
The Guardian refuses (HTTP 400) a quoted phrase holding a colon, bracket, slash or similar mark, so
`opinions/guardian-query.ts` turns those into spaces. Critics leave long subtitles out, so a title with
one is searched by the part before the colon, or the subtitle when that could be a title itself, together
with the author's surname as written: the search tells "Márquez" from "Marquez". A wrong review is worse
than none, so `guardian-opinions.ts` takes the short name alone only when the subtitle merely describes the
book ("A Novel"); otherwise the headline or standfirst must also have the other part's words, since the
part before a colon may be the first book of a series. A later volume or set told only by its number or a
word such as "Trilogy" goes by its full title, and a headline or entry that credits another author never matches a short name.

Discover's shared provider cache keeps source answers by normalized book and optional ASIN, and
summaries by the review IDs and article URLs for that book, until they are replaced. Sources are
fetched again in the background after 30 days, and a failed fetch keeps the saved copy. This distinction
lets two books mentioned in the same roundup have their own summary. Overlapping lookups share a
request in each server process. The `discover-opinions` feature uses the fast slot. Existing AI
settings and ledger enforce per-reader caps and account for the generating reader. Cached summaries
incur no AI usage. The details sheet shows ratings and critic links alongside any available summary.
A summary has up to eight points of at most 50 words, each led by its topic ("Narration: "). The saved
shape and the way summaries are asked for are versioned (`SOURCES_VERSION`, `SUMMARY_VERSION`, the latter
part of the summary key): a version bump fetches saved sources again in the background, and once they are
replaced the book's earlier summary, still on show until then, is rewritten once like any summary of
earlier reviews. The warm-up's hourly plan reads saved sources with their review lists emptied in the
database (`getManyEmptied`), since whether a book is due needs only its version and age.

`library-awards` gives the awards of the reader's own books, which Discover items alone never carry. It
starts from the award side: the catalog's authors go through the Discover ownership query 500 at a time,
with the reader's libraries and content filters, and each book found is matched with the same work rules
and order as `DiscoverItem.awards`, for every award whatever the reader's Discover settings. A dramatization,
part, boxed set or companion is left out. Answers are kept in memory for five minutes per reader, libraries
and filters, for at most 200 such keys, and a failed lookup answers 503 and is not kept.

The book panel is one page (`DiscoverBookDetails.vue`): why this pick, awards and About, then the reviews; the actions stay in
the footer. Opening it loads the saved sources, and asks for the AI summary only when they answer `deferred`, so a book's first
opening can use one AI call. The reviews have three sections, in Lectern's order:
AI summary (`DiscoverOpinionsSummary.vue`, whose bar is `lib/discover-opinions-header.ts`), Critics
(`DiscoverOpinionsCritic.vue`) and Reviews (`DiscoverOpinionsReviews.vue`: sort, source filter, the Reddit card and one card per
review; order and topics in `lib/discover-reviews.ts`). `composables/useExpandable.ts` opens a card in place and shows More only
when a text is really cut. While a summary is written its space is held, so nothing below moves. A book opened from "Its
readers also liked" lies over the first one in `DiscoverPanel.vue`, with Back to the same place; with no Reddit comment on the
book itself those stand alone under the reviews. Links must be on the four
critics' sites or `https://www.reddit.com`. Listeners count by stars (4-5 positive, 3 mixed, 1-2 negative) from
`readers.counts`, which the server adds to the response; spreads saved before it get counts worked
out from their whole percents. Critics count by their AI tone. The summary prompt names only the
sources it sends ("No critic reviews are included"), so a summary without critic reviews never
reports what critics think.

The answer also carries what other jobs saved from Hardcover, Goodreads and Reddit
(`reviews/saved-reviews.service.ts`, database reads only). `reddit` is sent for saved comments or
also-liked books; the latter are no text for the summary. `reviews` stays Audible only, because
installed Lectern versions label everything in it as Audible. Goodreads reviews use a copy the reader can open
or a public Goodreads list match. Site ratings still use the reader's copies. A summary that read Goodreads
text has its own key and is served only when the reader can see a saved Goodreads page.

A reader's open also asks Hardcover for its reader reviews itself (`reviews/hardcover-open.service.ts`), so
the first open shows them without waiting for the background record job. One lookup per work is shared and
waits at most three seconds before the answer says `hardcover: "queued"`; it keeps going and saves the result
for the next open. Lookups run one at a time. A book with nothing saved stays in a list in memory (up to 5,000) and its opens say
`queued` until Hardcover has answered for it, also while Hardcover rests; a timer resumes the list when the rest
ends. Each such book is saved as waiting too (below), so after a restart the fill brings its reviews. Books with nothing saved go before refreshes of saved reviews, of which at most 20
wait. A row saved with the current `SAVED_REVIEWS_VERSION` is fresh for 7 days, the metadata cache's default, with
reviews or without; a row saved before short reviews were kept is asked for once more. A row with reviews is shown
while it is replaced. Reviews that could not be read are never saved as none and never replace a saved row; a book
Hardcover does not have keeps the saved reviews, written again with a new time, and one it has without reviews
replaces the row with none. A book whose own lookup or save failed is tried again after 10 minutes,
then every hour. Each lookup logs its start, end and failures as
`discover.hardcover_open`; a lookup put off by a rest logs nothing. While the answer says `queued` and no Hardcover review is shown,
`composables/useDiscoverOpinions.ts` asks again after 5 and 15 seconds while the book stays open, at most
twice per open even when a summary ask falls between or the first re-ask fails; it never replaces a newer answer, a summary just
written, or a `limit`, `failed` or `ai_off` summary with a `deferred` re-ask, nor anything with an older
server's null answer. If a summary request fails, an answer that still says `queued` resumes re-asking within
the same attempt limit. Hardcover reviews shorter than 80 characters are shown but left out of every AI input
and count, as they are for the book record.

The feel fill and the opens share one rest, held by `feel/hardcover-feel.client.ts` and saved in the provider cache
(`feel/hardcover-rest/current`) with a short hash of the API key: another key is asked at once. `feel/hardcover-rest.ts` reads the failure: a 429 rests for its Retry-After (a day
at most), else 2, 5, 10, 30 and 60 minutes, the metadata fetch's own steps, as does a 503; a 401 or 403 rests an
hour; a timeout or another 5xx five minutes. A refusal, timeout or 5xx of the review query alone rests only review
queries, so moods, ratings and tags go on. A 200 with GraphQL errors rests only for a permission or rate-limit
error. Each rest logs as `discover.hardcover_rest`. In the fill, a book that met a rest goes behind the others in the
queue and keeps its retry, also when only its review query was throttled; one that failed by itself is asked about
once more, then set aside for a day.

A book whose reviews could not be read is saved without them and waits in a row of its own
(`feel/hardcover-reviews-due/<work key>`, its `fetched_at` the time it is due), written before its profile. An opened
book with nothing saved gets the same row, due 10 minutes later. Only an answer deletes the row: saved reviews, none,
or no such book. `FeelService.fillNextReviews` takes the row due longest, by Hardcover ID with one request, in every
fifth turn of the fill and whenever no book is due for more. A refusal, throttle or outage puts the book behind the
others; a failure of its own puts it off 1, 4, 16 and 64 hours, then a week each time, as does a fifth timeout or 5xx over the same
book when other books were answered in between. The row's own key ends it, also after the title rules change. Each
failure logs as `discover.reviews_fill`. A key that may never read reviews costs about one request an hour, not one a book.

One AI call summarizes every source (`opinions/summary-sample.ts` shares the 24,000 characters; each
text gets at least 500 or is left out, so `summary.sources` counts what was sent). Narration comes from
Audible text only. Each saved summary lists the kinds of source read so far (`read`). A summary without
it (saved before every source was read), or without a kind that has text now, is rewritten once:
`summary=skip` answers `deferred` with its text, and the next request writes the new one and records
every kind it was given. For an hour after a failure, or at a limit, the answer is `ready` with the
saved text. One more review or comment makes nothing due, and the warm-up ignores both rules.

A summary point, or the Reddit text, that holds a link is dropped.

A possessive mention ("Author's Title") counts as a Guardian review only when it opens the text.
`withoutPassingMentions` drops entries saved under the older rule when they are read.

`OpinionWarmService` fetches opinions ahead of readers, one book a minute. Each hour it plans from the
saved pages of up to 500 readers active in 30 days (personal rows first, then list and award rows)
and from Highly recommended, which also gets AI summaries. The saved-page query returns only
section kind, title, authors and Audible ID. The plan deduplicates books before applying its cap. It makes at most 150 Guardian searches and 100
server-charged summaries a day, and tries a book again after a day. A lease row in the provider cache
lets one server process warm per minute. `NprWriteupsService` keeps NPR's staff write-ups, reading one
year's file a minute: the current year weekly and past years every 14 days, retrying a failure the next
day and keeping the saved copy.

### Feel ranking

Design: `docs/superpowers/specs/2026-12-18-discover-feel-ranking-design.md` (its "As built" section lists
where the build differs). Everything lives in fork-owned Discover files: `pipeline/feel.ts`,
`pipeline/anchors.ts`, `pipeline/taste-pool.ts`, `pipeline/taste-rating.ts`, `pipeline/related-votes.ts`, `pipeline/shared-lists.ts`, `feel/`, `threads/` and
`providers/goodreads-reader-lists.service.ts`. Its upstream hooks are the `recommendations.feel.*` and
`recommendations.picks.score.*` keys in `client/src/locales/en.json` and the two routes in
`uncovered-routes.fork.json` (both rows above); it also reuses the upstream `HardcoverClient.post` with
`surfaceFailures`, unedited.

A feel profile is 11 axes (tone, humour, stakes, pace, density, emotion, wonder, romance, progression,
drive, violence), each a value and a confidence, plus up to four themes and the books its text compares it
to. Hardcover's `cached_tags` moods give the axes readers agree on; the `discover-opinions` AI feature fills
the rest from saved review text only. Profiles are saved per work in the provider cache (kind `feel`,
domain `v1`), kept until replaced, and an empty one is retried after 30 days. The same Hardcover search
saves the book's reader rating and count with the profile; a profile saved before that gets one search for
its rating, with no moods or AI, unless its record is due as well.
`FeelWarmService` fills books from a queue the builder writes (anchors, the taste pool, seeds and the top
300 picks), one after another for 45 seconds of each minute while the Discovery switch is on (see "Picking by
taste"), one book a minute while it is off, never two at once. A turn ends early when
nothing is due, a fill fails, a build holds the queue, or the AI rests after an outage, which leaves the queue
as it is for that hour. It holds a lease so one process warms at a time; a
second lease (`feel/lease/queue`) keeps a build's queue write and the warm-up's take from overwriting each
other. The warmer probes saved profiles 32 at a time, stops at the first due book and passes its
saved profile to the fill. `FeelAiService` serializes charges within the process and charges each
AI call before it starts, against one server-wide count a day (`feel/daily/<UTC day>`) that the Reddit
reads and web lists share. The admin sets the limit as "Background AI calls a day" on the AI page:
`serverCallsPerDay` on `discover-opinions`, default 2,000, from 50 to 20,000. While the Discovery switch is off
the day stops at the smaller of 300 and that number, and nothing is kept back for reviews. The service reads
both for every charge, and AI settings that cannot be read allow no calls. The field is the fork-owned
`client/src/features/recommendations/components/DiscoverAiCallsField.vue`. Its upstream hooks are
`packages/types/src/ai.ts`, `server/src/modules/ai/dto/ai-admin.dto.ts`,
`client/src/features/ai/components/AiFeatureRow.vue` and the `discoverAi.serverCalls` keys in
`client/src/locales/en.json`. A Hardcover failure throws and saves nothing. A
profile filled without the AI (cap spent, AI off, or no saved text) is marked `aiPending` and read again
once the AI is free (no text: after 7 days); one the AI read while Hardcover was off gets Hardcover's
moods once it is on. The outside calls log `[end]` and `[fail]` lines with the work key.

`GET`/`PUT /api/v1/recommendations/feel-ranking` (`ManageAppSettings`) turns ranking on; it is off by default and
saved in the cache (`feel/settings/ranking`). While on, a build:

- builds the reader's taste pool (`selectPool`): every book with an opinion, verdict -1 to 1 from the
  rating, CAWPILE Enjoyment or status, at most 200. One member represents each series, named for
  its newest book whose verdict agrees with the series verdict. Rated books decide that verdict
  when present. Reading three deep can give an unrated series a strong like. A rating fades from the day it was
  given (three year half-life, never below 0.6); unrated finishes count at most 0.4 and fade in 120 days;
  open books with low stars or low Enjoyment supply no positive evidence. Other open books can
  count at a verdict of 0.3 and weight up to 0.2 through 30 idle days. Books marked
  abandoned and "Not interested" picks (`discover_dismissals`, every one, including those under a day old)
  join as dislikes at -0.8 (a turned-down volume never outweighs the reader's own finishes or ratings of its series), faded from the day they were made like a rating, at most 50 dislikes in the
  pool so they cannot crowd out likes; a long pause never does.
  "Not interested" is offered on every book, is per reader, and removes the book from every row, award
  rows included. The archive still shows the award results subject to content filters. Design:
  `2026-12-19-discover-taste-pool-design.md`;
- scores with `FEEL_SCORE_WEIGHTS`, whose feel part is the weighted mean, over a pick's 20 nearest pool
  books, of how much more alike than the build's typical pair it is, signed by the reader's verdict;
- once 15 pool books have a Hardcover rating, replaces the Audible star part with the pick's Hardcover
  rating on the reader's own scale: a rising curve fitted from pool ratings to verdicts, drawn toward the
  build's median for picks with few ratings. The rating is first read within its lane: moved by how far the
  reader's 20 liked books nearest it by feel sit from the median rating of the reader's liked books. A pick
  with no Hardcover rating keeps its Audible star part;
- checks every vote by feel, so a similar-books vote from a book that feels nothing alike counts for less;
- adds comparison votes from reviews and publisher copy. A reversed publisher comparison scores
  without a publisher reason line. An authorless comparison needs two significant title words.
  Goodreads reader lists and stored lists vote too. One author index and one scan per list match
  the reader's works and filter owned books. Smaller lists and more liked works strengthen the
  affinity, and books on most lists count less. Negative affinity lowers existing picks. Stored lists
  (web lists and book clubs included, Hardcover's trending list left out) vote with Goodreads off and save
  signed affinity by list ID. An award year does not vote as a stored list. A stored vote only moves the score of a
  book something else suggested: it adds no new book, names no seed and makes no "More like" row. Every like
  counts in the taste pool, and the ten newest also seed. Reddit threads also
  vote, with up to 50 new books looked up on Audible per build;
- is due again two minutes after the reader rates a book, a reading attempt starts, ends or is edited, the
  reader sets a status by hand (checked when the page is read,
  `DiscoverLearningRepository.opinionsChangedSince` checks ratings, attempts and manual statuses in
  one query, scoped to the reader and strictly after the cutoff. Automatic progress updates do not
  count), or turns a pick down, as after a like. Turning the switch
  on or off brings every waiting reader's build forward, keeping a failure hold and leaving readers who
  stopped visiting idle;
- varies For you and lane rows (maximal marginal relevance, lambda 0.85; lane rows by their lane score)
  and leads the because line with the relation: `feel`, `comparison` or `shared_lists` signals, which
  name a book only when the reader may see it;
- scores six parts (readers 30, taste 20, reception 18, critics 10, awards and lists 12, lane 10; design
  `2026-12-19-discover-scoring-design.md`) and sends each personal pick's `score`
  (`DiscoverScoreBreakdown` in `packages/types`), which the web sheet shows as "How it scored"
  (`DiscoverScoreBreakdown.vue`). Builds with the switch off send no `score`.

Goodreads reader lists read `/list/book/<id>` and up to 8 list pages per seed through the shared Goodreads
budget and robots check. Populated answers use the 30-day reader-title TTL. Empty
`goodreads-lists` and `goodreads-list` answers expire after one day.
Reddit recommendations use SearXNG previews from the web-lists search URL first. The optional paid
`redditapis.com` transport, enabled by `REDDITAPIS_KEY`, reads comments on relevant threads and searches
only when SearXNG yields no threads or is unconfigured. Both searches use the title and first author
when available. Candidate threads must mention the title or series, and a miss uses no title-only retry.
Consensus coalesces compatible title and author spellings by distinct thread support. An authorless
mention contributes only when the title identifies one group. Preview evidence counts half as much as a
full thread. The AI must cite evidence for each book. The weekly club job gets the club lane first. Recent and favourite anchors
get paid reads in that order. A run gets 40 reads including retries, with at most 20 anchors
processed per day. Fully read results are saved for 30 days (`feel/threads`) with the threads they came
from. A degraded result keeps a better earlier answer and is retried after 1, 3, 7, then 30 days. A deleted or
removed thread is skipped and is no failure. When every thread is gone, a saved answer is kept. An AI outage ends the whole run, and the next
run waits an hour. A lookup stopped by the monthly cap, a rate
limit or the run's allowance saves nothing and ends the run. Comment and thread ids allow up to 16
base-36 characters (new comment ids are 13).

Reddit rows in `recommendations/threads/reddit-rows.service.ts` are saved as `web` lists with
IDs `reddit:like:<workKey>` and `reddit:sub:<name>`. Each build records up to 20 positive anchors
and two subreddits chosen by lane weight. "More like" rows reuse saved threads without spending
Reddit reads. Subreddit rows refresh weekly, reading the month's top posts and topping up from
newer posts. They read up to twelve request threads that are at least a day old and stop at 40
agreed books. A subreddit collection starts no Reddit reads when the daily AI cap is spent.
A try that spends reads and saves nothing, or that fails to look its books up, keeps the prior row and waits six hours. Feed views
wait ten minutes after a fill before starting another. A new build can start a fill sooner, and
only one fill runs at a time per process. A row needs five books that resolve to real books with covers; boxed sets and
comic adaptations are dropped (a boxed set is looked up as its series' first book) and each series appears
once, also when a saved row is served. Reddit lists are dated by when their threads were read, and the web
card says "this week" for the first seven days. For you adds the Reddit picks that the Lists copy of a made
row carries. `ListStoreRepository.webLists` leaves Reddit lists out; `DiscoverBrowseService.latestRows`
adds only the reader's own, joins a "More like" list into the made `more_like:` or `because:` row for the
same book, and the Latest feed drops owned and read books from Reddit rows, hides those left with fewer
than five, and groups them under readers.

Each saved comment keeps its thread (id, title, subreddit, score) and whether it recommends or warns, per
book. The shared store keeps up to 15 comments per book, taking turns across threads with at most
six per thread. Comments saved without a thread share one group.

The Discover bootstrap owns `discover_reddit_reads`, one row per UTC month, with an atomic reservation
capped by `REDDITAPIS_MONTHLY_READS` (default 1000). HTTP 402 stops paid reads for the month, and HTTP 429
stops paid reads for the run. Paid read failures log the month, duration, status and sanitized error
without request credentials or search queries. The admin-only `GET /api/v1/recommendations/web-lists/status` includes
Reddit quota usage. `src/scripts/seed-reddit-reads.ts <count>` sets the count only for test, replay, or
E2E database names. The only upstream-owned edit for this transport is the environment example.

Opening a book's opinions queues a Reddit review lookup by work key. The feel timer resumes saved
work. Opens get up to five threads and six paid reads. Background lookups get up to two threads
and three reads, and can stop at the first thread with 15 long comments. Retries count as reads.
Both modes use one Fast-model attempt. The per-book UTC-day counter is shared, with a cap of six
on open and three in the background. Review reads leave 300 monthly reads for recommendations and
clubs. A UTC-day counter leaves five book lookups for reader opens. An administrator's saved monthly cap takes effect
on the next reservation, and a missing override uses the configured cap. A finished, good
answer is refreshed after 30 days; nothing else waits that long. A lookup that failed or was left unfinished is tried again
every hour (an opened book first after 10 minutes), without growing steps, and never leaves the queue for failing. Comments go through
the shared thread store so a later open can show them with their sources.

The first open of a fresh background answer can top it up once. It reuses saved unread targets
when available, reads only new threads, labels only new comments, and keeps the original refresh
date. Only threads that are kept count toward the five; the read cap limits the tries. A failed
top-up is retried hourly and saves up to five targets: threads read but not labelled, then
unread ones, then failed reads. A background lookup saves its failed reads the same way, so the next
open can try them. Gone or unusable threads are dropped.
From the third attempt onward, fallback, announcement and spoiler threads are skipped. An opened
lookup continues past individual thread errors within its read and thread limits.

The lookup saves sampled threads, its mode and its remaining reads before asking the model. A retry
reuses them for up to 38 days. A stop before any
thread is kept leaves the target queued without counting it as a thread attempt. Older checkpoints
keep their three-read allowance and can be topped up on a later open. A finished answer clears the
payload. The queue prunes expired checkpoints in hourly batches even when the daily book limit is
zero or spent. The queue saves its outage and rate-limit pauses across restarts.
Monthly, review and first-read daily reservations commit together.
Review matching checks title words, volumes and author evidence, and compatible subtitle forms
share a lookup while retaining the title keys used by the reviews page.

Reddit review matching keeps named subtitles separate and uses the book's own title when a
number belongs to a distinct series. A numbered title still needs its volume or its own named
subtitle. Numeric titles need author evidence. The queue retries an empty checkpoint once its
lease expires and removes expired samples in batches. When the AI fails, only the labelling of the saved comments is
repeated, hourly; no thread is bought again. These changes live in the fork's `threads/` directory.

An opened lookup that kept a thread while another read failed is unfinished too. A thread that answers 403 three times while
other threads answer counts as read (`reddit-book-reviews-refused`). A refresh needs a walk that reached the end of the list.

An unfinished answer carries `interrupted` and its `retryTargets`, and its book is kept in the saved list
`reddit-book-reviews-unfinished` (`WaitingBooks`, written before the first paid read, so a crash loses nothing). A turn
takes opened books, then saved threads that only need labels, then due retries in turn with books never looked up
(in the reader order), and 30-day refreshes only when no such book is left. After the ranked groups the fill walks every
present book added more than 90 days ago, newest first (`redditLibraryPage`, which goes on from a date and ID, not an offset).
Those books and the refreshes stop when the background reads left this month are down to the size of the reserve for opened
books; ranked books may use those. The fill remembers the ranked page where it last found
an untried book until the UTC day ends, and still reads page one each turn for new arrivals: at most 10 pages of 200 a turn.
A book already counted today may be retried after the daily book limit is reached.

When Reddit itself is in trouble the source rests and one lookup an hour tests it (`source` and `reads` in the pause
domain, kept across restarts). Failures in a row are counted apart for searches and for thread reads, over three different books,
and only an answer of the same kind lifts that rest. With searches down, books whose threads are known go on. A 429
or a Retry-After above an hour rests everything, for at most a day; a shorter one pauses all review reads until it has passed. An outage costs about 24 to 30 paid reads a day.

`reviews/reddit-lookup-failures.service.ts` listens on `RedditBookReviewsService.onLookupFailed`, keeps the failures of the
last 24 hours (at most 500) in the discover store and sends `reddit_lookups_failing` to those with `ManageAppSettings` when
there are more than 50: once, and again only after the count has been back at 50 or fewer. The settings page shows the
count and the latest reason. It also alerts once when every search, or every thread read, has failed for 24 hours, counted from
the first failure and started anew only by a good read or a gap of more than 25 hours, over three different books or threads (`onRead` hook, `outage` record); one alert per outage, whichever rule it meets first, and a limit, an
empty account, AI trouble or a refused key never counts. Neither holds titles or raw errors. Someone who muted the metadata notifications gets none.

The one-book lookup parses candidate names and their volume numbers without choosing one side
of a colon. Series metadata refines matching, while the lookup key uses the title and author
alone. Comments are saved under the title used to look up the book and copied when a matching
edition opens. The lookup checks thread titles and comment volumes before saving opinions.

Reddit review matching distinguishes volume mentions from ratings, quantities and rankings.
It checks comments for numbers tied to a title or series and recognises ranges and fractional
volumes for first or unnumbered books. Search phrases keep the written title and offer a
surname alternative for credits written with initials. Thread title matching allows narrator
credits and discussion requests for the named book.

The comment filter checks numbers tied to the title or series in the same sentence and numbers
with volume markers. It keeps ratings, quantities and years, and requires evidence before
treating book one as the requested volume. Naming a book whose volume is unknown allows a series
number in the same comment.

The one-book lookup prioritizes titles with evidence. Within each group it prefers review and
discussion titles and puts announcements and spoiler threads last. An announcement leaves room
to read another matching thread within the same budget. Short comments, moderator messages,
AutoModerator and replies identified as coming from the writer of their own book announcement
are dropped before sampling. The model asks for firsthand judgments.

One-book Reddit lookups omit decimal title suffixes from searches and lookup keys and accept the
requested title with or without its written suffix. Thread ranking checks the words outside the
book's names, and the submitter filter recognizes longer first-person release wording. A reference
to this book, novel or one can make a nearby volume mention a comparison. A question mark or
exclamation mark that belongs to the title stays inside the comment's sentence.

One-book Reddit lookups give the model short IDs for up to 40 comments, taking turns across threads.
For three or more threads, the post bodies share 3,000 characters of the 12,000-character text budget.
A known ID with a valid kind counts toward the required half. Saved opinions also need a valid
subject and sentiment. Up to three series opinions can be kept as a fallback for an unnumbered or
first book named in the thread title. Reddit spoiler markup is stripped from saved text. Ranking still puts spoiler threads last
and exempts "coming of age" and ambiguous update wording in review titles. Threads with mixed
opinions and no recommendation or legacy unlabelled comment are neutral in the fork's opinions
response. The panel uses its mention heading when a neutral thread is present. Failed labeling
attempts reuse the retained threads.

`src/scripts/replay-discover-feel.ts <userId> --cache-dir=<dir>` builds one reader's picks from a read-only
database as today and with the switch on, and prints both.

### Book records and reader signals

Design: `docs/superpowers/specs/2026-12-27-discover-taste-engine-design.md`. This is step 1 of its four (plan
`docs/superpowers/plans/2026-12-27-discover-book-records.md`); steps 2 and 3 are under "Picking by taste", and
step 4 (the AI names books and judges picks) is not built. Step 1 added no upstream hook, no schema change and
no migration. New fork-owned files: `pipeline/book-record.ts`,
`pipeline/reader-signals.ts`, `pipeline/appeal-weights.ts`, `pipeline/record-report.ts`, `feel/record-text.ts`
and the script below. It edits `feel/feel-ai.service.ts`, `feel/feel.service.ts`, `feel/hardcover-moods.ts`,
`feel/hardcover-feel.client.ts`, `discover-reading.repository.ts`, `pipeline/taste-pool.ts` and
`pipeline/seed-selection.ts`, and exports `sampleReviews` from `opinions/opinions-summary.service.ts`.

The feel AI call also writes a book record in words: its kind (fiction or nonfiction), what it is about, up
to 8 things readers liked and 5 they did not (each with how widely the reviews say it and the CAWPILE letter
it speaks to), its tags and how well it is known (`blurb`, `some` or `well`, from the count of reviews read).
The call reads a balanced sample of saved reviews (`recordText`: critics, favourable and critical readers,
24,000 characters) and the tags (`hardcoverTags`: Hardcover genre, mood and tag names with three or more
readers, then the book's own genres, 40 at most). `readRecord` keeps the first of a list that is too long and drops a
record it cannot use, keeping the sliders. The record's schema sets no lengths. A record with a missing or
mistyped field fails the AI client's check after its one repair, like any broken feel answer, and nothing
is saved from that call. A book with no reviews gets no liked or disliked phrases.
A new record then gets `answers` (moods, kinds of character and who it suits, `pipeline/reader-answers.ts`) from
a second call under the same daily cap. Records that lack them are filled once nothing else is due.

The record is saved beside the profile in the same cache row (`SavedFeel.record` and `recordAt`). An entry
with no record, or one of another `RECORD_VERSION`, is due once the AI is free, so the saved profiles of the
books a build queues are read again at the warm-up's pace under the same daily cap. Within one build's
queue, books that only lack a record go after that build's other due books. A book the AI had already read
keeps its sliders through that refill: only the record is new, and Hardcover's moods are merged as before
when the saved read lacked them (a profile already merged with Hardcover is not merged again). Those sliders
were read from the older, smaller review sample; a `FEEL_VERSION` bump reads them again and is the owner's
choice. A null or blurb record is tried again after 7 days, and a blurb retry with still no reviews spends
no AI call. A refill whose answer holds no usable record keeps the saved record of the current version.

For a book the AI has read, a fill that ends without a new read (AI off, cap spent, no text) keeps its
sliders and its usable record. It still refreshes the Hardcover rating and adds moods the saved read lacked,
and a fill with no text marks a missing record as tried. A call that fails saves nothing. A record refill
whose call fails for a reason other than an outage waits a day before it is due again (kept in memory, so
a restart forgets it). The call's time limit is 60 seconds, for the longer answer.

`readingRows` also reads each book's completed reads (`reading_attempts`), seconds read
(`reading_sessions`) and the six CAWPILE scores with their variant, all for the one reader.
`reader-signals.ts` lifts a re-read book's verdict to at least 0.9 and adds 0.1 for a book read at 1.5 times
the reader's median seconds per calendar day (five timed books needed; days are whole UTC days from the
first session to the finish, at least one, and a finish dated the day before counts as one).
`selectPool` applies them only with
`readerSignals`: working out tastes, the candidate pass, `load-discover-tastes` and the replay pass it. The scoring
pool of a build does not, so ranking without tastes is unchanged. `appealWeights` weighs a record's liked
phrases by the reader's own scores (0.5 to 1.5, same score sheet only). CAWPILE scores never leave the
server.

Strangers' text goes into replies every reader shares, so a reply is checked as it is read for saving
(`pipeline/reply-checks.ts`; saved entries are left as they are). Record call: six or more axes of one value
drop the axes and themes; repeated, both-sided, linked or over-long phrases are dropped; one or two reviews
cap the spread, and with five or fewer a phrase the other texts cover under half of counts as `few`; an
`about` with a web address or a stranger's sentence is refused; a comparison needs its quote in the text sent.
A refused `about` also drops that reply's feel profile, and its record holds only the publisher's words
(`known: blurb`), never replacing a record read from reviews. Answers call: six answers of 0.95 or more are an
invalid reply (that book waits a day); a linked `suits` is null.
A comparison's `by` and count come from the texts that hold its quotes (publisher, then critic, then reader), never
from the model, and count is the number of such texts. The quote has at least three words and holds the compared title
(before any ":" or "(", without a leading article); a title of three letters or fewer also needs its author's surname
there, capitalised. A link is `http`, `www.`, `name.com|net|org|io` with no
space before the dot, or `name dot com` unless an article or preposition stands before "dot"; "an early dot com"
still counts. It also drops subgenre names, taste names and shares (the taste is then named after its books) and a
refused record's publisher fallback. `about` may name a site such as Tor.com, unless a review holds that address
and the publisher text does not.

Record version 2 (`pipeline/book-record-text.ts`, `pipeline/book-record-tags.ts`); version 1 records are due
again through the version check above:

- `subgenres`: up to three, each kept only when the AI's support is a whole tag or genre, or two or more
  words of the text it was sent. A plain genre is refused, as name and as support.
- A liked or disliked phrase made only of words that fit almost any book is dropped.
- `narration` holds what was said of the reading aloud, apart from likes and dislikes, with the Audible product
  whose listeners were read. `narrationOf` gives it only for that same product. An Audible answer saved before
  `AudibleOpinions.audibleId` existed counts as an unknown edition.
- `about` ends at a whole sentence, 400 characters or one longer sentence.
- Of a Hardcover tag and its opposite both go, unless one has at least five readers and three times the other's.
- `known` is `well` from 15 reviews read.

`src/scripts/preview-discover-records.ts <userId> [--limit=50]` prints, over a read-only connection, the
reader's books strongest first: the verdict, the verdict with the signals, and the saved record with its
weights. Its last line counts every book the reader has a verdict for by how well known its record is.

### Picking by taste

`GET`/`PUT /recommendations/taste-ranking` (`ManageAppSettings`, saved at `feel/settings/taste-ranking`) holds the
switch, a connection and a matching model. Turning it on needs both. `GET /recommendations/taste-ranking/models`
lists the models each usable OpenAI-compatible connection can compare books with.

**The Discovery switch.** This name stands for `enabled`, shown as "Taste ranking" in the Your picks section of
Settings > Fork settings > Discovery. It is the one switch for the whole new engine, off by default.
`TasteSettingsService.matchModel()` answers null while it is off, whatever model is chosen, and the candidate pass,
records, answers, vectors, own-review reading, background Goodreads review pages and taste groups all pass through it. A run
in progress looks again between books and before each AI or embedding request; a request already sent finishes
and is saved. Off also means: the day's AI calls stop at 300, one feel book a minute, the profile is asked for
with the short request (at most 10 critics' and 10 readers' texts of 600 characters, 900 or 500 output tokens,
30 s, blurb and saved reviews only), an own book is queued with Audible's blurb and genres alone, everything queued
while on (own books too) is passed over and kept unless a build offers the same work, which takes its place,
Audible searches ask for 5 results, a row may name only a book the reader can see, and the review notice is not
shown. Records, vectors, tastes and review evidence stay, so turning it on again asks nothing for a book that has
them.

Turning it off marks every reader due, at 5 builds a minute. A saved page made by taste also asks for its own
rebuild, ahead of those, when its reader opens Discover, once per switch-off: that covers idle readers, whom the
mark does not reach, and a build that was running during the switch. The old page is served until the rebuild is
saved. A rebuild made while off replaces it even when the sources gave no answers, but only with rows: one
with none keeps the page and is tried again after the wait for a failure (an hour). A build made by taste, or one
that cannot read the switch, keeps the usual rule. Books kept from while it was on wait at the back of the feel
queue, so they take no room from a build's.

The Discover page with Taste ranking off follows monitored, with one exception: the Discover header folds on scroll at every setting.

| Folder in `recommendations/` | Owns                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `candidates/`                | The background pass, "also bought" lists of library books, award and list titles, early builds |
| `tastes/`                    | Settings, matching model, vectors, likeness, grouping, names, the saved tastes                 |
| `picking/`                   | Judging, scoring, rows and the recent-reading order                                            |
| `my-reviews/`                | See "Private review evidence"                                                                  |
| `critics/`                   | See "More review sources"                                                                      |
| `feel/`                      | Profiles, book records and the queue that fills them                                           |

**Matching model.** `tastes/match-model.client.ts` posts to `/embeddings` on the admin's chosen connection from AI
settings, which must have an OpenAI-compatible API type. No new host is built in. It sends 64 texts a request, four
at once, cuts vectors to 1,024 numbers, and obeys the `discover-opinions` switch, monthly budget and usage ledger.
It does not count against the daily calls. Vectors and the other fill state are saved in the `feel` cache kind.

`tastes/taste-models.service.ts` lists the choices for the settings page. For each usable `openai-chat` or
`openai-responses` connection it reads `<baseUrl>/embeddings/models` (OpenRouter's embedding models are there), else
keeps the embedding ids (`embed`, `bge-`, `gte-`, `e5-`, `minilm`, `voyage`) from the connection's normal model list,
and answers null when neither lists one. Connections are asked at once with a 10 second deadline each; one that fails
answers null alone. It suggests the first connection listing `qwen3-embedding-8b`, else `qwen3-embedding-4b`, comparing
the id after the last slash in any case and without a `:suffix`, and sends the provider's own spelling. These list
requests write no ledger row. While the switch is on or being turned on, `PUT taste-ranking` embeds one short
fixed text with a new choice before saving. A choice made while it is off is saved untested and tested when it is
turned on. The test makes one attempt with a 20-second deadline.
A failed test answers 400 with the provider's scrubbed reason and saves nothing. While `discover-opinions` is off it saves
without the test.

On the settings page, the switch shows "Matching model: X at Y", and Change opens the provider and model choice in
place, listing only models that can do the job and taking a typed model when the provider lists none. Turning the
switch on fills the suggestion when there is one. With no suggestion it stays off and opens the choice with a prompt.
A model list that arrives late moves focus only from the choice itself or from the document body. A choice with no
provider can close while ranking is off.

**Saved tables.** `discover_tastes` (one row a reader), `discover_my_review_settings` and `discover_my_reviews` come
from the fork's bootstrap (`schema/discover-schema.ts`). There is no Drizzle migration.

**Candidate pass.** The feel warm-up starts it each minute; a 20 minute lease lets one process run it, and the next
pass is 5 minutes later, or an hour when nothing is left. It reads up to 20 readers active in 30 days. In order:

1. It checks that the Discovery switch is on (if not, it looks again at the next tick), and that Audible and the
   feel AI are set.
2. Records: the readers' own books, liked first, then books on the library's lists, then award and list books. At
   most 100 own and 100 other books wait in the feel queue, which also paces Hardcover and Audible reviews. The
   cache query returns only keys with a saved Hardcover review that meets the AI length threshold.
3. Vectors for up to 100 books, while the monthly budget lasts.
4. Audible lookups: lists of liked series and books, then award and list titles, then the other lists. At most 40
   lists and 40 titles, 1.5 s apart, within 5 minutes a step and 10 in all. A refusal from Audible, or five
   failures in a row, rests lookups for an hour.

Records and the reader's answers serve only ranking by taste, so while the switch is off
(`FeelService.matching()`; a setting that cannot be read counts as off) nothing is due
only for them: no record or answers call, no rewrite from new text, and no Audible or Hardcover reviews.
Opened books can still queue a Goodreads review page. A book due for its profile is read as before,
and keeps the record of that call.

A list is read again after 14 days, a missing list or title after 30, and a failed lookup waits a day (in memory).
With the day's calls or the month's budget spent the AI waits, and lookups go on. What is saved says what is left,
so a later pass or a restart carries on. With the switch on, 100 newly comparable books for a reader (one of their
own counts ten) ask for an early build, at most once a day.

**Tastes.** Liked books are grouped by the likeness of what readers praised in them: groups join while their pairs
average above a threshold, a book may take a second place, and a book alone is a taste only from verdict 0.9. Saved
tastes are carried into the next build, and stay as saved when under 80% of the liked books they were worked out
from still have a usable record. All are saved; 12 are shown. One AI call names the new ones, else a taste is
"Like A and B". It is renamed once half the books it was named for have left. `GET /recommendations/tastes` lists
them and `PUT /recommendations/tastes/:id` hides one, which stays saved and brings the next build within two minutes.

`src/scripts/load-discover-tastes.ts <file.json> <userId> [--replace]` (from `server/`, `DATABASE_URL` set) saves
hand-made groups: `{"tastes":[{"name","core":[...],"also":[...]}],"alone":[...]}`, a book being a title or
`{"title","authors"}`. Only books the reader likes are matched, and saved tastes are kept without `--replace`.

**Judging.** A book known only by its blurb, or with nothing readers liked, is not judged. Its fit to a taste is
its mean likeness to the five nearest books there, of the same kind. A book on another shelf than the taste's is left
out; one whose labels tell no shelf stays, with 0.5 off its fit where the taste needs one. The pass mark is the
lower quartile of the taste's own fits (at least 0.9) less 0.5, with a fixed mark for a one-book taste. Books rated
8 or more out of ten raise the score of those nearer to them. A pick must fit a shown taste, not be poorly
received, and be backed: an award win, three award bodies or lists, a reader link to a book of that taste, or a
high Audible rating from many listeners. Its score is fit 45, reader links 20, awards and lists 17 and rating 13,
times the author penalty.

**Rows.** "Picked for you" takes each taste's best in turn, then come "Highly recommended for you" (three sources
and a taste), "Next after", one row per taste (at least three books), "Outside your usual" (three sources, in no
taste, up to 8), "Something lighter" and "Finish a series". They replace the genre and "More like" rows. The shared
Highly recommended moves to Lists and awards. When under four picks suit, the build ranks as without tastes. The
daily pick never comes from "Outside your usual" or "In the mood for now". Each taste keeps its last picks back, as many
as its own row needs, so its best go to "Picked for you". "Outside your usual" also leaves out near copies of any
dismissed book. A liked book's saved list votes with the book's verdict as its weight; a liking does not fade with time.

**Order-only boosts.** Neither lets a book in. The review bonus adds up to six points (below). "In the mood for now"
takes up to two picks near each of up to five books finished, or read past a quarter, in the last 90 days (two
needed), sits under Highly recommended and adds up to 20 points to the order of matching picks.

Routes added: `GET`/`PUT` of `taste-ranking`, `GET /taste-ranking/models`, `my-reviews` and `critic-sites/settings`,
`GET /tastes` and `PUT /tastes/:id`, all under `/recommendations` and in `uncovered-routes.fork.json`.

Taste rows count eligible community lists alongside awards and major lists for scoring and backing.
A list's first two ID segments identify it across editions. Web lists count only while an admin has web lists on,
as Goodreads sources do. `reddit:` lists, from public threads, count whatever that switch says: they have none. The recommended rows and card source
labels still use the award bodies and major list sources. Taste members' saved Audible ratings set
a per-taste listener threshold alongside the global one. A named title with only unnumbered series
entries can be offered by taste. These rules run only in builds with tastes, and the replay uses
the same scoring rules.

A page by taste must not be thinner than the page without tastes. The builder makes the latter's rows from the
same scored picks (`buildSections`) and keeps them when the taste page holds fewer different books or has no row
of its own (`picking/taste-page.ts`). The other readiness rules still apply (80% of the reader's books known,
vectors, four picks). Unread candidates alone do not hold a reader back. The comparison is with rows made from the
same picks, not with the exact page while off, whose seeds, candidates and scores do not follow the tastes.

The web client adds Your picks beside Sources on For you and next to Sources in the phone menu.
It saves the reader's review preference and taste visibility. Individual taste rows use the feed's
Undo notice and update immediately. The switch sits in the Your picks section of Settings > Fork settings > Discovery
(`recommendations/settings/DiscoveryEngineSettings.vue`, route `settings-fork-discovery`, `ManageAppSettings`), below
the `discover-opinions` state and above the critic sites. It shows "Matching model: X at Y", and Change opens the
OpenAI-compatible connection and model choice in place, listing only models that can do the job or taking a typed
model when the provider lists none; it cannot be turned on until one is chosen, and turning it on fills the
suggestion when there is one. Sources, places, web lists and Ollama are on the same page. The page is one
`SettingsForm`: `useTasteRankingSettings.ts` and `useCriticSitesSettings.ts` hold the drafts, and a part that fails to load or save
leaves the other usable.
For the taste switches, readers without that permission use the presence of saved tastes as the availability
signal. The review switch does not: every reader gets it while `GET /recommendations/my-reviews` answers
`available` (ranking by taste and the opinions AI on), tastes or none.
The taste list is empty with ranking off, and no tastes are worked out. Hiding a saved taste is still recorded.
A taste hidden since the page was built is left out of browse at request time, and its own page goes to For you. Hidden
marks live in the Discover session, so the feed and the full page share them. "Your picks" holds its place in the
toolbar until it is known. A failed reviews request says so, with Retry.

Nonfiction pairs give the subject half the weight. The same likeness feeds grouping and fit marks.
Recent finishes or reading beyond a quarter give already qualified picks a bounded boost. The mood
row takes up to two matches per recent book and needs at least four books. Its title and subtitle come
from the server. The same exposure rotation used on personal rows also covers the mood row.

The progress hook adds the prior saved percentage to the existing web-reader event in
`book.service.ts`. Discover coalesces crossings in memory and uses its existing refresh tick and
delay. A pending regular build takes precedence. The saved-data reorder reads existing cards,
records and vectors and updates the saved sections only if the regular build is still current.
The regular build owns the generation timestamp, taste names and daily pick. No Discover update
is pushed to an open page.

### Private review evidence

Notes are read only for an active reader with the switch on who has been shown it: `shown_at` on
`discover_my_review_settings`, set by `POST /recommendations/my-reviews/shown` or by saving the switch, never for
existing readers, and at least ten minutes old (`REVIEW_NOTICE_WAIT_MS`), so a reader can turn it off first.
`DiscoverReviewsNotice.vue` shows it once on Discover. The same condition is checked right before sending. `reviewCallsPerDay` keeps part of the day's AI calls back for reviews. A bad reply keeps saved evidence and is
tried once more; a permanent refusal is not retried for that note.

The minute tick starts `MyReviewsService.read()` independently of the candidate pass.
It checks the 100 newest notes without evidence across readers who enable review reading.
A rotating scan revisits older notes and evidence in reader and book order. It is due at startup and
again five minutes after it last ran in this process. When both scans are eligible, the one that did
not send most recently goes first. Rotation goes first until a scan sends. The other scan runs under
the same lease if the first finishes without sending.
The two scans share four AI requests per turn, with a five-minute gap after a turn sends a request.
Missing book records are queued ahead of candidate records. A positive queue count sets hour marks
for the offered works across processes. Unreadable marks skip queueing for that turn. Queue or mark
failures leave ready notes eligible. An error after sending or during a save holds that note for an
hour. An error before sending stops the scan and leaves the note eligible. Reviews share the book
record's configured AI feature, daily call limit and monthly budget. The private request
path reuses the provider adapters, budget and usage ledger. It stores a review hash, record revision,
extracted evidence and matching vectors in reader-scoped rows. It uses fixed diagnostics because a
provider can echo the submitted text. The reader settings routes use `/recommendations/my-reviews`.
Switching off purges the evidence in the same transaction as the preference change and schedules
a build in two minutes. Switching on waits for the next evidence save. The save locks the preference
and checks its generation and the note hash before accepting a result. The save locks settings,
note, review and state in that order. It schedules a build in 15 minutes in the same transaction
as the evidence write, including an empty attempt. After the pass, the service brings the build
forward to two minutes for each affected reader with no eligible unread reviews. Notes held by
the outage retry timer do not count as waiting. A failed unread check or mark leaves the saved
schedule in place. Each update preserves an earlier due time.

The Discover bootstrap owns `discover_my_review_settings`, `discover_my_reviews` and the
`discover_my_review_changed` function and its update and delete triggers on upstream `user_book_notes`.
They remove stored evidence when a note is edited, cleared, rekeyed or deleted. If evidence was removed,
the old reader's build is due in two minutes for cleared, rekeyed or deleted notes and 15 minutes for
other edits. The delay starts when the trigger removes evidence, using the database wall clock.
An earlier due time is kept. The composite foreign key follows the upstream note table's
user and book cascades, and the trigger skips scheduling for a deleted reader. A merge that renames
the note table, its key or its text column must update the bootstrap and the repository in the same change.
The affected TypeScript and route inventory files are fork-owned, with no modified upstream source
files in the semantic diff.

A note can carry instructions, so `readReview` checks each answer against the text sent. A quote must
appear in the review and contain at least one meaningful word. Points claim every word in their quotes,
shortest quotes first, and each point needs a meaningful word that no earlier claim used. Moods and
characters may reuse point quotes and need distinct quotes from each other. A group needs at least
one answer with positive value and confidence to claim a quote. When quotes tie in word count, a
named phrase whose words appear in its quote has priority, followed by contradictions and confirmations.
The note's wording is not screened for orders: the reply is judged. When it contradicts three or more of
the record's phrases, and every phrase it can (all of them, or six of a longer record), no contradiction is kept and any
group whose values are all at least 0.95 is discarded. A named phrase needs at least two words. Quotes in scripts
without spaces are matched as plain text. Groups with six or more values at least 0.95 are always dropped,
as are groups of at least four answers all at or above 0.95. Overlong or linked named phrases are
dropped. The prompt asks for features the reader disliked or found excessive, and allows names of
other books or characters in comparisons. Quotes are never stored or logged. A saved extraction given
to `replay-discover-feel.ts --reviews` needs the same quotes.

An outage leaves the review due, ends that pass and delays another attempt for the same reader and book
by one hour in memory. An unusable answer received from the provider still completes the attempt.

The taste build reads one reader's evidence in a single paged stream. Confirmations, contradictions,
named phrase vectors for the current matching model, and supplied reader answers affect only the
matching point for that book in this build. The shared record, vectors, sample and point cache contain
only shared evidence. Repeated features in liked-book reviews can add up to six score points after
row allocation. At least two distinct series or standalone works with different authors must support
the same feature. The same phrase cosine threshold as phrase commonness applies.

`replay-discover-feel.ts --show-owned --reviews=<file>` compares the page with and without supplied
saved extractions in memory. It uses saved records and vectors and makes no provider calls.
`test-reviews.ts` adds or removes marked, invented notes for one reader on the guarded replay database.
It inserts only missing notes and relies on the review evidence foreign key for cleanup. Neither
script prints the review text or extracted phrases.

### Ranking engine review fixes

- Review notes are sent only while ranking by taste and the opinions AI are on (`MyReviewsService.read`), checked again before every request. A call charged and then not sent is
  given back (`FeelAiService.giveBack`) to the day it was charged on; after a budget refusal that
  follows a sent request, the charge stays.
- A pick may name a book unless the reader's libraries or content filters keep every copy of it from them
  (`DiscoverOwnershipService.hiddenWorks`, a second use of the ownership query without the status and format
  conditions). A liked book in no library no longer removes its row.
- While picks are made by taste, a failed read of the ranking settings, the tastes or the fit fails the build,
  so the saved page stays. A reader with no saved picks gets the page without tastes, except when the settings
  cannot be read. The same holds for the book records and profiles: the taste build reads them with
  `FeelService.recordsStrict` and `profilesStrict`, which throw `FeelReadError`. `records` and `profiles`
  still answer a failed read with nothing for every other caller, a build with ranking off included, and a
  saved page is left in its order when it cannot be read again.
- While the AI budget is used up, the matching model's test is refused, so taste ranking cannot be turned on or its
  model changed until the budget allows it.
- Turning taste ranking on or off marks every reader due. Saving the settings reads them strictly, so a
  failed read cannot wipe the connection and model.
- The matching model and review calls take turns in upstream's `AiLimiterService`, and a 429 with a wait
  holds the connection. `AiModule` is upstream's: the one export line is the whole hook.
- Critic pages are looked for only while a critic site is on. The next build after one is turned on finds them.
- The candidate pass keys the library once and yields between readers.
- An Audible title search asks for 5 results (`AUDIBLE_SEARCH_LIMIT`), and 20 while the Discovery switch is on
  (`AUDIBLE_TASTE_SEARCH_LIMIT`), so a book listed behind its series' later volumes is found. Matches are cached,
  so one found or missed under one setting is kept under the other.

### Own-book reviews

Plan: `docs/superpowers/plans/2026-12-28-discover-own-book-reviews.md`. Before the AI reads one of the
reader's own books, the feel fill fetches that book's reviews. It adds no upstream hook, no schema change and
no new host, and ranking does not change. New fork-owned file: `pipeline/own-feel-books.ts`. It edits
`feel/feel.service.ts`, `discover-builder.service.ts`, `discover-reading.repository.ts` and
`pipeline/seed-selection.ts`, and exports `utcDay` from `feel/feel-ai.service.ts`.

A build marks the anchors, the taste pool and the seeds with `own`, liked books before the rest. That
includes liked picks and "Not interested" books the reader does not have, as both shape the taste. Each
carries the seed match's blurb, genres and Audible ID; where the match has none, the blurb (markup removed,
6,000 characters) and genres come from `readingRows`. Own books go to the front of the feel queue, ahead of
books due for anything else, and those already waiting stay ahead of a later build's picks, so a pick never
replaces the marked entry.

With the AI on, `ownSources` asks `DiscoverOpinionsService.warm` for an own book's reviews when none are saved
or they are due. That call makes no AI call. It may ask `OWN_SOURCES_DAILY_CAP = 300` times a day, counted
before each ask in `feel/own-sources/<UTC day>`. With the opinions warm-up's 150 that leaves 50 of the
Guardian key's 500 a day for the list refresh and the book pages readers open. The 500 is not confirmed for
the owner's key; with another limit, the cap is that number less 200. After a failed fetch, own-book fetches
rest an hour (in memory) and a `[discover.feel_sources] [fail]` line names the work key.

A book whose own fetch fails is not read from its blurb alone: it is marked `aiPending: 'cap'` if the AI has
not read it yet, and leaves the queue until its reader's next build. The fetch is also made when the day's
AI calls are spent: the reviews are saved, and the AI reads the book after that next build. When only a
refresh fails, the older saved reviews are read. A fetch that lands and finds no reviews lets the AI read
the blurb once. While fetches rest or the day's are spent, `next` holds every due own book at the front of
the queue and hands out the other books.

### More review sources

Plan: `docs/superpowers/plans/2026-12-28-discover-more-review-sources.md`; design of the critic part:
`docs/superpowers/specs/2026-12-28-discover-critic-sources-design.md`. A book record reads more than Audible
and the Guardian. The upstream edits are messages in `en.json` and the Goodreads page hook below. There is no schema change,
migration, or ranking change. New
fork-owned files: `feel/reader-reviews.ts`, `feel/record-sources.service.ts`, `feel/waiting-books.ts`,
`providers/goodreads-book-page.ts`, `providers/goodreads-reviews.service.ts`, `threads/thread-words.ts`, the
`critics/` folder, `dto/discover-critic-site.dto.ts`, and in the web app `api/critic-sites.ts` and
`DiscoverCriticSettings.vue`. New rows live in the `feel` cache kind, which is kept; the Goodreads work ID and the card sentiment stay in their older rows.

`GoodreadsPageSaverService` keeps the work ID, genres, and reviews from book pages already downloaded by the metadata provider.
The provider's optional observer hands them to a background queue with one active save and up to five waiting pages.
It skips page records saved less than 24 hours ago and uses the existing partial-page save behavior. This path works during
Discover's Goodreads pauses and spends no requests, budget, or AI calls.

Fork settings > Discovery gives administrators a Goodreads reader reviews switch, a count of books with
reviews, the last stop and a restart control after two stops in 24 hours. Its critic and reader sections sit on the
same page as the sources. The critic help says the search server is below, without a link to another page, and the
reader help says it collects reviews, so the Goodreads that finds similar books is not mistaken for the one that
reads background reviews. The fill leases one page at a
time and saves its last request start to enforce a 25-second gap. It uses separate robots rules, waits for
the metadata queue and a 25-second quiet period after the provider's page observer, and records refusals
in the shared provider cooldown. Opens take priority over batches of ten, which follow reading, ratings
or notes, recent additions, recent finishes, then the rest of the library when Taste ranking is on. The
150-request Discover budget still governs similar books and lists. The Reddit settings keep the monthly
read cap and daily lookup cap.

The existing `goodreadsReviews` setting controls unattended library lookups. It defaults to off, including
for settings saved before the field existed. Enabling it wakes the worker immediately. Disabling it lets
the current response finish and cancels the wait for the next request. Metadata page saves and lookups
for books readers open still run under their existing provider and safety limits.

The Goodreads review fill keeps unsaved stops in memory, holds its lease on a write failure, and
requires a successful state write before the next request. Redirects follow the page interval,
including any applicable robots Crawl-delay up to ten minutes. A 503 with Retry-After puts the fill
at rest for one hour to one week. The settings count uses small cache markers and backfills existing
pages in batches of up to 100 per settings read. The Reddit monthly default travels in the settings
JSON.

The Reader reviews settings show the Goodreads provider status and recorded stop independently of the fill switch.
The settings response waits for the write before reading Reddit's limits. A zero or spent Reddit daily cap
skips the queue, and unexpected lookup failures record a per-book retry when the store is available.
Retained Reddit text is cleaned before saving, and pruning uses `fetched_at` so older payloads with
invalid Unicode escapes can expire. The book panel keeps its empty state alongside the saved Goodreads match note.

The Discover review order qualifies its reader-turn tie-break against the evidence rows because
book metadata also has a book ID. Untried books in the last group fill available slots before retries from earlier
groups. The fork-owned `recommendations-review-order.e2e-spec.ts` exercises ranking, metadata queue pauses,
review marker backfill, metadata page timestamps and pruning in PostgreSQL.

The minute timer also fills Reddit reviews for library books while Taste ranking is on. It takes one
background lookup per turn under a shared lease with a two-second gap, and opens take priority.
The shared order query adds Reddit's five groups and reads at most 200 titles and their saved answers
per batch. Readers take turns in the reading, rating, note and finish groups. Recent additions take
turns by library, newest first within each library, including libraries without grants. Negative
library IDs keep those turn keys separate from reader IDs. The background uses the existing work keys,
saved threads, retries and database quotas, leaving five of the daily lookups for opened books. The
settings page reports when the fill is off, waiting, resting
or stopped, using the same limits and cooldowns as the worker.

Reddit lookups that exhaust the book's daily allowance without usable threads record a failed try and
go on after the next UTC midnight. A held lookup lease stays silent. The opened-book queue checks its
own limits and shared pauses even while the background fill rests. A full ranking scan with nothing
due waits one hour before scanning again. Shared AI pauses can end when the AI settings change.

The monthly Reddit review allowance leaves 300 reads for recommendations. The background worker also
leaves one seventh of the review allowance, rounded down and capped at 100 reads, for opened books.
The shared reservation transaction applies this cutoff to every background read and rolls back a
denied charge. Background waits recheck saved limits and end at UTC month rollover or when a higher cap
makes room. An interrupted lookup keeps paid search results and thread excerpts through rollover. An
open can continue a background checkpoint with the opened limits, counting reads already spent.
A background turn uses its own limits and leaves open top-ups queued. With no reads left, it keeps unread
targets from an opened checkpoint through the first failure. A second background failure clears the checkpoint.
The settings page displays the reserve and its background status from the server.

| Source                | How it is read                                                                                              | Limits                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Hardcover             | One more query in the feel fill: up to 15 liked and 15 disliked reviews                                     | 1 request a second with the metadata fetch; one rest shared with opens; an hour's rest of the review query alone when refused |
| Goodreads             | The book page the similar-books job also reads: one download gives work ID, genres, text                    | 25 seconds between pages, an hour after a stop, admin restart after two                                                       |
| NPR                   | The write-ups already saved                                                                                 | No request                                                                                                                    |
| Reddit                | Saved thread comments, plus opened books and automatic lookups for every library book, priority books first | Up to 6 reads on open or 3 in the background, and 1 AI call                                                                   |
| Kirkus and Book Marks | A search on the admin's search server, then the one review page whose title is the book's                   | Each off by default; paced per site, no daily cap                                                                             |
| Amazon                | The "Customers say" text of a product page the metadata fetch already downloaded                            | No request of its own                                                                                                         |

- **Text.** `usableReview` turns a review into plain text, drops marked and written spoilers, and keeps 4,000
  characters. Reviews flagged as spoilers are skipped. `withMoreReviews` takes readers in turn (Audible,
  Goodreads, Hardcover), 15 a side, before the balanced 24,000-character sample. Hardcover's API is for
  non-commercial use only. No reviewer name is saved.
- **`from`.** A record lists the sources it was written from. An own book is due again when a saved source has
  text its record lacks, at most once in 24 hours. Every source `RecordSourcesService.withText` names must
  end up in `from`, or the book is written again each day. NPR is not in `withText`, and Reddit alone never
  makes a blurb-only record due.
- **Fills resume.** Opened books and pending critic pages use saved lists (`WaitingBooks`). The feel timer
  wakes the fills each minute and they check their own pause state. The Goodreads background order
  puts books with expired failure marks behind ones with no mark.
- **What is remembered.** On Goodreads a 404, a 410 or another book's page waits 30 days. An unreadable page,
  timeout or exhausted transient retry waits one day. Three such failures in a row rest the fill for an hour.
  A later page without reviews never replaces saved ones.
- **An Audible ID the store does not sell.** The store answers with no reviews and an invented rating of one
  listener. So an empty answer asks the store for the product; when it is not sold, the book is looked up by
  title and author (`DiscoverTitlesService.matchTitle`), and without a match an empty answer is saved. An empty
  answer saved after this check has `checked`. One without it, for a book with an ID, is due once more from
  Audible only (`awaitsIdCheck`), and that fetch counts against the same daily caps. It also makes an own book
  with a record due (`idCheckDue`); the AI is called only when the fetch brought reviews (`newReviews`).
  `isOwnBook` refuses a match that may be another volume, a companion or a dramatization: when unsure, no match.
- **Critic pages.** Each site reads the whole library: opened books first, then the books being read, rated, recently read and
  recently added, then the rest. Pages are 2 to 5 seconds apart, or the site's Crawl-delay, and searches 10 seconds. There is no
  daily cap. A found page is never asked for again.
  Each book's likely addresses go first, at most two a site (`critic-addresses.ts`), and need no search; a page there
  passes the same title and author check, and for a later volume must state that volume (`sameGuessedBook`). A guess that finds
  nothing is saved, never repeated and never means "not reviewed". Then a search; searching never holds up guesses. A result that
  matches the book is used however many engines failed. "Not reviewed" lasts 90 days and needs proof that the
  site was searched: another address on its host, or no failed engine and no results at all.
  Trouble is a cooldown (`cooldownUntil` in `critic-state`), not a lost book: a 429, a 503, an unread robots.txt or three failing new books in a row rest the site
  2, 5, 10, 30, then 60 minutes, or its Retry-After. A failed book is tried again after 2, 5 and 10 minutes (`critic-attempt`) and later once
  a day, and does not count against the site again. A 429 or 503 never counts as a try of the book, and an opened book keeps its place in front
  through an outage. An outage of the search server says nothing about a book or a site; every fourth try goes to a book nobody opened. An
  address is given up after a second bad read only if the site answered normally in between. At the hourly step a book put off rests
  the site too, so one page an hour holds with any number of opened books; with only failing books left a new one can wait up to two hours.
  The library is walked in pages of ids not yet seen, with a look at its front every 5 minutes so new, rated or started books take their
  place; after a walk ends the next starts an hour later at the earliest and takes all due retries together.
  A 401, a 403, a challenge or a robots.txt refusal pauses the site for a day and the third in a row turns its switch off (`offReason`).
  A site that only fails is never turned off: after three bad days (several different books failed, nothing answered) it is asked
  for one page an hour, every fourth one for a book nobody opened, until it answers normally, and the settings show since when
  (`failingSince`). A state saved as off for `failing` reads as on. A
  refusal is never worked around. Only the title, authors, ISBNs, verdict, star, date, short quotes and at
  most 35% of a Kirkus review, its closing line included, are kept, never the HTML. Kirkus's terms do not allow robots though its robots.txt allows single
  review pages: the owner chose minimal use and removal if it blocks us.
- **Late critic reviews.** `criticReviews: 'queued'` in the opinions answer says a site is still to be asked for this book;
  `recheck=critics` returns only the critics, without a new AI call. `criticReviewsComplete` says whether every site that is on has answered. The same check carries late Hardcover reviews and the saved Goodreads
  reviews, without asking either site. `goodreadsLater` says that the Goodreads page was not read and nothing is being asked now, so
  the page says that its reviews are not in yet. The page asks again
  for up to 30 minutes and adds late reviews below what is shown. Answers are ordered by when they were asked, so neither source
  undoes the other. A late Hardcover rating waits for the next open. Older apps ignore all of these.
- **Amazon.** `providers/amazon/amazon-review-summary.ts` reads the summary from the page of a normal metadata fetch and
  `amazon-summary-saver.service.ts` saves it by ASIN (`amazon-summary`) through the `onReviewSummary` hook. The answer carries it as
  `siteSummaries`, left out when there is none, and only for a copy the reader may open. It is shown as Amazon's text: it feeds no AI summary or rating. The web page does not show it yet.
- **Matching.** The exact title first, then one that differs by a subtitle only when no other volume is among
  the results; a subtitle the library has must appear in the result. A label such as "A Novel" is no
  subtitle. This loses some reviews; a wrong one would stay for good.
- **Book page.** Kirkus and Book Marks join `critics` after the AI summary is chosen, so they never change it
  or cost a call. Their own verdict is the `tone`. `SavedSentiment.fromSites` marks a card's lean that came
  from them alone. Book Marks quotes from a critic already in the list are left out. An admin's "off" hides
  a site's saved pages; a block keeps them. Opening a book's details puts that book first in line at each site that is on: the one way a signed-in reader without admin rights causes a request, at the same pace.
- **Settings.** `GET` and `PUT /recommendations/critic-sites/settings`, `Permission.ManageAppSettings`, on
  Settings > Fork settings > Discovery, saved with the page's save bar. They need the search server set in Book
  lists from the web, below.
- **Shared code changed.** `web-page.fetcher.ts` marks a robots.txt it could not read as `unread`, which the web
  lists ignore. `web-search.client.ts` treats an answer without a list of results as a failed search, for the
  web lists too.

### Web page

The signed-in shell serves `/discover` through the existing fork route spread. The sidebar registry
places it after Dashboard. Saved custom layouts insert it after Dashboard using the existing
missing-row rule. Discover renders the pinned and paged headers from `GET /api/v1/recommendations/browse`.
The bar reuses the shared browse controls for search, sort, library and display. Compact desktop
search and toolbar spacing leave room for inline source tabs. Source and award
switches and page size are saved through `PUT /api/v1/recommendations/settings`. The next response replaces
the displayed page when it arrives. The view keeps the last matching page in memory for the active
reader and uses the response's clamped page number for pagination. View mode, cover width, gap and
row density use the existing display preferences.

Opaque sticky headings sit directly below the bar and show each list's source and total above a
cover rail or a responsive list index.
Capped lists link to `/discover/list/:id` and awards link to the existing archive. The fork-owned
`DiscoverHeaderView.vue` and `useDiscoverHeader.ts` use the header endpoint for debounced search and
50-book pages. They keep the displayed results while a new page loads, put page and search in the
URL, and share Discover's display preferences, book details and request controls. A failed refetch
shows a toast when books are visible. An empty view offers Retry. Highly recommended
items can show the stored reader and critic sentiment without an extra request. Titles and books
still open the existing right-hand sheets for filters and details. Covers use HTTPS with no referrer
and use the library's generated art when unavailable. Discover's grid rows reserve one 5:6 slot at
the reader's cover width, so an audiobook square sits 1.25 times the width of a 2:3 book and both
line up on the bottom edge. List thumbnails, the award year page, book details and the rate strip keep
their square or portrait slots. The source art is fitted inside. When an Apple image URL ends
in an Apple size filename, the display uses a 400×600 variant. The book request retains the original
HTTPS URL.

Book details show up to three signals. The rating strip uses the browse response, library thumbnails
and the existing personal-rating API helper. Rating and skipping hide the book immediately and
restore it with an error toast when the write fails. While personal picks on the first page are
building, the view polls every 15 seconds for up to 12 attempts while the document and feed are
visible. `useDiscoverRoute` freezes the route for inactive views. Cold Latest and catalogue list links
read settings and their list without loading full Browse. Opening a list stops the feed's poll.
The fork owns the recommendations UI. Discover v14 uses the same BrowseHeader, underlined tabs
and toolbar for For you, Lists and awards and Saved. The Library picker scopes ownership. The
Sources menu and Discover preferences continue to use the existing settings endpoints. For you
combines personal rows with Latest lists in feed order, keeping unowned books and suppressing lists
with fewer than two books. Lists and awards groups ranked and catalogue rows by source. Saved puts
the book row before the saved lists. Rails and full list pages share the card and row components.
The title row folds on scroll through BrowseHeader's `scrollContainer`. `DiscoverBrowseBar` narrows the
folded title and the search field with selectors on BrowseHeader's folded markup, so check the folded
bar at 360, 390 and 900 pixels wide when upstream changes that file.
The cover dock uses the library's actual BookCardHoverPanel. The row or cover opens book details
through the existing sheet and request flow. The full list uses the existing
`/discover/list/:id` route, with `latest:<cardId>` for Latest lists. The history composable restores
the feed scroll position after the rows are ready.

The page says each thing once. The Discover header has no log of recent ratings (the server still sends
`learned`; the web page doesn't show it). A row or list page leaves out its source label when the title
already names it (`namesSource`), and a list's own description unless it adds something (only Hardcover's
does). A book in a list's own row or page doesn't name that list again: it says "Also on N other lists", or
nothing (`cardReason`); under "Because you finished Dune" each "Like Dune" is dropped too. A source tag
beside a row heading shows only when neither the title nor the line under it names that brand (`rowSourceTag`),
and never on award rows. A list's or award's panel has no line under its title (`panelDescription`). There
is no page subtitle, no bare count beside a row heading, and no count sentence in a row's panel: Show all,
Request and the filter menu carry the numbers. The reason line under cards is held only when a card in the row
has one. Book details leave out the line under the author when Why this pick names the same book or list, and
Why this pick leaves out the Audible rating, which What readers say leads with. What readers say gives each
count once: the closed summary line hides when open, the score line gives only the share positive, the Critics
and Listeners headings carry no counts, and only critical listener reviews get a tag. The Awards section has no
wins and nominations tally. Audible ratings on cards are Listeners, as in the reviews block.

Book details have one Request control for both formats. Their Awards section (`DiscoverAwardsList.vue`) shows centred medals, wins first, then newest: gold for a win, silver for a nomination, in the Achievements medal metals, with the award's icon, a Winner or Nominee bar over the bottom edge, and the name, year and category below. A lone award gets a larger medal and its full name; more get short names and smaller medals, one row shown until Show all: as many as fit the panel's width, measured as it resizes. When the medals are shown, the line under the author drops the award names it would repeat ("Hugo winner 2002") and keeps the lists. The icons are the fork's own drawings in `lib/discover-award-icons.ts`, also used by the award archive and the award shelf's panel; an award without one keeps a trophy or ribbon. Each links to `/discover/awards/:awardId?year=2025`. The award shelf's
row panel also links to All years. The archive shows the award and category, year range, sticky
year strip and Winners only toggle. The toggle keeps years with winners and hides nominee cards.
A link for an unavailable year picks the nearest earlier saved year, or the oldest saved year
if the link predates the archive. Browser Back restores the Discover page and shelf scroll
positions and reopens the panel that led to the archive.

`DiscoverAwardView.vue` and `DiscoverAwardYear.vue` build the archive from
`GET /api/v1/recommendations/awards` counts. The same fixed-height winner and nominee slots hold
placeholders and loaded books. Nominees wrap to the available width. `useAwardYearNavigation.ts`
jumps using the rendered year headings, tracks the active year and waits for scrolling to settle
before loading around the viewport. `useDiscoverAward.ts` reads contiguous windows of at most
four years through `/api/v1/recommendations/awards/:awardId/years`, with at most two windows in flight
per award. Failed windows can be retried by year. The catalog and visited years stay in memory
for the signed-in user and refresh quietly on return. User changes clear the cache and discard
previous responses. Winner accents use the existing theme warning tokens.

Requests use the Book Requests submission and pair planner, its destination defaults and
library/folder resolver, and its sidebar summary refresh. `lib/discover-book-action.ts` shares the action decision across cards, the dock and details.
An owned edition opens first. Two active requests show Requested. With request permission, one
active request leaves the other format available. Settled requests do not count. Discover and the archive share per-work format state in the session,
with local submissions taking precedence over reads that are already in flight. The archive uses the
same details sheet and individual request control. On Discover, a batch starts after confirmation
and a destination choice if needed. It submits serially, keeps its progress across navigation, and stops
on a user change or three consecutive failures. The award archive uses the shared Not interested
action. Dismissals hide the work and matching series books from personal shelves. Undo restores the affected books and waits for the server's dismissal key
before deleting it. More like this, beside Not interested in the details footer, posts to and deletes
from `/recommendations/likes`, starts from each item's `liked` flag and keeps the reader's choice for the
session (`useDiscoverLikes`); a dismissal clears it, as the server drops the like. The footer is therefore
always shown. The helpers in `lib/` handle format state, safe URLs, stable refreshes and restoring
dismissed works. Quiet refreshes replace or clear tier reasons while keeping the display order.
The cover dock hides badges on keyboard focus as well as hover.

From the repository root, verify using:

```sh
pnpm --filter client exec node --max-old-space-size=10240 ./node_modules/vue-tsc/bin/vue-tsc.js --build
pnpm --filter client run lint:check
pnpm --filter client exec prettier --check src/features/recommendations src/composables/useSidebarNav.ts src/composables/__tests__/useSidebarNav.spec.ts src/router/fork-routes.ts src/router/__tests__/route-meta-title.spec.ts src/locales/en.json
pnpm --filter client exec vitest run src/features/recommendations src/composables/__tests__/useSidebar src/components/sidebar src/components/ui/sidebar src/router src/i18n src/stores/__tests__/locale.spec.ts scripts/locale scripts/sync-crowdin-translations.spec.mjs src/features/book-requests
```

The Discover specs mock the API and cover page states, refresh, request payloads, batches, filter
snapshots, dismissals and focus. Archive cases exercise deep links, stable slots, window planning,
retry, award and user switches, navigation history and shared request state. These specs run without
an app server or database.

### Latest feed

The Latest feed is a ranked list of lists for each reader, built from the sources Discover already fetches. It
contacts no new host. All of it is fork-owned, under `server/src/modules/recommendations/latest/`:

- `taste-fit.ts`: each personal build saves the books that matched the reader in `summary.fit` (capped at 3000).
  A book matches at a score of 45 or more with an Audible, Goodreads or feel signal. `by` names the reader's book
  whose Audible listeners most enjoyed the match. `summary.fit.lists` also holds signed affinity
  by stored list ID.
- `latest-cards.ts`: pure rules for a card's date, update detection, minimums, age-out windows (120 days, 30 for
  made lists), scoring (0.7 fit, 0.3 freshness with a 21-day half-life) and diversity placement.
- `latest-state.repository.ts`: three bootstrap tables. `discover_latest_seen` keeps the first time any reader
  saw each list and each entry, so a new list or entry gets an honest date. The first run on an instance is a
  baseline and dates its lists by year. `discover_latest_state` keeps each reader's ranked cards and a
  fingerprint; `discover_latest_opens` keeps what each reader opened.
- `latest-feed.service.ts`: re-ranks only when the build, a list's entries, the library or a dismissal changes,
  or after a week. Otherwise it serves the saved order. A rerank counts books on lists still in
  their window and adds `listLift` to the card score by list ID. The lift is bounded to ±0.2.
  A book club card uses the strongest affinity among its club lists.
  Missing or zero affinity leaves the score unchanged. A reader with content limits sees no match seed.

Hooks into fork files: `DiscoverBrowseService.latestRows` gathers list, award and made rows with the same source,
dismissal and visibility rules as the browse page. `discover-builder.service.ts` saves `fit` with affinities, and
`RecommendationsService.personalBuild` returns it. The controller adds `GET /recommendations/latest`,
`GET /recommendations/latest/cards/:cardId` and `POST /recommendations/latest/cards/:cardId/opened`; Not interested reuses
`POST /recommendations/dismissals`. The routes are in `uncovered-routes.fork.json`. Shared types are the `DiscoverLatest*`
types in `packages/types/src/recommendations.ts`.

Web requests use `books=1` on Latest and Saved. Each requested preview has up to 20 visible
books, with matches first and current ownership included. The four cover summaries keep their
existing contract. Latest adds an optional group and a reader-specific daily list pick. Best items,
previews and the pick may include `matchSeed` for readers without content restrictions. Counted books carry no
request state, so the pick is annotated on its own and passes over books already requested.

The web browse request opts into the full existing personal sections via `fullPersonal=1`, so
library scoping and source settings apply to all the books shown. The Lists tab uses the existing
bounded browse search and paginates the catalogue, with the Latest feed and hero on page one.
Latest previews may include the additive per-book `tasteMatched?: true` marker so the web client
can count matches after removing dismissed or owned books. The page takes a new build (another
`generatedAt`) whole and merges only the same build. It is kept alive, so it closes its sheet when left. Full lists
expose the existing batch request flow, which asks first with the number of books, and their Back links wait for the destination catalogue before restoring scroll.

Catalogue lists share the Latest IDs. `award:<awardId>:<year>` opens a specific award year, and
`list:<headerId>` resolves an existing catalogue header, including a combined Guardian year.
The existing read and save routes accept these IDs, and Saved advertises
`savableLists: ["award", "list"]`. Catalogue saves use the same snapshot, visibility rules, and
best/rest paging as other lists. Deleting a save uses the same shared reader-state operation.

### Book club picks

The list scheduler reads Sword & Laser, SciFi and Fantasy Book Club, and Dragons & Jetpacks weekly
through the shared Goodreads robots rules and request budget. The persisted budget checks for pauses
before waiting for request spacing or sending a Goodreads request, including robots.txt. Club refresh
failures log sanitized source errors and measure elapsed time from the start of each job. An empty
current or shelf result leaves its saved snapshot in place. If both are empty the refresh fails
and keeps both saved snapshots.

The paid Reddit client searches r/Fantasy for the newest monthly Book Club hub and for submissions
with selections in their titles. The refresh spends at most three reads, including both searches and
one hub read for AI extraction when available. Title picks require no AI or full post. The refresh
accepts the current and next UTC month, saves picks to their named month, and excludes Short Fiction
Book Club. The scheduler reserves the weekly slot before the searches so restarting a worker cannot
repeat them in the same week. When the AI is down, off or out of calls for the day, the hub stays unread, so the
refresh keeps the title picks and runs again the next day. All paid requests count toward the shared monthly cap.

The existing `discover_lists` store keeps one latest snapshot per source group per UTC month, and one
rolling bookshelf per Goodreads group. It uses the usual background list book matcher. Latest reads a
bounded set of those rows and offers the current month's card and a saveable past card. The current card
orders multi-club picks first. The past card caps at 50 unique works, sorts dated monthly picks newest
first, and follows Goodreads shelf order for undated shelf entries. Both cards use the reader's list
visibility and saved-snapshot paths. Books already offered in For you or another Latest card get a note.
In the opened Latest list and the Browse book preview and full list, the club pick's name comes first
in each book's reason line, followed by the usual reason when one is available.
Book clubs has its own source switch. No bootstrap changes are needed.

### Saved books, lists, dismissals and mutes

The fork's reader state lives in `server/src/modules/recommendations/reader-state/`. Its repository is the
single point of access from recommendations to upstream's saved, dismissal and mute tables. Feed filtering
uses upstream's work and mute normalization. Recommendations keep a fork copy of every saved book and
mirror it upstream when a valid Audible ID is available. Hidden books have a fork row and an upstream
row even when there is no Audible ID. The Saved and Hidden pages merge by upstream hash. Rows that exist
only upstream use their hash as the deletion key. Legacy fork dismissals compute the upstream hash on
read. The Saved page refreshes ownership and request state and applies current content restrictions.

The fork bootstrap owns `discover_saved_books`, `discover_saved_lists` and two additional columns on
`discover_dismissals` for the cover URL and upstream hash. Saved lists keep all the books of the card as
it was served. When its live source is gone, the card can still be opened with current content filters and
dismissals applied. Saved cards are excluded from Opened before while saved. The added routes are recorded
in `uncovered-routes.fork.json`. Saving clears the matching dismissal and hiding clears the
matching save in both stores within one transaction. Four hooks in upstream
`server/src/modules/discover/discover.repository.ts` call the same optional cleanup within the
upstream transaction, by reader and work hash. Save clears the fork dismissal, hide clears the
fork save, unsave clears the fork save and unhide clears the fork dismissal. The file measures
14 additions and four deletions against `upstream/main`.

The fork's web page reuses the Latest cards and the For you grid and list cards in Saved. Book and list
bookmarks share optimistic state across those views. The page overflow opens sheets for hidden books and
mutes, and restoring an entry reloads the browse and Latest feeds that are loaded. Release dates use the
shared date formatter. Web consensus lists display per-book site counts and HTTPS source links.

### Coming soon

The `coming_soon` shelf uses the fork's reading and rating data for up to twelve author seeds. It
reuses upstream's exported release filters and `AudibleDiscoveryService` with the admin's
`DiscoveryConfig`. The fork caches answers by marketplace and author for one day and refreshes
misses in the background with at most two active lookups and a bounded queue. A cold shelf is omitted.
The release window includes the last sixty days and future dates. The shelf sorts upcoming
releases soonest first, then recent releases newest first, before applying its limit. The shelf excludes
dismissed or muted works from both stores and owned editions. A single owner-scoped Watchlist query
excludes releases by active audiobook author monitors and individually watched audiobooks. Series are
catalog metadata in Watchlist. Both read endpoints use the normal item annotation and saved state.
The client pairs the server-provided title with "New and recent audiobooks from authors you love".

### Web lists (Latest source "web")

A daily job finds book lists on the web and adds them to Latest as list source `web`. It is off until an admin
sets it up with `PUT /recommendations/web-lists/settings` (`ManageAppSettings`) or on Settings > Fork settings >
Discovery. All of it is fork-owned, under `server/src/modules/recommendations/web/`:

- `web-queries.ts`: up to 10 queries a run, from readers' lanes, moods and recently finished or loved titles.
  Queries hold book titles, genres and moods only. Book queries use the anchor's own subtitle, genres and tags.
  A batched, library-scoped lookup also considers up to 48 accessible books in the anchor's first series when
  its own metadata gives no lane. A tie or weak evidence leaves the query and stored list without a lane.
- `web-search.client.ts`: queries SearXNG and keeps snippets for Reddit previews. A search that is
  mostly failing stops the run and backs it off (1 hour, doubling to 7 days).
- `web-page.fetcher.ts`: reads result pages through upstream `safeFetch` with `pinResolvedAddress`, checking every
  redirect hop. It honours robots.txt, takes 401/403/429/451/503 as refusals and caps size, time and content type.
  Every Goodreads request, including robots.txt and redirect hops, uses the shared switch,
  budget and spacing.
  Only the admin-set SearXNG and Ollama URLs may be private.
- `web-source-coverage.ts`: reports skips for cached Goodreads Listopia lists, configured Choice and shelf pages,
  Goodreads book-list and similar-book pages, stored Guardian list articles and the Guardian search API,
  NPR Books We Love and its year JSON files, and Hardcover monthly trending and its GraphQL endpoint.
  Host-wide exclusions cover Reddit threads and the Amazon and Audible stores.
- `web-page.text.ts`, `web-list.extractor.ts`, `web-list.books.ts`: up to 80,000 characters in overlapping
  parts of up to 16,000, each charged as a model call. The first part classifies the page. Each entry must be
  supported by its own part. The HTML guard bounds depth, nodes and attributes before Cheerio and refuses
  double-escaped scripts. A complete or permanently capped read with fewer than four verified
  entries skips provider work and is classified as a non-list.
  An incomplete read keeps its entries and leaves the article count unknown. Text and per-part entry
  caps use the regular 30-day page interval. A failed later part or an exhausted budget retries the
  page in a day.
- `web-match.ts` and `AwardMatcherService`: web-only options resolve a series directly to its first volume,
  preferring titles backed by the most distinct providers and excluding collections. If the article's
  series yields no first volume, matching tries the accepted book's provider series. It can keep a
  verified exact title when volume one is unavailable, including authorless and author-typo matches,
  or a named-author series title with a subtitle and no later volume number. Series aliases require
  the full series name and a citation that names the series or one of its volumes. Title typo matching
  excludes short words, number and volume markers, and singular/plural variants. Awards and Reddit
  retain their original matching rules. An authorless title with a series on both sides also
  requires one normalized series name to contain the other as whole words.
- `discover-ai.client.ts`: every Discover AI call. The admin picks which jobs Ollama gets (review summaries,
  web lists, reader threads, feel) and its time limit. An Ollama that is off, slow or answers badly hands the job
  to the Fast model in AI settings; one that is off or slow then rests an hour. A summary a reader asked for skips
  Ollama. Feel and reader threads are off for Ollama by default: in tests an 8B model misplaced tone and made up
  authors. Feel, threads and web lists share the "Background AI calls a day" setting on the AI page
  (`serverCallsPerDay` on `discover-opinions`, default 2,000, 50 to 20,000; field `DiscoverAiCallsField.vue`,
  upstream hooks `packages/types/src/ai.ts`, `ai-admin.dto.ts`, `AiFeatureRow.vue` and `en.json`);
  background review summaries have their own 100. Feel and
  threads each rest an hour after the Fast model is down or refuses its key.
  The settings are edited on Settings > Fork settings > Discovery, a fork page
  (`client/src/features/recommendations/settings/DiscoveryEngineSettings.vue`) that the upstream `/settings/discovery`
  route redirects to instead of rendering `settings/DiscoverySettings.vue`. It has all of upstream's settings too, so
  check that file for new ones on a sync, and carry them into the fork page at each merge because the upstream page is
  not reachable. The web list and Ollama settings also need `ManageAppSettings`. Upstream's file and test stay
  untouched. Upstream's `settings-nav.ts` entry is hidden, and its keywords for the page moved into the fork entry.
  While the Discovery switch is off, the day stops at 300 calls at most.
- `web-lists.service.ts`: the schedule, a cache lease for one run at a time, and page memory.
  Unreadable pages and their redirect targets wait 30 days. Other failures wait one day and refusals
  wait 90 days. Each run first retries up to 40 due entries, then rereads up to eight old web lists
  with no article data, oldest first. Rereads keep the list ID and lane and report the list without a
  search query. Two consecutive model failures stop rereads and searches. Retry and reread phases
  log their outcomes and report counts, including retries that lose a concurrent update.
  A failed lookup or a definitive miss on reread preserves an existing match for that entry.
  Provider failures and deferred lookups wait one day. Definitive entry misses wait seven days,
  doubling to 30. A fully read page with a failed lookup waits one day before rereading.
  Fully read pages with too few matches and no lookup failures use the usual 30-day interval. Partial settings
  skip undefined fields. The latest report records query kind and lane without book query text, and
  status omits legacy reports.

- `collider.ts`: Collider (collider.com) as a source of its own, off until an admin turns on `collider` in the web lists
  settings. It needs web lists on, with a search server and a list model, as it is a step of the same run. Each run reads the
  newest page of `https://collider.com/tag/books/`, then one older page of the first ten, and up to eight unread articles
  whose headline counts out 4 to 60 books. Articles go through the same page fetcher, model and matching as any web page.
  Only titles, authors, order and the link are kept. The general search never reads collider.com.
  It runs after the searches and on its own, so its trouble never delays them. An article that fails is tried up to three
  runs; a temporary failure does not use up a try, and a 429 holds Collider for its Retry-After, else 23 hours. Its date is when it came out, not when it was last edited. With the switch off, collider.com is not read at all.
  Three runs in a row that Collider refuses (robots.txt, a challenge, 401/402/403/407/451) leave it alone, shown as
  `colliderBlocked` in the status, until an admin turns it off and on. An outage, a 429 or a 503 does not count.
- **Web articles that wait.** A site that answers 429, or 503 with a Retry-After, is not asked for any page until then, a day
  without a time (`web-lists` / `wait` / `hosts`, Collider included). A page that could not be read for a temporary reason is kept
  in `web-lists` / `retry` / `00` to `ff` by the hash of its address, with no limit on how many wait. Each run reads three due
  ones before its searches, longest waiting first, and more in the turns new results leave. From the third failure it is asked
  weekly. It ends when read, refused, gone (404, 410), after three other 4xx answers, or after 90 days of failures alone
  (`discover.web_lists_gave_up`). Waiting logs as `discover.web_lists_later`.
- Collider's lists stay in `discover_lists` as source `web`, told apart by their URL (`isColliderUrl`), so they need no new
  column. Unlike other web lists they are also in Lists and awards, as browse source `collider` that readers can turn
  off, in the Critics group: the newest 40 of the last 120 days there, the newest 12 in Latest and the reader's picks.
  `GET /recommendations/browse` adds them only for `collider=1` (server feature `discover-collider`), as older apps drop
  rows of a source they do not know and would show empty pages. For the "named by
  several lists" counts all Collider lists together are one.

Settings, run state and page memory live in the `web-lists` cache kind, which is kept. Lists are stored in
`discover_lists` as `"<site>: <page title>"`. The nullable `web_article` column, installed by the fork
bootstrap, stores entry order, retry state and the article's count. `books` and `details` carry matched
books only, so ranking, recommendations, mentions and background queues use the same inputs as before.
The full Latest list and its saved copy interleave article-only cards with provider matches, apply reader
visibility, and show the count only when fewer books are displayed. A numbered count uses a contiguous
sequence of distinct article entries with title evidence, from headings or from article lines
including paragraphs, list items and standalone number spans. The title must be on the number's
line or the next line. Several entries that resolve to the same book
count once. The taste caption reports matches in article order. Article-only cards use the existing
free-text Request flow for readers with request access. In grid and list view they share
`DiscoverRequestButton.vue` with matched books, including the pending spinner and requested state.
Latest, full and saved web list cards carry an optional `articleTotal` with the entries the reader can
see after dismissals and content limits. Latest checks article visibility in one batch across the
feed. Saved lists check each batch of snapshots together. The Discover preview shows matched books
and uses the article total for "Show all"; the API's `total` continues to count provider matches.
A reread drops a saved book only when the whole article was read, no lookup failed and none that was due was skipped for
time. Otherwise an older or already unfinished list is marked `web_article.unfinished` and taken up again daily, then every 30 days from the third
try. An unread robots.txt is a failure retried in a day (cached for an hour), not a refusal, and a redirect's landing address goes through the covered-site check. A later volume an article names is kept on the
entry (`volume`) while the list stores the series' first book; `latest/named-volume.ts` shows it to readers who have
read that book, without changing shared rows, ranking or matched counts. Books matched late are dated from `seenAt`.
The list repository excludes `web:` rows below four matched books from ordinary reads, including
community votes and background enrichment. Retry and reread work can still access those rows.
`ListStoreRepository.webLists` serves the 40 newest eligible rows from the last 120 days, and `DiscoverBrowseService.latestRows`
adds them only to Latest rows, never to For you or Lists and awards (Collider's are the exception). `latestDraft` names the card by the site and
links its page. Routes: `GET /recommendations/web-lists/settings`, `PUT /recommendations/web-lists/settings`,
`GET /recommendations/web-lists/status` and `POST /recommendations/web-lists/run`, all in `uncovered-routes.fork.json`.

Latest also offers one `web:consensus` card, "From around the web". It groups reader-visible
recommendations by work key, requires two distinct hosts per work, and orders by site count and
then lane fit. The card links up to ten contributing HTTPS sites when at least two have HTTPS
pages. Latest reads the current bounded set of web lists and includes consensus counts and links
in its ranking fingerprint, so a changed source can refresh the same card ID. The shared Latest
card parameter accepts `web:` IDs for opening, saving and unsaving. The web taste line gives the
number of linked sites when available. Live cards and reopened snapshots omit the anchor book
reason. A reader can reopen their saved snapshot after the live consensus card disappears.

### Community tier lists

Admins with `ManageAppSettings` can replace the instance's tier-list data with
`POST /recommendations/tier-lists/import`. It reads `inkdrake-tierlists.csv` and
`inkdrake-series.csv` from `TIER_LISTS_PATH`, or accepts two multipart file fields
named `tierlists` and `series`. The files come from the admin. The importer never
fetches them. `GET /recommendations/tier-lists/status` reports whether a directory
source is available or an upload is active, along with counts and the last import
timestamp. Builds use a directory import while both files are present. An upload
can be used without a directory.

The tier-list CSV allows up to 5,000 rows and 5,000 columns. The series CSV
allows up to 100,000 rows and 10 columns. Row and column limits include headers.
Both files have a 20 MiB size limit and a 300-character cell limit. The tier CSV must yield
at least one list with five or more ratings. Both files validate before replacement. A successful
replacement marks waiting personal builds due.

The Discover bootstrap owns `discover_tier_series`, `discover_tier_ratings` and
`discover_tier_import`. Each replacement commits its series, anonymous letter
ratings and import marker together. Only series named in tier-list columns are
stored. Reader row labels and ignored statuses are discarded. Lists with
identical retained ratings count once. The versioned
in-memory snapshot holds per-series counts and shrunken standardized means.
Discover matches its existing taste pool by title and author and checks the
reader's accessible library for owned titles and series aliases. Tier exclusions
also match owned and taste-pool series by normalized full or parent name, with
a matching author. The exclusion index ignores bracketed edition suffixes and
leading "The". It takes the parent name before a colon, a spaced hyphen, `, Era`
or `, Book`, and drops a trailing Saga, Series, Trilogy, Cycle or Chronicles from
that parent. Profile and anchor matching still use exact identity keys.
Tier evidence contributes one similarity vote entry for the resolved first book in
For you. Its weight is capped at an ordinary first-position vote from a unit-weight
seed (1). It scales by the share of 15 agreeing readers who rated the suggestion
S or A and by the share of a 0.2 score advantage over the series baseline. Each
factor caps at 1. A tier-list reason requires three agreeing readers who rated the
candidate and both named anchor series S or A. The same visibility check used for
other Discover reasons applies to the two anchors. `server/src/scripts/tier-top.ts`
prints the scores from a replay, E2E or test database.

## Web Serials overlay

Web Serials checks the target library before the engine fetch and again before streaming into app-data staging.
It leases the Dock paths while moving, filing and discarding the staged file. Library placement uses the Dock finalizer and its destination guard.
The preview and default destination pickers mark read-only libraries as disabled. The preview automatically selects only writable libraries.

The fork carries a Web Serials overlay: manga and web-novel engines fetch serials chapter by chapter
and import them as CBZ or EPUB volumes. **Owned (fork-only) code - never conflicts:**
`server/src/modules/web-serials/` (engines, lookup, schema bootstrap in `web-serials-schema.ts`),
`client/src/features/web-serials/` and `packages/types/src/web-serials.ts`. Its upstream footprint is
the module registration in `app.module.ts`, the notification group-key upsert and the notification
enum members (see the conflict table).

- **Editor access.** Creating a download needs editor access to its library, as upstream's uploads do. Its books are
  filed for its owner, so retry, resume and move check the owner's access, whoever asks. A job outlives the request
  that started it, so `assertOwnerMayFile` asks again before each unit is fetched and before it is filed. When access
  is gone the job fails at once with a clear message and its units stay pending for a retry. Choosing the default library
  in settings needs view access only, because print requests use it too. Print requests go through
  book requests and need only to see the library.
- **Per-user quota lock.** `WebSerialsRepository.withUserJobQuota` takes a transaction-scoped advisory
  lock per user, runs the write, then recounts and rolls back when the user is over the limit, so two
  concurrent creates or resumes cannot both pass the check. Resume passes `countActiveJobs` as the
  counter.
- **Scoped move-to-top.** `moveJobToTop` reorders globally for superusers and `ManageAppSettings`
  holders and only among the owner's own queued jobs otherwise. The job response carries
  `canMoveToTop` from the same scope, so the client never offers a move that would change nothing.
- **Chapter units (since the v3.10.0 merge).** `WebSerialsSeriesUnitService.markChapter` runs after
  chapter filing and when the job runner recovers a duplicate after filing. Duplicate recovery only
  marks a null unit and skips the mark if the book has a ledger key outside the item being recovered.
  The transaction locks `book_metadata` first, as upstream's scalar edit path does, then reads memberships
  and calls `replaceForBook`. Upstream's series-only edit takes `book_series` first. Chapter marking retries
  the whole transaction up to three attempts with a short backoff. It sets `unit: 'chapter'` on the
  matching series so upstream's series page, gaps and Up Next keep chapters apart from volumes.
  The boot backfill marks null primary units on already-filed EPUB chapters in keyset batches of 200.
  Fork bootstrap SQL adds the done timestamp in `web_serial_settings`. Later boots skip the scan
  after it completes. When chapter marking exhausts its retries, it clears the flag so the backfill
  can run again. A failed clear is retried at the start of the next chapter mark in the running process.
  Backfill writes bump `books.updated_at` once per marked book for Kobo. CBZ backfill and scan-time
  classification stay with upstream's library path rules.

**Plugin removal:** unregister `WebSerialsModule` in `app.module.ts`; its tables stay in place, unused.

## Batch request overlay

Batch imports inherit the request importer's read-only destination check and placement leases. Interrupted-unit cleanup also leases its exact Dock paths before unlinking.

The fork-owned batch import and Library Dock filing code lives in
`server/src/modules/book-request/batch/`. The batch bootstrap SQL in
`book-request-batch-schema.ts` extends the unit status CHECK with `discarded`. A Dock discard is
terminal for the unit and `resetUnitsForRetry` only resets failed units. A resumed import must claim
the unit before reserving a new Dock destination. Dock discards are serialized per request and settle
the unit and any all-discarded cancellation in the same transaction. The list and detail card show
the same outcome. Print download history keeps discarded units in the original selection, and an
unowned volume can be requested again once a discard leaves it without another active download.

Since upstream `f92281164`, `batch-unit-filing.service.ts` files a unit whose request carries no folder
into the medium's default folder (`RequestAutomationSettingsService.defaultFolderIn`) before falling
back to the library's first folder, as upstream's request import does. Units resolve that default by
their own medium: an audiobook unit of a mixed batch takes the audiobook folder, every other unit the
request's medium.

## Late completion sweep overlay

Upstream's poll only asks a client about live attempts, and failing an attempt leaves its torrent in
the client. A transfer the poll gave up on (a qBittorrent `error` or `missingFiles` state, a tracker
rejection, the 12-hour stall watchdog) that then resumed and finished was never seen again, and its
release counted as already tried, so no retry grabbed it.

`fulfillment/late-completion-sweep.service.ts` runs every ten minutes. It reads up to 100 attempts
grabbed in the last seven days with a client and a client key, no `failureCode` (so nothing a person
removed or discarded), no `completedAt`, no Book Dock row and progress below 100 (so never an attempt
the poll saw finish, an import that failed on its own, or a cloud download that failed while
staging), whose request is still `failed`. The window runs from `grabbedAt`, which a revive does not
move, so an attempt is a candidate for seven days at most. Stage-capable clients (TorBox) are skipped:
they report a download finished before BookOrbit fetches it and keep reporting it after a fetch
failed. It asks each other client once for their status and, for each one the client reports
`completed`, `reviveFailedAttempt` moves the request and the attempt back to `downloading` in one
transaction. The upstream poll then sees it completed and imports it as usual. The revive is
conditional on both rows still being `failed` and rolls back on a unique violation, so a request that
was re-grabbed, cancelled or deduplicated in the meantime is left alone. One attempt per request is
revived. The queries live in `book-request-download-fork.repository.ts`.

Not covered: upstream's retry runs on every failure, so when it grabs another release the request is
no longer `failed` and a late finish of the first torrent is not picked up.

## Story guide content route for Absorb

`GET /api/v1/story-guide-content/files/:fileId` serves story guide content to Absorb with a login
token. Absorb cannot attest, so this route skips App Attest and still refuses API keys. It calls
`StoryGuidesService.content` for book access checks, format selection and reader fixes.

The route sends the body and ETag returned by `StoryGuidesService.content` as is, including any
chronicle stored in the guide. It passes `If-None-Match` through and sends a bodyless 304 when the
service reports a match.

`GET /api/v1/story-guide-content/files/:fileId/recap?stop=0|1` uses the current user's saved EPUB
progress to return visible summaries and, by default, a reading-help recap. It reads chapter text
through the exported `EpubDomService` and sends one passage ending at the saved position to
`ReadingHelpService.answer`. Reading-help availability and provider failures are reported in
`stop` so the visible summaries can still be served. Absorb sends `stop=0` to skip the answer
when it already has one for the saved position. The recap route is throttled to 60 requests a
minute, like upstream's mobile reading-help route. A current-chapter summary is shown only when every
copy of its quote lies before the saved position, and the position's chapter title is the nearest
titled section at or before it.

**Owned (fork-only) files:** `server/src/modules/fork-story-guide/`.

**Plugin removal:** unregister `ForkStoryGuideModule` in `app.module.ts` (one import and one entry).

## Web Story Guide tab overlay

The book detail page offers Story Guide after Chapters whenever the server offers story guides
(`story-guides` supported and served or building), whatever the book's files. When the
tab is hidden a `?tab=story-guide` link falls back to Details. A book without an EPUB, KEPUB,
MOBI, AZW3 or AZW content file gets `StoryGuideTabUnavailable.vue` instead of the guide: the not-built
panel's look without buttons, and no status, guide or recap request. `storyGuideUnavailable` picks the
first reason that applies: audio only, any comic archive, other formats (named in the text), or no
content files. `StoryGuideTab.vue` chooses between that panel and `StoryGuideTabContent.vue`. Reading a guide needs no permission; building, Update and the
actions menu stay behind `library_generate_story_guide`. The tab uses the card's status API for
source-file selection, build status and Update (people without the build permission get a single
status read instead of the card's polling). The tab no longer renders upstream's `StoryGuideCard`:
`StoryGuideTabState.vue` draws not built, building, queued, paused and failed jobs itself (a centered
panel without a guide, a slim bar above it with one) from the same `useStoryGuideStatus` presentation,
`perform` and `StoryGuideConfirmDialog` confirmations, and the tab's menu keeps the guide's own
actions while job controls sit on the bar. Copy offers and pending imports use the upstream
presentation at the top of the tab. Restore, Export and Import use the existing tab menu and
upstream file dialogs. Build stats follow the basis artifact when the displayed guide is a copy.
The fork-owned `StoryGuideTabActions.spec.ts` covers the sharing actions with typed mocks.
The Timeline merges chronicle notes that repeat one
event per entity (same quote anchor, or the same text after whitespace collapse, within a chapter)
into one item carrying every entity's chip. It loads format 1 from the existing
fork content route and asks the recap route for a quote cut with `stop=0` before requesting a
Reading help recap with `stop=1`. Revalidation on book progress events keeps the rendered cut
until the new one arrives, including when a re-read moves the position backward; a backward move
drops the recap's stop label, and an older recap says where it was written. The stop text is kept only
on a strictly later percentage or the same CFI at the same percentage. An event that arrives while the
cut or a recap loads is held and applied once they settle, and a newer event aborts an older read. While a job runs the tab
lists five steps (Reading the book, Finding names, Checking who's who, Writing descriptions, Finishing up)
from the job's phase, with minutes left once Writing descriptions can estimate it. Previously (with an "All
chapters" button) and the Timeline page their chapters 10, 20 or 50 at a time, or all of them, newest
or oldest first. Both lists share one order and page size per browser, newest first and 10 by default,
so a choice holds across sections; only the reader's own choice of All renders more than 50 chapters. The pager names the first and last chapter on the page. Ties show the chronicle's pair note for the two names,
else the quote, both inside the cut. The constellation draws at most 120 links, strongest first.

The constellation pans and zooms: drag to move, pinch, Ctrl or Cmd with the wheel, or the zoom buttons
(steps of 1.25, up to 6x, disabled at the limits), and a button for the whole map that also clears a pick. Selecting a star, by
pointer or keyboard, fans its ties out on a ring around it, places up to eight stars one tie further just
outside the ring with faint lines and a little dimmer, pushes the lit stars apart, dims the rest and
zooms to fit them (at most 4x), all over 380 ms; Escape, Clear or a click on empty map goes back, and a
page turn keeps the reader's zoom and, while its star is still on the map, the pick, panning along when its spot
moves. Hidden Often together lines do not light or move stars. Names keep their size in screen pixels at any zoom and
map width; lines keep theirs at any zoom but thin on a narrow map, to no less than half; stars grow only a little as
the map zooms. At 1x a swipe on the map scrolls the page, and once zoomed it pans the map;
names are drawn in rank order, the pick's web first, and one that would overlap a drawn name is left
out, as is one the view's edge would cut. The selected star's card sits beside the map on a wide
layout and under it on a narrow one, at full length, and Often together leaves the legend
when the guide has no links. This follows Absorb's Constellations map; the layout math is in
`constellation-focus.ts`, name placement in `constellation-labels.ts`, and the camera, animation and
gestures in `useConstellationView.ts`.

A bar under the position card holds the tab's tools, like the library and Watchlist bars: one search
box, the People / Places / Terms kinds with counts, the shared order and page size (shown only where a
list pages chapters: Story so far, Timeline and search results), and the guide's actions menu, which
moved off the position card. From two letters, outside Characters, the search replaces the section with
results at the cut: matching names first (six shown, the rest one click away in Characters), then
Timeline notes that say the words or tag a matching name, paged like the Timeline, then chapter
summaries that say them, all highlighted. The section list counts matches while a search is on. On
Characters the box filters the cards in place and the kinds act as one switch, as the old in-section
pills did; elsewhere the kinds toggle independently and hide the chips of a kind that is off.

The section list calls the names section Concepts when the guide's `mode` is nonfiction, and Characters
otherwise, including guides built before the mode was recorded.

Characters, places and terms use the visible chronicle to rank at the reader's cut. Two or more
visible rows covering at least a quarter of the distinct visible chapter rows rank Main. Zero or one
row ranks Mentioned when the cut has any rows, and other entries rank Supporting. With no visible rows,
all entries rank Supporting. Within a rank, row count and then visible tie count determine priority.
The constellation uses this ranking for its 80 stars and their sizes.

A character's sheet says "Last seen in Chapter N" in place of Now once the reader is 10 or more
chapters past the character's latest visible chronicle row, own or merged join, matching Absorb. The
reader's chapter comes from the chronicle unit holding the cut, else the section title at the cut; with
no chapter number on either side the sheet keeps Now.
An entry's sheet leads with a card ("Who they are" for characters and groups, "What it is" for the
rest) holding the newest visible description only; earlier descriptions are not listed.
A Plus guide's entry carries a dated `card` (its own, else a merged join's). `lib/story-guide-card.ts`
cuts it at the reader's spot: a version or fact shows once its anchor is visible and leaves the main
list at its `until`. The card's newest intro (after the newest identity line for full fiction
characters) replaces the description, and its role follows it; an intro whose `until` has passed gives
way to the newest earlier open version. With none left the card shows "Nothing written about them
yet"; only a card with no intro section at all falls back to the entry's newest description. `StoryGuideProfileCard.vue` sits between that card and the tabs: fact sections newest
first, every section as plain bullets (Abilities inside a bordered box, a named ability's detail shown
on tap; Bonds and member names open their entries), six shown then "Show all"; earlier-strand facts
carry their stage label. Ended facts simply drop out. A named fact's "name: detail" comes from the
`profile.namedFact` string. Opened abilities are keyed by fact text and `from` anchor, so they stay
open when newer facts arrive; fold, Show all and opened-line state live in
`composables/useProfileCardState.ts`. Now is the primary highlight at the bottom of "Who they are"
(`border-s-2 border-primary bg-primary/10`, a `text-primary` "Now · chapter" label) with up to three
newest events from the card's last four appearance units, then "N more in the timeline"; Last seen
hides it. The sheet re-measures the Timeline when the profile card changes size. Every section folds from its header, and the folded set is kept in local storage
(`bookorbit:story-guide-folded-sections`). Brief cards show only the intro and role.
Below it, Timeline and Ties are tabs (Ties also holds "Often with"). The Timeline is a node list of
the entry's chronicle notes from the first one to the reader's chapter. Collapsed, it fills the sheet
from where it starts to the bottom of the screen (at least 240px), renders at most 40 notes, and ends
in one "Display all" node that shows every note; there is no second expand or collapse. A list
within 96px of fitting shows whole. Each chapter's title sits in bold above its notes. A search over
notes and chapter titles and an order flip cover every note. Rows are built in reading order for both
orders, so keyboard and screen-reader order match the screen.
The Ties tab drops a tie once its `until` is visible (`visibleConnections`), so a superseded
relationship leaves at the passage that replaces it. The payload types follow the Plus server:
`ForkStoryGuideCard` and the entity and join rows gain `narratorStandIn`, `ForkStoryGuideTie` gains an
open `type`, `reverseLabel` and `strands`, and a guise's `of[]` rows gain `strand`.

The recap uses the current user's EPUB CFI on the guide's own source file (progress on another file of
the book does not move the cut) and returns the spine index and original quotes whose
last whitespace-collapsed match ends before or at the saved offset. The tab applies this to
names, profiles, joins, summaries, chronicle notes, ties and co-mentions. Chapter titles remain
visible at every position. Spine sections are grouped into chapters: a titled section starts a
chapter, untitled sections join the one before, and untitled sections before the first title form
an "Opening" group. Every label uses the chapter title, never a spine number; recap `previously`
rows carry their spine index `s` so the tab can group them. Upstream format 1 guides work with
their available fields.

**Peek links.** A place in a fact's info box (the Caused by place, First mentioned and each Mentioned
again line) becomes a link when the server can open it; a bare "Book 2", a count and anything the server
cannot map stay plain text. Opening the box posts its places (at most 12) to
`POST /story-guide-content/files/:fileId/peek` (`fork-story-guide/peek/`), where `fileId` is the guide's
source file. The guide's own book sends no `book`; another book sends its series position, and the
server finds that book through the guide's series lineage (`fork_story_guide_series_state.lineage` to the
text key that built that position, then its content files, lowest book first). Every such file the user
may open is a candidate, and a place uses the first one whose spine section loads and maps, so a missing
copy falls through to the next. A place lands where its origin's optional `open` anchor points; without
one it sends only `s` and opens at the start of that section. The origin's `at` is the unit's end (the
reader's spoiler cut) and its quote is never sent, since it would land past the passage. Assembly sets
`open` only on causes in the book being built: their origin is the event's chapter and `open` its verified
quote. Carried causes, First mentioned and Mentioned again open at the chapter start. The browser caches
found places only, so a place without a target, or a failed read, is asked again on the next opening.
The link opens the reader with `mode=peek` and the target `cfi`, plus `from=story-guide`, `guide` (the
guide page's book), `place` (the label) and `precision`, so the reader's `StoryGuidePeekNotice.vue` can
say "Peeking at Book 1, chapter 23 from the story guide. Your reading position is unchanged.", or "the
start of Book 1, chapter 23" for a `chapter` landing, with Back to guide and a dismiss button. Back to
guide calls `router.back()` when the previous history entry is that guide tab, and pushes it otherwise.
The info button's label names its fact, and coarse pointers get a larger hit area. Upstream's Peek badge
and Start reading stay; starting to read drops `mode` and the notice with it.

The mapping relies on the guide anchor's `s` being the reader's spine index, the same assumption the
recap cut makes in the other direction (`chapterIndexFromSpineStep` on the reader CFI, compared with
anchor `s`): the guide text comes from foliate's `book.sections` (one per spine itemref, in order) and
the reader's CFIs use the same sections. The server loads that spine document with `EpubDomService`,
finds the anchor's quote with `ChapterTextIndex.searchNormalized` (whitespace tolerant; the raw offset
`o`, counted like `rawSectionText`, picks between repeats) and turns it into a CFI with
`collapsedPointToCfi`. A section-end anchor or a quote that cannot be found opens at the section's first
text (`precision: chapter`). Only EPUB files map; KEPUB, MOBI and AZW3 files, and books outside the
user's libraries, show plain text. KEPUB is left out on purpose: the converter strips the Kobo span
wrappers (`canonicalKepub` in `EpubDomService`), so its CFIs would point at the wrong nodes in the
reader. Real KEPUB mapping is deferred; no link beats a wrong link. An OPF whose spine names a missing manifest item would shift the
converter's indexes against foliate's; that is the same limit the recap has.

Where a profile line was read (a line's `origin`) shows as the same info button as a fact's, never as
inline "(Book 1, ch. 3)" text. Names of other entries in guide text link to their sheet
(`lib/story-guide-mentions.ts`, `StoryGuideMentionText.vue`, wired by `composables/useMentionLinks.ts`):
whole words, case for case except a lowered leading "The", longest name first, first mention per paragraph,
never the entry itself, and a name two entries share stays plain. The matcher knows only the entries
visible at the cut, so a link cannot spoil a name. Long "Also known as" lists fold to four names
(`lib/entity-names.ts`); a search shows them all in the list card.

**Reader panel.** In the EPUB reader, the knowledge drawer opens the Story Guide instead of Book
Knowledge when the book has a built guide. The fork-owned host
`client/src/features/book-knowledge/components/KnowledgeReaderHost.vue` calls
`composables/useReaderStoryGuide.ts` (status on mount; opening saves progress, then loads the guide and
its cut from the guide's source file; a status that lands while the drawer is open loads it then) and renders `components/StoryGuideReaderPanel.vue` while the guide
is available, even before it loads, else the Book Knowledge panel; the drawer is offered for an EPUB with a
guide even when Book Knowledge is off. Retry reloads the guide. The panel lists People, Places and Terms at
the cut with a name search, paged by `composables/usePagedEntities.ts` (shared with
`StoryGuideCharacters.vue`), and opens an entry as `components/StoryGuideEntityDetail.vue` (the sheet's
body, shared with `StoryGuideEntitySheet.vue`, whose header facts are `components/StoryGuideEntityMeta.vue`)
with Back through opened entries. The panel provides the peek context with the guide's series position
and a place opener (`provideStoryGuidePlaceOpener` in `composables/useStoryGuidePeek.ts`);
`StoryGuideFactPlace.vue` asks the opener first on a plain click, so a place in the open file jumps in
place through the host's Return / Continue visit, and any other place keeps its peek link. The header
tooltip stays "Book Knowledge" because `ReaderHeader.vue` is upstream's. The cut follows the guide file's
saved position, so reading another EPUB of the same book shows the guide as of that file's last saved place.
The drawer uses the shared `client/src/composables/useModal.ts` for its focus trap, Escape and focus
restore; opening an entry focuses Back, Back to the list refocuses the opened card, and a refresh over a
shown cut shows a small Updating spinner in the header.

**Owned (fork-only) files:** `client/src/features/story-guide-tab/`,
`packages/types/src/fork-story-recap.ts` and `packages/types/src/fork-story-guide-peek.ts`.
The Settings > Fork settings > Story guide page is `story-guide-tab/components/StoryGuidePipelineSettings.vue`,
a route of its own in `client/src/router/fork-routes.ts`. The cut extends the existing
`server/src/modules/fork-story-guide/` recap route. The hooks above register the web surface.
Disabling the page's availability provider falls back to Details, preserving the original card.

## Story guide build stats overlay

The Story Guide tab footer shows, under "Built ... with ...", what the whole book took to build: model
time for everyone, and dollars for managers (the same `canManage && seesCost` gate upstream uses for a
job's `spentCost`). A partly estimated time reads "~43 min" with a tooltip; the cost is exact and never
gets "~". Guides published before this change have no stored row and show only the built line.

**Owned (fork-only) files.** `server/src/modules/fork-story-guide/build-stats/` (pure computation,
service, repository, `pgTable`, bootstrap SQL and its bootstrap service, tests);
`packages/types/src/fork-story-guide-build.ts`; `client/src/features/story-guide-tab/components/StoryGuideBuildStats.vue`
and `lib/story-guide-build-stats.ts`. `SelectedStoryGuideFeature` declares and implements the two optional
hooks (`AiFeature.published`, `StoryGuideFeature.buildStats`) and takes the service from
`storyGuideSelectionProviders`; `StoryGuideSelectionModule` provides the repository and the bootstrap.

**Why at publish time.** A later job for the same book, even a cancelled or failed one, re-stamps every
cached `ai_job_steps` row it reuses to itself, and `ai_step_timings` keeps only five runs per step and model.
Reading the numbers from `artifact.job_id` later would undercount the stored guide. So the worker's
`published` hook runs once, after `complete` and after the job's step timings are learned, and the result is
stored in `fork_story_guide_build_stats` keyed by `job_id` (FK to `ai_jobs`, `ON DELETE CASCADE`) with the
artifact's `sha256`. The status reads the row for `artifact.jobId` and uses it only when the sha matches.
Nothing is backfilled.

**Computation.** Cost: the sum of `cost_micros` over the job's `ai_job_steps` rows for the feature and
subject; null only when no row is priced. Time: the sum of the job's `ai_step_timings.duration_ms`. Units
on a model step (rows with a model) beyond the units the job timed were reused: each is priced at the learned
per-lane `msPerUnit` for that step and the job's slot model, divided by the lanes of the step's newest kept
run (1 without one), and marks the total estimated. A reused step without a learned rate counts 0 and still
marks it estimated. Code-only steps have no model rows and are ignored. Logs use `[story_guide.build_stats]`;
a failure never fails the job or the status.

**Schema.** Bootstrap SQL only (`story-guide-build-stats-schema.ts`, applied in `onModuleInit` by
`StoryGuideBuildStatsSchemaBootstrapService`), never a Drizzle migration. Upstream ignores the table.

**Removal.** Delete the two hook lines in `ai-job-worker.service.ts` and `story-guides.service.ts`, the
`build-stats/` folder, its providers in `story-guide-selection.module.ts`, the `stats` argument and the two
hook methods in `selected-story-guide-feature.ts`, the types file and its re-export, the footer component
and the `buildStats` locale keys. Drop `fork_story_guide_build_stats` if discarding the data.

## Storyteller read-along overlay (removed 2026-10-28, upstream v3.6.0 merge)

The fork used to carry a fourth overlay that drove an external Storyteller server to build read-along
EPUB3s and imported each one as a separate book attached to an edition link as its read-along member.
Upstream v3.6.0 ships in-app read-aloud generation (`workers/read-aloud`, STAlign + QuartzNet, which
publishes `<book>.readaloud.epub` into the book's own folder; see [`docs/READ_ALOUD.md`](docs/READ_ALOUD.md)),
so the overlay was deleted in that merge rather than carried.

Removed: `server/src/modules/storyteller/`, `client/src/features/storyteller/`,
`packages/types/src/storyteller.ts`, `docs/STORYTELLER_READ_ALONG.md`, `common/utils/path-prefix-mapping.utils.ts`,
the `STORYTELLER_*` env vars, the settings tab, route and nav entry, the read-along build UI in the
Position sync panel, the `READ_ALONG_OUTPUT_SOURCE` seam in `edition-link/` and the
`READ_ALONG_PROVENANCE_SOURCE` seam in `book/` (and the Storyteller file-name chapter matching it enabled),
and the notification `meta.locked` / progress / cancel-build support that only builds used.

Removed later, with edition links on 2026-10-29/30: the edition link's read-along member and the
manual read-along attach route (`GET/POST/DELETE /edition-links/*` are gone), `read-along-chapter-mapping.ts`,
and `mp4-faststart.ts` (the Storyteller-format moov-after-mdat rewrite). EPUB media is still streamed
with Range/ETag through `epub-media-stream.service.ts` / `epub-zip-range.ts`, unchanged. The
`storyteller_settings`, `storyteller_read_along_builds`, `book_edition_links` and
`book_edition_read_along_offsets` tables stay in the database unused; nothing reads them.

## Read-along narration player overlay (fifth permanent feature)

The fork carries a **fifth** overlay: the player for EPUB3 media-overlay narration (read-along books:
upstream's read-aloud output or Storyteller-built EPUBs). Upstream shows `MediaOverlayMiniPlayer`, a 480px bar at the bottom of the
reader that covers the text. On reader pages the fork shows a small **pill** instead (play/pause and an
"open controls" button) that expands into a **full player** (cover, title, chapter dropdown, speed,
previous/next sentence, sleep timer with an end-of-chapter option). When the reader has moved away from
the narrated sentence, "Back to narration" and "Narrate from here" chips sit beside the pill. A
"Listen with narration" chip above the reader footer starts narration. Narration itself still runs
through upstream's `useMediaOverlay.ts`; the sleep-timer carry-over across restarts is done with
watchers. Since the 2026-10-13 background-playback work the fork does edit that composable (one
playlist timeline, a resume snapshot, background playback: 435 semantic lines on 2026-10-30), so it is
now this overlay's largest upstream hunk and the first file to check on an upstream narration change. Outside the reader, narration uses
upstream's `MediaOverlayMiniPlayer.vue` unchanged, docked in the app shell. `useNowPlayingOwner.ts` keeps it to one bar at a time.

Since the v3.10.0 follow-ups, the start button and dock sit inside upstream's reader
content wrapper with `absolute` positioning. The start button registers the dock target, and
`MediaOverlayDock` teleports into it, so the controls centre on the text with a pinned sidebar.

**Owned (fork-only) code - never conflicts:** everything under
`client/src/features/reader/media-overlay/` that upstream does not ship:
`components/MediaOverlayDock.vue` (+ `.test.ts`), `components/MediaOverlayFullPlayer.vue`
(+ `.test.ts`), `components/MediaOverlayDetachedChips.vue`, `components/MediaOverlayStartButton.vue`
(+ `.test.ts`), `composables/useNarrationChapters.ts` (+ `.test.ts`),
`composables/useNarrationSleep.ts` (+ `.test.ts`), `composables/useNarrationReaderLayer.ts` and
`composables/useNarrationDockPosition.ts`; plus `useNowPlayingOwner.ts` and the slot clearance composable in
`client/src/features/audio-player/composables/`.

**Seams / hooks in shared files (keep minimal + generic):**

| Shared file      | Hook                                                                                                                                                                                                                       | Conflict cost     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `App.vue`        | import and render `MediaOverlayDock` in place of the floating `MediaOverlayMiniPlayer`                                                                                                                                     | 2 lines, trivial  |
| `ReaderView.vue` | `MediaOverlayStartButton` import and render, the `showNarrationStart` computed, `registerNarrationChapters` import and its registration wrapped in `onUnmounted`, `sectionHasMediaOverlay` in the `useFoliate` destructure | additive          |
| `useFoliate.ts`  | `sectionHasMediaOverlay` on the returned API + the `sections` field on the view's `book` type                                                                                                                              | 2 lines, additive |
| `en.json`        | `reader.narration.*` additions                                                                                                                                                                                             | additive, en-only |

**Plugin removal:** in `App.vue`, swap the `MediaOverlayDock` import and render back to
`MediaOverlayMiniPlayer`. In `ReaderView.vue`, drop the `MediaOverlayStartButton` import and render,
the `showNarrationStart` computed, the `registerNarrationChapters` import and the `onUnmounted`
registration, and `sectionHasMediaOverlay` from the `useFoliate` destructure. In `useFoliate.ts`, drop
`sectionHasMediaOverlay` and the `sections` type field. Then delete the fork-only files listed above.
The unused `reader.narration.*` keys in `en.json` can go too; nothing else reads them. Restore
`useMediaOverlay.ts` from upstream as well; upstream's bar then works as before.

## Edition sync overlay (read-aloud timing index)

The fork runs upstream's read-aloud worker as a scheduled background job and keeps only an audioless
**timing index** per book (`<stem>.bookorbit-timings`, a zip next to the book that the scanner files
under Extras). Ebook / audiobook / Kobo / KOReader / ABS position sync maps through it at sentence
level via upstream's own `AudiobookEbookProgressSyncService`, and Create read-aloud reuses it to
rebuild a full EPUB3 in seconds instead of re-analysing. Gated by the fork permission `edition_sync`
(user side) and `manage_app_settings` (schedule, run now, clear unused). Whisper (`reading-alignment`)
stays only as the fallback for books whose worker run failed.

Capture and deletion use upstream's path write lease for the timing index beside the EPUB.
Clearing unused indexes takes the lease before it deletes the row and the index file. When it cannot confirm the file is this book's index, it deletes only the row and takes no lease.
Queue eligibility excludes read-only libraries. The Editions header shows the read-only reason for
an enabled book with no timing index.

The optional rebuild protocol field `sourceEntries` lists `{ href, size, crc32, position }` for images
and fonts omitted from the index when their source EPUB path, size and CRC32 match. `position` is the
number of index entries (timing files excluded) that preceded the asset, so rebuild restores each one
from the source EPUB at its original place and the output matches a full run entry for entry. A
mismatch falls back to full alignment; an entry without `position` goes last. Provenance
remains version 1; older indexes without this field rebuild as before.

**Read along via index.** A book with a plain EPUB, an audiobook and a ready index, but no
read-along EPUB, reads along anyway: the reader's Listen plays the audiobook with each sentence
highlighted, as Absorb does. `EpubIndexNarrationService` builds a media overlay playlist from the
index (clips mapped through provenance onto the book's own audio files, ordered by provenance
order, sentences that run backwards dropped) and serves the audio under the virtual path
`bookorbit-audio/<fileId><ext>` through the normal EPUB file routes. Each sentence also gets its
place in the plain chapter, counted in non-whitespace characters of text and CDATA in `<body>`
outside script, style, svg and math, with a length and hash check; the client wraps it in
`data-bo-ra` spans only when both match, and foliate's CFIs look through those spans, so
positions, highlights and notes stay the plain EPUB's. The book page's Editions card shows the
dashed Read-aloud row with "Available via index". The index is read from a private temp copy,
since unzipper reopens the file per entry and an index replaced or cleared mid-read would
otherwise throw from an unhandled stream; book info reads only its provenance, through one open
handle, cached by path, mtime and size. Builds are cached (LRU, 8) by index, EPUB and audio paths,
and audio bytes are authorised from provenance without a build. The Editions row shows only while the plain EPUB the index was aligned to (`index.epubFileId`) is still one of the book's files. A saved
narration sentence is resumed only when this session's index narration placed it; otherwise the
saved CFI wins. If the playlist misses the reader's 10 s wait, Listen waits for it, reopens the
book in place and narrates; TTS only if it never comes. Narration progress for a plain EPUB is
placed through the index (`sourceBookFileId`), so background narration moves the text and
audiobook positions forward.

**Owned (fork-only) files - never conflict:** `server/src/modules/edition-sync/` (module, bootstrap
SQL, repository, services, controller, DTOs, including `edition-sync-fallback.service.ts`),
`workers/read-aloud/src/rebuild.ts`, `workers/read-aloud/src/rebuild-metadata.ts`,
`workers/read-aloud/src/rebuild-error.ts`,
`workers/read-aloud/src/audio-fingerprint.ts`, `workers/read-aloud/test/rebuild.test.mjs`,
`workers/read-aloud/test/fixtures/chapter-fingerprints.json`, `packages/types/src/edition-sync.ts`,
`client/src/features/edition-sync/` (including `composables/useTimingIndexReadAlong.ts`),
`server/src/modules/reader/epub/epub-index-narration.ts`, `epub-index-narration.service.ts` (+ tests),
`client/src/features/reader/media-overlay/lib/index-narration.ts` (+ test). Fork-owned files of
other features edited for this one (no upstream conflict): `client/src/features/reader/epub/foliate-loader.ts`
(+ test), `media-overlay/lib/media-overlay-playlist.ts` (+ test; `forgetMediaOverlayPlaylist`, failures
not cached), `media-overlay/lib/media-overlay-follow.ts`, `media-overlay/lib/headless-narration.ts`
(+ test; waits without the cap), `media-overlay/components/MediaOverlayStartButton.vue`,
`client/src/features/book/components/detail/details/EditionsReadAloudRow.vue` (+ spec). And three seam token files that live inside upstream folders:
`server/src/modules/read-aloud/read-aloud-hooks.ts`, `server/src/modules/book/overlay-source-provider.ts`,
`server/src/modules/position-converter/epub-dom-source-provider.ts` (each with a fork `*.test.ts`
beside it). Schema: `edition_sync_user_settings`, `edition_sync_book_overrides`,
`edition_sync_book_index`, `edition_sync_settings`, `edition_sync_runs`, created by
`EditionSyncSchemaBootstrapService` (idempotent SQL, `onModuleInit`), never Drizzle migrations.

**Seams / hooks in upstream files:**

| Upstream file                                                                           | Hook                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Conflict cost                                    |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `book_files` (database trigger)                                                         | Bootstrap-owned `edition_sync_book_files_changed` trigger depends on `book_id`, `role` (value `'content'`), `size_bytes`, `mtime`, `file_hash`, `absolute_path`.                                                                                                                                                                                                                                                                                                                                                                                                       | No upstream source edit; verify columns on merge |
| `read-aloud/read-aloud.module.ts`                                                       | `exports: [ReadAloudWorkerClientService, ReadAloudWorkspace, ReadAloudWorkerService]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 1 line                                           |
| `read-aloud/read-aloud-worker.service.ts`                                               | `@Optional() @Inject(READ_ALOUD_HOOKS) hooks = NO_READ_ALOUD_HOOKS` ctor arg; `adoptRunning` returns null when `hooks.ownsWorkerJob(jobId)`; `process()` passes the request through `hooks.prepareRequest`; `finish()` takes that request and calls `hooks.onOutputValidated` inside `publisher.withHeartbeat` after the `output_validated` activity                                                                                                                                                                                                                   | ~10 lines                                        |
| `read-aloud/read-aloud-lifecycle.service.ts`                                            | optional `READ_ALOUD_HOOKS` ctor arg; `removeOrphanFolders` adds `hooks.keepWorkFolders()` to the keep set                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 3 lines                                          |
| `book/audiobook-ebook-progress-sync.service.ts`                                         | optional `OVERLAY_SOURCE_RESOLVER` ctor arg; `selectOverlaySourceFile` is async, takes `(userId, bookId, ...)` and falls back to `overlaySource.resolveOverlaySource` when the book has no read-along EPUB; `resolveProgress` / `resolveEbookOverlayPosition` param types gain `userId`; `resolveProgress` keeps only EPUB targets (a resolved non-EPUB source is never written as progress); `timingIndexSourceFileId` + `isTimingIndex`, and `resolveOverlaySecondsFromEbookPosition` takes `timingIndexNarration` so a plain EPUB's index sentence places the audio | ~35 lines                                        |
| `position-converter/epub-dom.service.ts`                                                | optional `EPUB_DOM_SOURCE_RESOLVER` ctor arg; `getSpineEntry` asks `sources.resolveEpubDomSource` for a row that is not `epub`/`kepub` (`const [file]` became `const [row]` + one line)                                                                                                                                                                                                                                                                                                                                                                                | ~6 lines                                         |
| `app.module.ts`                                                                         | import + register `EditionSyncModule`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 2 lines, additive                                |
| `packages/types/src/permissions.ts`                                                     | `EditionSync = "edition_sync"` + label "Edition sync" (no `PERMISSION_REQUIRES` entry)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 2 lines, additive                                |
| `packages/types/src/index.ts`                                                           | `export * from "./edition-sync"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 1 line, additive                                 |
| `client/src/features/admin/lib/permission-presets.ts`                                   | `Permission.EditionSync` in the `readingIntegrations` group (not in `STANDARD_PRESET`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 1 line                                           |
| `workers/read-aloud/src/protocol.ts`                                                    | `ReadAloudWorkerRebuildRequest` accepted on submit; validation of the `rebuild` block (`validation.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                | ~15 lines                                        |
| `workers/read-aloud/src/jobs.ts`                                                        | job records carry the optional `rebuild` block and pass it to the runner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ~6 lines                                         |
| `workers/read-aloud/src/runner.ts`                                                      | when `job.rebuild` is set: plan `preparing_audio -> aligning -> validating`, `rebuildFromIndex` in place of alignment, `RebuildMismatchError` falls back to the full pipeline in the same job                                                                                                                                                                                                                                                                                                                                                                          | ~45 lines                                        |
| `workers/read-aloud/src/server.ts`                                                      | authenticated `/health` adds `rebuild: true`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1 line                                           |
| `workers/read-aloud/test/fixtures/fake-pipeline.mjs`, `test/server.test.mjs`            | fixture support for the rebuild stage; health assertion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | test only                                        |
| `client/src/features/book/components/detail/details/BookEditionsCard.vue`               | prop `syncCount`, slots `header-action` and `status`, footer summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ~20 lines                                        |
| `client/src/features/book/components/detail/tabs/DetailsTab.vue`                        | mounts `useEditionSyncBookState` and the two edition-sync components inside the card; `useTimingIndexReadAlong` feeds the Read-aloud row's `via-index`                                                                                                                                                                                                                                                                                                                                                                                                                 | ~27 lines                                        |
| `reader/epub/epub.service.ts`                                                           | optional `EpubIndexNarrationService` ctor arg; `getBookInfo` sets `timingIndexNarration`; `getMediaOverlayPlaylist` takes `{ narrationFallback }` (reader route only, so Watch keeps the EPUB's own overlay); `streamMediaOverlayFile` and `streamFile` hand `bookorbit-audio/...` paths outside the archive to the service                                                                                                                                                                                                                                            | ~38 lines                                        |
| `reader/epub/epub.controller.ts`, `reader/epub/epub.module.ts`                          | media-overlay route passes `{ narrationFallback: true }`; `EpubIndexNarrationService` provider                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 2 lines                                          |
| `book/book-read.service.ts`                                                             | `findAudioEbookProgressSyncFiles` pass-through                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 5 lines                                          |
| `book/book.service.ts`                                                                  | `resolveTextPosition` / `narratedSentenceCfi` take a plain EPUB's `{ userId, bookId }` and pass the index as `sourceBookFileId` to `fragmentToPositions`                                                                                                                                                                                                                                                                                                                                                                                                               | ~12 lines                                        |
| Upstream tests (test only)                                                              | `foliate-navigation.spec.ts`, `useFoliate.spec.ts`, `ReaderHeader.spec.ts`, `media-overlay-range.test.ts`, `epub.controller.test.ts`, `epub.module.test.ts`, `book.service.test.ts`, `audiobook-ebook-progress-sync.service.test.ts`: cases for the hooks above                                                                                                                                                                                                                                                                                                        | test only                                        |
| `packages/types/src/epub.ts`                                                            | `EpubBookInfo.timingIndexNarration?`, `EpubMediaOverlayTextPositions`, playlist `source?` and `textPositions?`                                                                                                                                                                                                                                                                                                                                                                                                                                                         | additive                                         |
| `client/public/assets/foliate/epubcfi.js`                                               | `getChildNodes` / `nodeToParts` look through `data-bo-ra` spans                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ~25 lines                                        |
| `client/public/assets/foliate/view.js`                                                  | highlight/unhighlight light every `data-bo-ra` piece; a sentence with no element in its loaded chapter is neither followed nor marked                                                                                                                                                                                                                                                                                                                                                                                                                                  | ~12 lines                                        |
| `client/src/features/reader/epub/composables/useFoliate.ts`                             | load handler calls `markIndexSection`; `narrationViaIndex` / `indexNarrationMissing` refs; fragment resume only via `goToIndexSentence` for index books; `keepIndexNarration` open option                                                                                                                                                                                                                                                                                                                                                                              | ~20 lines                                        |
| `client/src/features/reader/ReaderView.vue`, `media-overlay/lib/media-overlay-range.ts` | resume highlight, start-from-page and in-view checks use every piece (`narratedPieces`); `ensureTtsAvailable` waits for a late index playlist (`listenOnceIndexNarrationLoads`)                                                                                                                                                                                                                                                                                                                                                                                        | ~15 lines                                        |
| `client/src/features/reader/epub/components/ReaderHeader.vue`                           | `viaIndex` label for Listen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ~10 lines                                        |
| `client/src/features/settings/lib/settings-nav.ts`, `client/src/router/index.ts`        | `forkSettingsNav` entry and `forkSettingsRoutes` (see Fork settings pages)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 2 lines each                                     |
| `client/src/locales/en.json`                                                            | `editionSync.*`, `book.detail.editionLink.readAloud.viaIndex*` and `reader.header.listenViaTimingIndex*` keys                                                                                                                                                                                                                                                                                                                                                                                                                                                          | additive                                         |
| `client/src/features/book/lib/sync-chain.ts`, `composables/useSyncChainPanel.ts`        | Whisper connector and build controls removed from the Position sync panel (fork-owned files; listed because the alignment scaffolding they still import is dead)                                                                                                                                                                                                                                                                                                                                                                                                       | n/a                                              |
| `docker-compose.yml`, `docs/READ_ALOUD.md`                                              | worker image default `ghcr.io/ahmed-mohamed01/bookorbit-read-aloud-worker:latest`; fork timing-index section                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1 line + section                                 |
| `.github/workflows/container-image.yml`, `.github/workflows/fork-release.yml`           | worker image scope/build/manifest/retag jobs; release waits for and retags the worker image; worker builds skip the cache for the runtime stage (`no-cache-filters: runtime`) so `apt-get upgrade` picks up new Debian security fixes instead of a cached layer                                                                                                                                                                                                                                                                                                        | fork-only workflows                              |

`EditionSyncModule` is `@Global()` and supplies all three tokens (`READ_ALOUD_HOOKS`,
`OVERLAY_SOURCE_RESOLVER`, `EPUB_DOM_SOURCE_RESOLVER`), the same pattern as
`AudiobookshelfMetadataModule`. Every upstream injection is `@Optional()` with a no-op default, so
with the module unregistered upstream behaves byte-for-byte as before (pinned by the seam tests).

**Jobs queue:** Edition sync lists the running build, visible claimable pins, then individual backlog
books in run order. The keyset limit applies across both waiting lanes. Backlog counts are cached per
scope for 15 seconds, share in-flight reads, and are invalidated after successful queued actions.
Administrators without edition sync access see the running build and visible backlog, with ranks
that include the claimable pins. Edition sync users can move a book ranked below first to the
front of the pinned lane, swap adjacent claimable pins or promote a backlog book to the back of the
pinned lane. Cancel checks for other wanting users before writing an opt-out, and refuses without
changing preferences when someone else wants the book. While the scheduler is idle, a server
settings administrator can start a manual run from the first row in scope. The scheduler rechecks
the global queue head when starting and retries after a bounded batch of lost claim races. When
the server switch is off, pinned rows show Paused and link to `/settings/fork/edition-sync`, and backlog rows are hidden.

**Jobs queue drag and drop:** The fork client files `JobReorderHandle.vue`, `JobDragPreview.vue`, `JobDropIndicator.vue`,
`useJobRowDrag.ts`, `job-reorder.ts` and `job-reorder.api.ts` own the grip, keyboard dispatch and
pointer interactions. Drag targets come from the current page, across queue bands. The edition sync
backlog head and a lone pin at rank one accept a drop before them even without adjacent move actions.
Only rows with a move action get a grip. Its arrow keys take the adjacent actions and restore focus
when the moved job changes bands. The existing Jobs list composable refreshes the page after a drop.
Background refreshes leave drag and keyboard input enabled and preserve the table's `aria-busy` state.
After the drag threshold, the cover, title and queue detail follow the pointer on animation frames.
The original row stays dimmed in place and the drop line stays visible above the preview.
Edition sync and Convert to M4B use Move to top at ranks below first. Both front-of-queue actions
appear in More actions across all job types and remain available in the selection bar.

`ForkJobReorderModule` is registered in `app.module.ts` and imports `JobsModule` for the exported
source registry. Its session-only `POST /api/v1/fork/jobs/reorder` uses the Jobs view permissions.
The fork-owned `ReorderableJobSource` interface adds relative placement to the three fork adapters.
Audio conversions and web serials rotate the existing order keys over the affected range in the
viewer's lane under the queue lock. Edition sync places a book between the neighbouring pins,
spreads timestamps when the gap is too small, and treats the slot before the first visible backlog
book as the end of the pinned lane. The page identifies the backlog head so other backlog slots
stay unavailable. Only edition sync can express a drop after a row as before its next eligible row.
Audio conversions and web serials send the row under the pointer with `place: 'after'` for after drops.
A successful pin refreshes the count and wakes the scheduler. All three drops use
the existing Jobs change notifications. Removing the route takes one import and one registration
out of `app.module.ts`; removing the grip takes the client hooks in the conflict table above.

**Other fork queues:** Web serial owners swap adjacent jobs within their own jobs, and managers swap
in the global queue. Web serial bootstrap preserves the existing `queue_order, id` order with
distinct keys and uses sequences for new, resumed and prioritized jobs. Convert to M4B uses an
idempotent `queue_order bigint` bootstrap with a `created_at, id` backfill, front and back sequences,
and a partial claim index. Library managers can swap within editable libraries or move a job
ranked below first to the front. Claims and reorders use the same order and coordinate through transaction-level
advisory locks. The adapters publish state changes through the existing Jobs notifications.

**Plugin removal:** drop `EditionSyncModule` from `app.module.ts`, delete the owned files above, revert
the server and client seams in the table (the read-along-via-index rows go with it: without
`EpubIndexNarrationService` the EPUB hooks are no-ops). `reading-alignment/reading-alignment-pair.service.ts`
imports `../edition-sync/edition-sync-fallback.service` (optional injection) and
`edition-sync.module.ts` imports `ReadingAlignmentModule` for the fallback probe
(`ReadingAlignmentStatusService.hasReadyAlignment`); remove both imports with the module, or the
server does not compile. Whisper removal later: delete `reading-alignment/` and the two seams above;
`whisperFallback` on the book state becomes `false`. The worker image seams stay with the fork image
even if the server module is removed. The fork tables can stay in the database; nothing else reads them.

## Jobs request drawer overlay

Review and Open on Jobs rows with a request URL open `/jobs/activity/requests/:id` with the active
Jobs query. The fork route in `client/src/router/fork-routes.ts` renders the existing request panel
inside `JobRequestDrawer.vue`, which reuses the Requests drawer and stepper. The stepper follows the
distinct request-download entries on the current page in display order. Closing preserves the
Jobs filters, page and scroll. The same URL loads the drawer over Jobs directly, and the release
picker opens on the Requests page. Jobs retains its route permission and the panel handles
request-level access.

**Fork-owned files:** `client/src/features/jobs/components/JobRequestDrawer.vue`,
`client/src/features/jobs/lib/job-subject-route.ts`, their tests, and the route record in
`client/src/router/fork-routes.ts`.

## Convert to M4B overlay (audio conversion)

Conversion plans and library runs exclude read-only destinations. Conversion and interrupted recovery use upstream write leases for the paths they may modify. A refused recovery preserves its output and backup for manual recovery.

Joins a book's audio files (usually MP3) into one M4B with exact seeking, embedded chapters, tags and
cover, modelled on Audiobookshelf's "Encode M4B" (`AbMergeManager`): ffmpeg concat list with pinned
`duration` lines, an `;FFMETADATA1` file for tags and chapters, cover as `attached_pic`. Codec Auto
copies the audio when every file shares codec, sample rate and channels, otherwise encodes AAC.
Three entry points: **Tools › Convert to M4B** (batch, `manage_libraries`), a button on the book's
Files tab (also reached from the book ⋮ menu and each audio file's ⋮ menu, which open the Files tab
with `?convert=1`), and **Settings › Fork settings › Audio conversion** (`/settings/fork/audio-conversion`,
`manage_app_settings`), whose "Convert new MP3
books" switch sends a book through fill metadata → fetch chapters → convert. A book the Book Dock
creates with audio enters at once (the dock files a unit only when all its files are in place);
books the scanner finds or that are uploaded straight to a library enter 10 minutes after their
last MP3 is added. A dock unit that only joins an existing book does not start it.

The book keeps its first `book_files` row (asset id, progress, bookmarks survive). In one
transaction the row becomes the M4B, `audiobook_progress` and audio bookmarks and stored chapters move from the stored
timeline (plain running sum of whole-second `duration_seconds`, as the manifest and players use) to
the exact one (a single file moves nothing), `reading_progress` keeps each user's newest row, every
other single-column FK to `book_files.id` is re-pointed to the kept row (found from `pg_constraint`,
each in a savepoint that tolerates only unique violations), and
the merged rows are deleted with `deleteBookFilesWithHashInvalidation`. Originals are copied to
`<APP_DATA_PATH>/audio-convert/backups/<bookId>-<jobId>/` first and deleted after `backup_days`.
Phones that downloaded the old files must download again (positions key changes).
The job records its swap phase, final path, hash and backup before the rename, so `recover()` on boot
either finishes a committed swap or rolls an uncommitted one back. The book lock
(`FileLockService`, `bookOperationLockKey`) is held only for the backup and swap; the listening and
library-scan checks run again under it, and a failed check requeues the job.

**Owned (fork-only) files - never conflict:** `server/src/modules/audio-convert/` (module, bootstrap
SQL, repository, converter, queue, pipeline, controller, DTOs, tests), `server/test/audio-convert.e2e-spec.ts`,
`packages/types/src/audio-convert.ts`, `client/src/features/audio-convert/`. Schema:
`audio_convert_settings`, `audio_convert_jobs`, `audio_convert_watch`, created by
`AudioConvertSchemaBootstrapService` (idempotent SQL, `onModuleInit`), never Drizzle migrations.

**Seams / hooks in upstream files:**

| Upstream file                                                                                                                                                     | Hook                                                                                                                                                    | Conflict cost                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `book_files` (database trigger)                                                                                                                                   | Bootstrap-owned `audio_convert_book_files_added` (AFTER INSERT) depends on `book_id`, `role = 'content'`, `format`                                      | No upstream source edit; verify columns on merge |
| `book_metadata_fetch_queue`                                                                                                                                       | Inserted directly (`manual_trigger`, `ON CONFLICT DO NOTHING`) and read for status; same semantics as `BookMetadataFetchQueueRepository.upsertSchedule` | Verify statuses/reasons on merge                 |
| `ChapterEditorService.bulkLookup`, `AudioPlayOrderService`, `FileWriteRepository.loadPayload`, `BookCoverStore.resolve`, `MetadataService.aggregateAudioDuration` | Called as-is (all already exported)                                                                                                                     | Signature changes break the build                |
| `book-dock/book-dock-events.service.ts`                                                                                                                           | `BOOK_DOCK_BOOKS_FILED` event constant                                                                                                                  | 1 line + doc, additive                           |
| `book-dock/book-dock-finalize.service.ts`                                                                                                                         | after a unit is filed, emits `BOOK_DOCK_BOOKS_FILED` with the books it created and gave audio to                                                        | 3 lines                                          |
| `upload/upload-processor.service.ts`                                                                                                                              | `UnitBookRecords.audioBookIds` (the set `createUnitBookRecords` already builds)                                                                         | 3 lines                                          |
| `book-dock/book-dock-finalize.service.test.ts`, `upload/upload-processor.service.test.ts`                                                                         | filed-event and `audioBookIds` cases                                                                                                                    | test only                                        |
| `app.module.ts`                                                                                                                                                   | import + register `AudioConvertModule`                                                                                                                  | 2 lines, additive                                |
| `packages/types/src/index.ts`                                                                                                                                     | `export * from "./audio-convert"`                                                                                                                       | 1 line, additive                                 |
| `book-consolidation/book-merge-fork-rules.test.ts`                                                                                                                | rules for `audio_convert_jobs.book_id`, `audio_convert_watch.book_id` + participant wiring row                                                          | test only                                        |
| `client/src/router/index.ts`, `features/tools/components/ToolsHeader.vue`                                                                                         | `tools-convert-m4b` route and tab                                                                                                                       | ~10 lines                                        |
| `client/src/features/book/components/detail/files/FilesHeroBar.vue`, `tabs/FilesTab.vue`                                                                          | `actions` slot; FilesTab fills it with `AudioConvertBookButton`, and passes `can-convert` / `@convert` to `FileListCard`                                | ~15 lines                                        |
| `client/src/features/book/components/detail/files/FileListCard.vue`                                                                                               | `canConvert` prop, `convert` emit, one ⋮ menu item before Delete                                                                                        | ~8 lines                                         |
| `client/src/features/book/components/detail/tabs/DetailsTab.vue`                                                                                                  | `AudioConvertMenuItem` in the ⋮ menu, gated by `useAudioConvertVisible`                                                                                 | ~6 lines                                         |
| `client/src/features/settings/lib/settings-nav.ts`, `client/src/router/index.ts`                                                                                  | part of `forkSettingsNav` and `forkSettingsRoutes`, see Fork settings pages                                                                             | 2 lines each                                     |
| `client/src/router/guards/auth.guard.ts`                                                                                                                          | awaits `useAudioConvertEnabled().load()` (cached) for `manage_libraries` users so the tab and button never pop in                                       | 2 lines                                          |
| `client/src/locales/en.json`                                                                                                                                      | `audioConvert.*` keys                                                                                                                                   | additive                                         |

**Plugin removal:** drop `AudioConvertModule` from `app.module.ts` (it imports `BookDockModule` for
the filed event), delete the owned files, revert the seams above, and drop the two rows from `book-merge-fork-rules.test.ts`. Drop the trigger with
`DROP TRIGGER IF EXISTS audio_convert_book_files_added ON book_files` (otherwise every new MP3 row
writes to `audio_convert_watch`); the tables can then be dropped or left alone.

## Cover thumbnail backfill

Upstream makes a slot's missing `thumbnail.jpg` on the first request for it (`repairThumbnail`,
four at a time). A library grid that scrolls past many such books waited seconds per cover while
large originals were resized. `CoverThumbnailBackfillService` walks every served slot (not
dormant, not a placeholder) in primary-key pages of 500, two minutes after boot and daily at 04:30,
and makes each missing thumbnail one at a time through `BookCoverStore.ensureSlotThumbnail`, the
same de-duplicated repair a request uses. It logs `[cover.thumbnail_backfill]` start and end with
`scanned`, `missing`, `made` and `unresolved` (a slot with no readable cover).

**Settings › Fork settings › General** (`manage_app_settings`): a switch for the start-up and daily
runs (on by default; turning it off stops a run that is going) and Run now, which works with the
switch off. The page shows the running counts, polled every 2 s, and the last run. Both live in
`app_settings` under `fork_cover_thumbnail_backfill_enabled` and `fork_cover_thumbnail_backfill_last_run`
(JSON), so no schema. API: `GET` / `PATCH {enabled}` `/api/v1/cover-thumbnails/backfill`, `POST .../run`.

New thumbnails are encoded at quality 80 with mozjpeg's trellis quantisation, overshoot deringing
and quantisation table 3, about 38% smaller than the old quality 90 output on real covers. sharp's
`mozjpeg: true` is not used because it also turns on progressive output, which some OPDS clients
cannot decode (upstream #782). Existing thumbnails are left as they are.

**Owned (fork-only) files:** `server/src/modules/cover-thumbnails/` (module, service, repository,
controller, DTO, tests), `server/src/modules/book-cover-store/book-cover-store-ensure-thumbnail.test.ts`,
`server/src/modules/metadata/lib/cover-thumbnail-encoding.test.ts`, `packages/types/src/cover-thumbnails.ts`,
`client/src/features/cover-thumbnails/`. The repository reads the fork's own
`book_cover_placeholders` schema from `book-cover-store/schema/`.

**Hooks in upstream files:** `book-cover-store.service.ts` (public `ensureSlotThumbnail`, a
pass-through to `resolveSlotArtifact`), `metadata/lib/cover.ts` (`THUMBNAIL_JPEG_OPTIONS`),
`app.module.ts` (module registration), `packages/types/src/index.ts` (one export). Fork-owned files
touched: `fork-routes.ts` (the General page), `fork-settings-nav.ts` (search keywords), `en.json`
(`coverThumbnails.*`). The first two hooks are generic and good candidates to propose upstream.

## Dashboard shelf covers overlay

Dashboard options let a reader choose the cover shelves show for a book with both an ebook and an audiobook: the
library's own choice (default), the audiobook's or the ebook's. Books with one format, magazine stacks and Continue
Listening are not affected, and what a card opens never changes.

- `useShelfCovers.ts` owns the choice. It follows upstream's shelf sync: with the account under the settings key
  `dashboardShelfCovers` while shelves are synced, in this browser's local storage otherwise. The key is separate because
  upstream replaces `dashboardShelfConfig` as a whole. There is no server code and no schema.
- `ShelfCoversPicker.vue` is the control. The choice reaches a card as `coverKind`, through upstream's `cardMediaView`.
- When the chosen cover has no art, the server serves the other one, drawn in the chosen frame.

## Absorb settings sync overlay

The Lectern app (renamed from Absorb; code, routes and stored keys keep the old name) stores a latest copy and a history of app settings per user on BookOrbit.
A server-wide switch (`app_settings.fork_absorb_settings_sync_enabled`, `'true'` or `'false'`, off when
missing) gates user access. The latest copy lives in upstream's `user_preferences` table under the
category `absorb_settings`, through upstream's `UserPreferencesRepository` (`findByCategory`, `upsert`).
The fork's `absorb_settings_versions` table uses module-local Drizzle declarations and idempotent
embedded SQL at application bootstrap. It is outside the upstream schema barrel and migration ledger.
The foreign key cascades when a user is deleted. The index orders each user's history by creation time
and ID, both descending.

Each upload updates the latest copy, inserts a version and prunes retained versions in one transaction.
The user row lock serializes each user's uploads and individual purge. A shared advisory lock for
those operations and an exclusive lock for Purge all coordinate the two stores. Retention combines
the 20 newest uploads from the past 24 hours, the newest per UTC calendar day across 30 days including
today, and the newest overall. It then drops the oldest retained versions over 10 MiB, preserving the
newest even when that copy exceeds the cap. Version sizes count UTF-8 JSON bytes. Existing latest
copies remain readable and get their first history entry on the next upload.

API (global prefix `/api/v1`):

- `GET /absorb-settings-sync` returns `{ settings, updatedAt }`; 404 with nothing stored; 403 with
  `errorCode: ABSORB_SETTINGS_SYNC_DISABLED` while the switch is off (the filter passes `errorCode`
  through, as for `API_KEY_READ_ONLY`).
- `PUT /absorb-settings-sync` with `{ settings }` (upstream's `UpsertUserPreferenceDto`, so nested keys
  pass the whitelist untouched and an empty object is refused) returns 204; same 403. The backup
  records `settings.device.name` and `settings.device.platform` as trimmed strings up to 100 characters,
  and `settings.appVersion` when it is a string. Missing or unusable labels are null.
- `GET /absorb-settings-sync/versions` returns `{ versions: [{ id, createdAt, deviceName,
devicePlatform, appVersion, bytes }] }`, newest first and scoped to the caller.
  `GET /absorb-settings-sync/versions/:id` returns `{ settings, updatedAt }`, using the version's
  creation time, or 404 for a missing or foreign ID. Both return the same 403 while disabled.
- `DELETE /absorb-settings-sync/versions/:id` removes one of the caller's older versions: 204, 404 for a missing or
  foreign ID, 409 for the newest, which mirrors the latest copy devices sync from, and the same 403.
  It has no `@RequirePermission` on purpose: like the `PUT`, it only reaches the caller's own rows.
- Admin, `manage_app_settings`: `GET` and `PATCH {enabled}` on `/absorb-settings-sync/admin` return
  `{ enabled, users: [{ userId, username, name, updatedAt, bytes, versions, totalBytes, lastDevice }] }`
  (newest latest copy first, latest `bytes` from `octet_length(data::text)`, history totals and newest
  device from a lateral join). `DELETE .../admin/users/:userId` returns 204.
  `DELETE .../admin/users` returns `{ deleted }`, counting removed latest copies. Both purge latest
  copies and history. Writes log `[absorb_settings_sync.*]` start, end and fail. Admin writes carry
  `@Auditable` (`AppSettingsUpdate`).

**Settings › Fork settings › Lectern** (`manage_app_settings`; route `settings-fork-admin`, nav item `lectern`,
last of the fork pages): the switch, the users with stored settings
(name or username, last updated, latest size, retained copy count and total size, and newest device),
with a confirmed Purge per user, a confirmed Purge all, and an empty state. The page itself is open to every
user; only this section needs the permission.

**Own copies with Export and Delete**, on the same page: an admin sees them under their own name in the list, everyone else
sees only them. Each retained copy, from `GET .../versions`, downloads as `lectern_backup_<date>_<time>.absorb`.
Other users' contents are never served to an admin. A copy stored before the history table existed has no
version row, so it comes from `GET /absorb-settings-sync`. A stored copy is the app's own backup
(`BackupService.exportSettings`) reduced to the keys the app syncs (`SettingsSyncService._syncedKeys`), so the
app's Backup & Restore takes it. Copies from app versions that sync Lectern's own settings (theme, corners,
Home layout) hold them under `fork`, and the export keeps that key; older copies lack it. Logins, reader
settings and other per-device choices are never in a copy. Export adds `createdAt` in local time, for the
restore dialog, and `version` when missing, as the app refuses a file without one. It drops logins,
one device's own state (`NEVER_EXPORTED` in `my-copies.ts`) and `settings.trustAllCerts`, which the app never
syncs but a file restore applies.

**Owned (fork-only) files:** `server/src/modules/absorb-settings-sync/` (module, service, repository,
controller, DTO, tests, retention, and version schema and bootstrap), `packages/types/src/absorb-settings-sync.ts`,
`client/src/features/absorb-settings-sync/`.
Fork-owned files touched: `ForkAdminSettings.vue` (new page, one section per fork feature), `fork-routes.ts`
(route, in `forkSettingsRoutes`), `fork-settings-nav.ts` (item, in `forkSettingsNav`),
`uncovered-routes.fork.json` (nine routes).

**Hooks in upstream files:** `server/src/app.module.ts` (one import, one list entry),
`packages/types/src/index.ts` (one export), `client/src/locales/en.json` (the feature's English strings), and the assertions in `settings-nav.spec.ts`,
`SettingsNav.spec.ts` and `SettingsSidebar.spec.ts` that plain users now see the Server group.
The module provides `UserPreferencesRepository` itself, as upstream's `UserPreferencesModule` does,
and uses a transaction-bound instance for uploads.

## Book Knowledge overlay (in progress, branch `claude/book-knowledge-v2`)

Spoiler-safe term lists, evidence passages, cards and questions, cut at the reader's position,
plus an admin-run X-Ray build. Ported on 2026-11-20 from the `claude/concept-index`
worktree onto `monitored` after the v3.9.0 merge. The index builds without the GLiNER model (plain
mode); GLiNER is planned to move to its own worker container, so the in-server ONNX code is
temporary. The main image stays on Alpine.

**Index lifecycle.** One index row per book in `book_knowledge_index`; the artifact (gzip JSON)
lives under `APP_DATA_PATH/book-knowledge/<bookId>/<fingerprint>/`. Book Knowledge uses upstream's
`storyGuideFiles` ranking to choose the same file as the Story guide card. The fingerprint is
sha256(`fileHash:size`) of that file, or sha256(`nohash:size:mtimeMs`) when it has no hash, so the
file is never read to fingerprint it. A changed fingerprint makes the row stale and
queues a rebuild; there is no `book_files` delete trigger (bootstrap SQL drops the old one), and
`cleanup()` removes directories whose fingerprint is no longer current (all of them once the row is
gone), one book at a time. A
`ready` row whose artifact cannot be read, or whose `formatVersion` is not `ARTIFACT_VERSION`, is
logged (`[book_knowledge.artifact_read] [fail]`), queued and reported as `queued`. Artifacts are
capped at 512 MiB on read and write; a larger one fails the build with "Book is too long for Book
Knowledge" and Build does not requeue it. The in-memory artifact cache holds 300 MB. The GLiNER
stage gives up after 20 minutes, checked between windows, and stores empty model votes so the
book is not retried forever. The settings row keeps only `enabled`: when off, Build returns 503,
nothing is auto-queued, the drain leaves queued rows alone, and status carries `enabled: false`.
Percentage-only positions are cut by spine item bytes (`artifact.spineBytes`, what Foliate's
`SectionProgress` weighs), never inside an item past the reader. On a book merge the participant
deletes the source book's index, cards and kind reviews only; the kept book keeps its rows.

**Reader model calls.** All calls go through upstream's AI layer as the AI feature
`book-knowledge` (fast slot, `perReader: true`), so they land in `ai_usage` and obey upstream's
budget, limiter and switch. `BookKnowledgeModelService` wraps `AiClient`; card and ask check the
per-reader monthly cap first (`checkReaderCap`, the ledger's `readerSpend`, copied from
reading-help), pass `userId`, and abort on a 60 second timeout or when the reader hangs up. Both
routes carry `@Throttle` like reading-help. Errors: 429 with `errorCode` `budget` or `reader-cap`
(the shape upstream's `GlobalExceptionFilter` keeps), 503 when the model is off, rate limited,
down or timed out, 502 otherwise. Ask retrieval is words only (BM25 plus named-term passages).

**X-Ray build** (`book-knowledge-xray.service.ts`, `xray/`). Turns the index into upstream's
`StoryGuidePayloadV1` plus fork-only `links` and `chronicle`, every item anchored at the sentence it
cites. Started through the admin route `book-knowledge/xray/runs` (`ManageAppSettings`, used by
the bench): POST starts, GET polls, `DELETE :id` cancels (status `failed`, error `cancelled`),
`GET :id/payload` reads. One build at a time; runs live in memory (last four). Steps: the LLM kind
review, entities without a model, then the dense pass (`xray/dense/`): pattern and identity merges,
an alias ask, then each unit (a chapter or part of one) cut into chunks of 100 numbered sentences,
each chunk getting three low-effort asks at once: notes and summary, facts (abilities, merges,
`is` phrases), and a scene ask (point of view, same-as pairs, up to 12 relations). There is no
separate pair or tie-type step. A unit launches once the unit `DENSE_UNIT_WINDOW` (2) places before
it is processed, with at most 8 hosted calls in flight. Each entry's description follows its tier
(main, supporting, minor) with one hard cap of 100 words (`xray/xray-tiers.ts`); descriptions and
`now` lines that name someone their evidence never names are dropped. The description pass labels
preceding sentences as context and excludes them from grounding and citations. It retries shared
descriptions once after more mentions. Fiction descriptions check quoted and bracketed term names
for garbling. Entries eligible for `about` updates can refresh once at least five new mentions
match or exceed the previous mention count, with up to three new timeline notes. Fiction About
prompts preserve the first three identity facts for fact-based main and supporting rows alongside recent
facts, with at most eleven distinct notes. About asks for flowing prose, and Now asks for one sentence
about the current situation. Both reject comma lists and stat numbers, with one rewrite for About
updates and retention of the previous line for rejected Now updates. A run has a mode, fiction or
nonfiction: the run's `mode` override, else one `mode` step call (`xray/xray-mode.ts`, unit `m1`,
stored and replayed like the other steps) on the fast slot that sends the title, authors, blurb,
subjects and the first 2,500 body words, else EPUB subjects or Kindle catalog genres when the call
fails or stays unreadable after one retry. The run records `modeSource` (`override`, `model` or
`subjects`) and the payload carries `mode` and `modeSource`. A dry run plans the call and keeps the
subject mode.
**Junk judge** (`xray/xray-role-review.ts`). After kind review and cast selection, every admitted
entry except the narrator, characters included, is labelled keep, minor or junk by the fast slot:
batches of about 12 cut at stable hash points of the sorted term keys (so one changed entry re-asks
only its batch), each with up to 5 passages and the cast names that overlap it, 3 votes at
temperature 0.7. Fiction and nonfiction have their own prompts (`EVERYDAY_OBJECT_REVIEW_VERSION`,
`NONFICTION_ROLE_REVIEW_VERSION`); story-system words (stats, skills, classes, ranks, spells) are
keep, and nothing is judged by the words in its name. Tally: 3 of 3 junk removes, 2 of 3 asks 2 more
votes and removes at 4 of 5; a character needs every vote junk (5 of 5 after escalation); 2 minor
votes mark the entry minor. A missing vote counts as keep, but more than a third missing fails the
build as `low-coverage`. The bench run fails on provider outages during mode classification or role review.
Fused names (an entry that only joins other character or group entries) are dropped before fragment
pruning, names that differ only by case, spacing or punctuation fold into the more mentioned
spelling, and the merge step never joins a fused name to one of its parts. A whole name rejected
by the name check is kept when a part would otherwise stand alone as its fragment. Mentions nested
inside a longer name do not vote on the shorter name's kind.

**Embedded text and the narrator.** `epub-text.ts` marks `inset` sentences: blockquotes and runs of
3 or more `<p>` with a class other than the spine's most common one (letters, emails, logs). The
narrator's detection, introductions and description evidence skip them, and the notes, facts,
scene, describe and about prompts wrap them as written text whose "I" is its writer. The stand-in
narrator joins a character only once settled (6 chunk votes and 3 times the runner-up; the blurb
counts toward the lead only); a section whose own votes all name one person is credited to that
person without a join. First-person chunks no longer wait on each other for the narrator.

**Disclosure timing.** A join's ordinal is the latest link on its chain, so a member is filed
under a head only from the point the reader can know it; prompts resolve members as of the unit's
end. Alias joins wait until their cited sentences are reached, facts merges need a second vote
through the scene guards, epithet folds anchor at an identity sentence or where the pairing
holds, and a typed tie unlocks at its latest cite. Title holders need 3 times lift over the
holder's share of body sentences, or an explicit "Captain Zoey" form.
`dryRun: true` only plans and estimates. Finished answers are kept in `xray-units.jsonl.gz` beside
the artifact, keyed by fingerprint, prompt version, model and request hash (which carries the
connection id and the effort sent), and replayed by later runs. A finished build compacts the file
to the answers it replayed or stored. A cut or corrupt file is marked damaged and rewritten on the
first save; an empty one is just empty. The text and terms stage files are read up to
`ARTIFACT_MAX_BYTES`, and a corrupt one (bad gzip, bad JSON, over the limit) is rebuilt from the
source instead of failing every retry. A build holds its book against `cleanup()`. Each run has one
`AbortController`: on
failure or cancel every launched call is aborted, the store is closed so no late answer lands, and
the guard is released only after all calls settle. Bench payloads live in memory with their runs.
The reader route `GET books/:bookId/knowledge/xray` (`@ResolvesMergedBook`) serves the format 1
story-guide row for the selected Book Knowledge file using upstream's book access checks.
It returns 404 unless the selected file has a stored guide with a `links` array.
The payload is position-stamped; the viewer cuts it client-side. It reuses upstream's
`NAMES_SYSTEM`, `LINES_SYSTEM`, `TIES_SYSTEM`, `SUMMARIES_SYSTEM`, line checks, name-word lists,
`storyGuideTieType`, `flattenWithOffsets` and `readBookText` by import, without editing them. The
shared run type still has `tieVote` and `passRepeats` for the external viewer; nothing sets them.

Fiction cast selection drops undefined dictionary vocabulary and single-section lowercase terms, folds
descriptive names into existing entry names, and requires a one-off capitalised name to act or speak.
Comparisons and dialogue-only forms of address supply no cast evidence. Descriptions attribute
hypotheticals to the character thinking them. The minor-character writer sees accepted timeline notes
through the end of its own unit before the sampled sentences.

Fiction About and Describe share guidance on lasting details by kind. Passing moments stay out of
descriptions and identity facts. Major events can still define a place or creature. About and Describe
headers use the payload's stat and skill detection with evidence through the current unit. The dense
prompt version invalidates cached answers so the next build uses the updated rules.

**Client.** `features/book-knowledge/` owns the panel and `KnowledgeReaderHost.vue`, which holds
the panel state, the visit bar and the navigation handlers; `ReaderView.vue` only renders it and
pauses tracking during a visit.

**Single instance.** The index build queue (`drain`) and the X-Ray guard are in-process. Two server
instances on one database would build the same queued book twice. BookOrbit runs as one container,
so this is accepted; revisit if it ever scales out.

**Owned (fork-only) files:** `server/src/modules/book-knowledge/` (bootstrap SQL schema, no Drizzle
migration; its own `book-knowledge.config.ts` for `BOOK_KNOWLEDGE_GLINER_THREADS`),
`server/scripts/book-knowledge-*`, `server/scripts/gliner-parity.*`,
`client/src/features/book-knowledge/`, `packages/types/src/book-knowledge.ts`.

The pipeline switch cleanup removes the unused Book Knowledge `enabled()` wrapper and the X-Ray slot's
unused abort path. `XrayCompleter` is internal to the standalone X-Ray service. These edits stay in the overlay.

Initial overlay measured 2026-11-24 with `git diff -w HEAD --stat` on the uncommitted branch
(17 upstream source files, 91 lines added + removed). On 2026-11-25 the two file-selection hooks in
`book.repository.ts` and `book-read.service.ts` moved into `BookKnowledgeRepository.knowledgeFileCandidates`,
following upstream's `StoryGuidesRepository`, which also reads book tables from its own repository. Both upstream
files are back to upstream for Book Knowledge; `book-read.service.ts` keeps 5 added lines for the separate edition sync hook. On 2026-11-27
Book Knowledge's own on/off switch (the `book_knowledge_settings` row, set from a section inside `TtsAdminSettings.vue`)
was removed: it defaulted to off on new servers and blocked story guides while the AI settings showed Book Knowledge on.
Book Knowledge now follows its `book-knowledge` feature toggle in the AI settings alone, the bootstrap drops the table,
and `TtsAdminSettings.vue` is back to upstream.

| Upstream file                                                                                                                    | Hook                                                                                                                               | Footprint |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `client/.../reader/ReaderView.vue`                                                                                               | import, template ref, `trackingEnabled` line, `closeAnyPanel` branch, toggle, render host                                          | 27 lines  |
| `client/.../epub/components/ReaderHeader.vue`                                                                                    | `knowledgeAvailable` prop, `toggleKnowledge` emit and button                                                                       | 14 lines  |
| `server/src/app.module.ts`                                                                                                       | module registration                                                                                                                | 2 lines   |
| `server/src/config/env.validation.ts`, `server/.env.example`                                                                     | `BOOK_KNOWLEDGE_GLINER_THREADS` (read by the module's own config, not `config.ts`)                                                 | 3 lines   |
| `server/package.json` (+ lockfile)                                                                                               | `onnxruntime-node` (1.31.1, see below), `tokenizers`, `wink-nlp`, `wink-eng-lite-web-model`                                        | 4 lines   |
| `packages/types/src/app-info.ts`, `index.ts`                                                                                     | `book-knowledge` server feature, one export                                                                                        | 3 lines   |
| `packages/types/src/ai.ts`                                                                                                       | `book-knowledge` in `AI_FEATURES` and `AI_FEATURE_DEFINITIONS` (`perReader: true`)                                                 | 10 lines  |
| `client/src/features/ai/lib/ai-settings-ui.ts`                                                                                   | `book-knowledge` icon in `FEATURE_ICONS` (and its import)                                                                          | 3 lines   |
| `server/src/modules/ai/ai-client.types.ts`, `ai-adapter.interface.ts`, `ai-client.service.ts`, `adapters/openai-chat.adapter.ts` | optional `temperature` on the request, passed to the chat adapter; unset still sends 0, Book Knowledge sends 1 (0 for kind review) | 6 lines   |

Also touched: `openai-chat.adapter.test.ts` (one test for the temperature hook), `ReaderHeader.spec.ts`
(one test), `en.json` (`bookKnowledge.*`, and the `book-knowledge` AI feature's names, privacy text
and usage label next to upstream's features), `ai.setup-flow.test.ts` (the AI card's row count, 4 to
5, because the new feature adds a slot row), five upstream tests (`ai-budget.service.test.ts`,
`ai-client.service.test.ts`, `ai-client.stream.test.ts`, `ai-connection-test.service.test.ts`,
`reading-help.service.test.ts`: one line each, the `'book-knowledge': defaultFeatureSettings('book-knowledge')`
entry in their `AiFeatureSettingsMap` literal) and the fork-owned `book-merge-fork-rules.test.ts`
(`drop-derived` rules and participant).

`onnxruntime-node` stays on the read-aloud worker's version (1.31.1, 2026-11-25). Version 1.24.3
pulled in `adm-zip` 0.5.18, which fails the image Trivy gate; bump the two together.

Why the five test lines and not a type-level fix: making the key optional in
`AiFeatureSettingsMap` (`ai-settings.service.ts`) would type every `features[id]` read as possibly
undefined and need guards at four non-test upstream sites (`ai-budget.service.ts` twice,
`ai-admin.service.ts` twice), a larger and riskier footprint than five test-literal lines. On a merge
that touches those literals, keep the entry; if a test literal is rewritten to spread over
`AI_FEATURES`, drop it.

## Fork settings pages

Every setting this fork adds is behind one **Fork settings** entry at the top of the Server group, with one page per
feature: General, Audiobookshelf, Edition sync, Story guide, Discovery (all of Discovery's settings: sources, picks,
matching model, critic and reader reviews, web lists, Ollama jobs and where recommendations appear), Audio conversion,
Watchlist, Manga & Light Novels, Lectern. Readers see only the pages with settings of their own. A new fork setting
goes on the page of its feature, or on General when it belongs to none.

- `client/src/features/settings/lib/fork-settings-nav.ts` (`forkSettingsNav`) holds the entry and its pages, and
  `client/src/router/fork-routes.ts` (`forkSettingsRoutes`) the routes, plus redirects from the addresses these pages had
  before. An old address keeps its query and anchor, and an anchor of a section that moved opens that section's own page.
  Route names did not change. Upstream hooks: one import and one line each in `settings-nav.ts` and `router/index.ts`,
  plus the `monitored` and `audiobookshelf` lines of the `?tab=` maps in `router/index.ts`. Upstream's Discovery rail
  entry is hidden with `isVisible: () => false`, and its `/settings/discovery` route replaces the `component:` line with
  `redirect: { name: 'settings-fork-discovery' }, // Fork`. Because that upstream page is not reachable, carry each
  upstream change to it into `DiscoveryEngineSettings.vue` and its section components at merge time.
- `client/src/features/settings/fork/` holds the shared pieces: `SettingsForm` (card and save bar),
  `SettingsStrip`, `SettingsChoices`, `SettingsToggleItem`, `SettingsOption`, `SettingsNumber`, `SettingsSegmented`,
  `SettingsLoadState`, `useSettingsDraft` (keeps edited fields when the stored settings change, and gives only those to
  save) and `useLeaveWarning` (asks before leaving with unsaved changes). `SettingsForm` reuses upstream's
  `FieldRulesSaveBar.vue` in `client/src/features/settings/metadata-preferences/components/`, with an optional
  `blockedReason` message. `SettingsForm` runs `reportValidity()` before emitting Save. The one Discovery page
  uses `SettingsForm` and splits its sections into components under `client/src/features/recommendations/settings/`.
- Upstream's `EmailSegmented.vue` takes only text values, has no counts or full width, and uses the up and down keys, with
  which Convert to M4B walks its books; `SettingsSegmented` covers those. Upstream's `SettingsRow.vue` has no error text
  and follows the window's width; `SettingsOption` shows the error and stacks by the width of its card.
- Edition sync: `EditionSyncScheduleField.vue` sets the start time, the weekday and the run hours, or the hours by a click
  or drag on the day bar; `lib/run-window.ts` turns them into the cron expression. If the server settings cannot be loaded,
  a reader's own settings and books stay usable.
- Nothing saves on its own: every page saves with its save bar. Actions such as Run now and Purge still act at once.
- `useSettingsDraft` compares fields by value only for plain values, so a page with lists keeps its own draft.
- `client/src/lib/radio-keys.ts` moves a radio group with the arrow keys.

## Story guide pipeline switch

Settings > Fork settings > Story guide offers Story Guide Plus and Character cards to users with Manage App Settings.
GET and PUT `/api/v1/app-settings/story-guide` read and replace `{ pipeline, cards }`. The values for
`pipeline` are `plus` and `upstream`. The managed key stays `ai.fork.story-guide`. At startup only a
stored `upstream` selects upstream. Missing, invalid and legacy `book-knowledge` values select Plus.
Cards default to true and retain their saved value while the upstream pipeline is selected. Reads
leave the stored settings as they were.

The selected feature captures the active name when a job is enqueued. For existing jobs it uses an
exact upstream name, the named Plus cards variant, or the section and cards option encoded in a cut
name. Older Plus names ending in a `.p<number>` suffix use the current Plus steps with the cards
variant indicated by the name. Former Book Knowledge names, older upstream names and unknown names
fall back to the current selection. A queued Book Knowledge job starts the selected steps with no
matching Book Knowledge unit cache and stores the concrete pipeline name with the finished artifact.

The upstream factory, estimator and feature serve the upstream path directly. Plus retains its
step versions, saved-mode lookup, series state, cut estimation and coverage. Build
stats are recorded for both pipelines. When a legacy job publishes under a new name, the stored
artifact supplies the pipeline for build stats and series publication. The optional coverage hook lets Plus lower engine coverage
for cut builds. Existing format 1 Book Knowledge guides stay readable and show as outdated. The
fork content route, recap and Book Knowledge reader apply the extras rewrite after upstream reader
fixes. The existing ETag suffix accounts for that rewrite. An upstream guide may return 404 in the
Book Knowledge X-Ray viewer and may lack the chronicle cut in recap.

**Plugin removal.** In `story-guides.module.ts`, remove the fork import, `StoryGuideSelectionModule`
from imports, and `...storyGuideSelectionProviders`. Remove the Story guide route and nav item.
To remove the entire Plus overlay, follow its removal instructions below. The generic coverage hook
and its test can go with Plus. Unregister `ForkStoryGuideModule` when removing the fork readers and
recap as well. Book Knowledge's standalone index and X-Ray build can still run.

**Owned (fork-only) files:** `server/src/modules/fork-story-guide/selection/` owns selection, feature
and estimator adapters, and provider wiring. `server/src/modules/fork-story-guide/rewrite-bk-extras.ts`
owns the reader rewrite. `packages/types/src/fork-story-guide-settings.ts` defines the settings
contract. The client card, API and composable live in `client/src/features/story-guide-tab/`.

**After an upstream merge**

1. Check `createStoryGuidePipeline`, `storyGuidePipelineName` and the `StoryGuideFeature` constructor.
   The same upstream name must identify both the stored payload and the status comparison.
2. Check `StoryGuideEstimator` and `STORY_GUIDE_STEP_COSTS`. Keep `storyGuideSelectionProviders` after
   upstream's providers. The selection module test verifies which provider owns each token.
3. Check `StoryGuidesService.content` and `fixes.apply`. Keep the extras rewrite after reader fixes
   and recheck conditional responses on the fork content route.
4. Confirm assembly stores the lower of engine coverage and the optional feature coverage.
5. Check `StoryGuideEstimator.totalCost` (upstream's bulk build preview). `PlusStoryGuideEstimator`
   overrides it with the same `plusCost`/`plusWork` math as `estimate`, so the preview total equals the
   sum of single-book Plus estimates. If upstream adds another estimator entry point, override it too.

## Story Guide Plus overlay

**Owned (fork-only) files.** `server/src/modules/fork-story-guide/plus/` owns the Plus settings,
pipeline steps and bench tools. `selection/selected-story-guide-*.ts` selects the concrete pipeline
behind the existing fork provider. The replay report lives at `.sgplus/replay/results.md`.
`STORY_GUIDE_BENCH_FOCUS` limits fiction card and portrait requests to selected entries in bench builds.
`STORY_GUIDE_BENCH_DUMP_DIR` optionally records each Plus profile, card and portrait request attempt in an absolute local directory.

**Settings.** Administrators with Manage App Settings can read and replace
`{pipeline, cards}` via GET and PUT `/api/v1/app-settings/story-guide`. The fork stores both in
`app_settings` under the managed key `ai.fork.story-guide`, reads it at server start, and applies
writes on the server handling the request after persistence. The defaults are `plus`
and `cards: true`. A new build captures the selected pipeline name at enqueue. The worker and
retry checks resolve the name stored on the job, and status compares an artifact with the active name.
The format 1 payload stores the resolved pipeline name. The fork declares the optional
`AiFeature.forPipeline` hook in its own feature file. The AI jobs engine needs the hook because
it takes the slots, steps and assembly name from a singleton feature across asynchronous calls.

**Steps.** Plus reuses upstream's step definitions and assembler. The fork filters the merge
input, prunes aliases by passage support and dates each review join independently. Its versioned
`names` step reads each passage for names, ties and time in the same prompt. After merge and review,
assembly resolves named ties using upstream's evidence checks and placement. A chapter with
more earlier than present votes is marked earlier. Optional non-character cards use the chapter's
own evidence and the previous card. Cards are dated at the end of their chapter or chapter part.

**Batch 3.** The Plus `text/book` result records one mode for the build. Plus takes a saved
Book Knowledge guide's mode for the same text key when available, then uses Book Knowledge's EPUB
subject reader and classifier. Fiction and nonfiction Plus assembly both publish the selected
`mode`. Mode reuse accepts Book Knowledge artifacts, so a previous Plus classification cannot
become the saved input to the next build. With no recognized subject, local cues from the opening passages
decide, defaulting to fiction. Nonfiction names include the book's title term when the passage uses
it, and the Book Knowledge term extractor supplies bounded English checklist hints. Nonfiction
cards define terms and attribute the book's stance. Cited people's profiles and lines describe
their real-world identity and relevance to the book. Plus adapts Book Knowledge's nonfiction
describe prompt to the existing card and profile formats. A claims rule (gap B3) was tried and
removed: it cost RoT character cards 1 to 5 against upstream in the blind judge. Review wraps upstream's request builder, projecting the first
and latest notes into each entry before upstream batches the request.

**Batch 4.** After nonfiction review, Plus keeps real people and entries whose names or aliases
have a definition signal in Book Knowledge's local term index. The fast slot decides the remaining
entries by ID in chapter batches. Each entry belongs to its first
chapter and carries up to two short snippets. Later steps and assembly use the retained entries.
Nonfiction cards have no passage threshold. They store the definition and the book's stance in
one text, with the definition first. Later cards preserve the definition unless the chapter defines
or redefines the term. An update below 60% of the prior word count leaves the prior card in place
and records the dropped update. The nonfiction read asks for the book's shortest name for each
term. In both modes, a parenthetical abbreviation with matching initials joins at the first
attested pair, with the expansion as the head. Batch 4 used the `.p6` suffix.

**Batch 5.** Fiction profiles and optional world cards apply and replay field changes by merged
entry id. Passage counts select full, brief or line-only cards. Key events are written once,
dated at the chapter part end and linked to the entries visible at that point. Assembly composes
format 1 lines and profiles for existing readers and adds dated card sections and events. Card sections run intro, then the fact sections, then Now (`lately`), then any other texts; the plain-text profile keeps Now right after the opening so the word limit trims facts first.
Nonfiction cards are one unlabeled paragraph per entry from Plus-owned prompts: what the term is, where
the author introduces it, its part in the argument, origins only when the book states them, and how later
chapters develop it. Each chapter returns the whole entry, and the nonfiction steps key their cache on the prompt text.
Plus reuses upstream row membership, quote lookup and anchors. The narrator title assembly used `.p18` (`.p17` before narrator titles, `.p16` before the character timeline, `.p15` before the narrator mention rules and the nonfiction concept link cap, `.p14` before the card's Now section moved below the fact sections, `.p13` before the narrator counted in often-together links, `.p12` before those links).
Fiction card guards strip echoed tags, trim fact text and check later names against the prose.
A chapter-level strand step dates earlier facts and events as the main strand changes. World cards reuse that era and enforce chapter-independent place descriptions.
Fiction cards now expire stale Now text, suppress repeated facts, filter card events by focus and use mention-specific idea evidence.
Full fiction characters open with an identity and short evidence-backed points, track dated bonds, and show Now events alongside the first and last three key events in story order.
Links: nonfiction later-name checks on cards and people profiles flag only kept terms the text has not used by that unit, and drops record the flagged `names`. A fork step `nf-links` (packed as `nf`) links kept terms per passage with Plus's own type registry (`plus/fork-tie-types.ts`); nonfiction names requests collect terms and real people. Fiction relations get Plus types (protects, distrusts, opposes, likes, dislikes, creation types), first-person sides mapped to the ledger narrator and a passage-level evidence rule for non-family types. Plus-typed ties never reach upstream's `checkTies`, `shipTies` or assembler: `create-plus-pipeline.ts` splits them out, `plus/plus-ties.ts` places, merges and resolves contradictions, and they are appended to `payload.ties` with `label`, `reverseLabel` and a passage `count`. No upstream file changes.
Character timeline: each people card row may return `note`, one sentence (asked under 25 words, kept up to 35) on what that character does or undergoes in the unit, in the unit's tense; rows not in the unit, guise rows and non-characters drop it (`note-row`), and it passes the card text guards. Fiction assembly (`plus/card/card-timeline.ts`) writes the format 1 `chronicle` (version 1, `basis` = `builtAt`, empty `about`): one timeline entry per unit an entry is named in, keyed by its payload or join key, `through` the unit end, `chapter` null, `note` the row's note or null. `at` is the anchor of the line that opens with the entry's first placed mention in the unit, so two characters' notes never share a quote anchor and the reader does not merge them; a mention that does not map, or an anchor another note already uses, falls back to the chapter end. The null entries give the reader's importance ranking and Last seen the same per-unit evidence a Book Knowledge chronicle does. Nonfiction Plus guides have no chronicle. The bench card renderer takes an optional chronicle and lists visible notes under Timeline; card replay keeps the chronicle `basis` in step with the restored `builtAt`.
Often-together links: `plus/often-together.ts` gives fiction and nonfiction Plus guides Book Knowledge's untyped `links` (`{a, b, score, count, at}`, no `until`). It finds each passage's placed names (`merge.placement`) in the passage text, splits passages into sentences and runs Book Knowledge's `windowLinks` over them with passages as units and a chapter end as a section end, through a structural cast adapter; the status-line and heading-pair inputs are not used. A joined name counts for its own entry until the join (the next chapter for an end-of-chapter join), pairs inside one cast entity are dropped, and pairs with a tie are kept for the reader to skip, as Book Knowledge does. `at` is the last words of the passage where the pair is first admitted, through `StoryAnchors`, or the chapter end when that does not map. In a passage the narration ledger gives a narrator, a first-person word (the book lexicon's `firstPersonWords`) outside quoted speech counts as a mention of that narrator, so a narrator who is rarely named still gets links; quoted speech is evaluated per paragraph and includes nested single and double quotes, guillemets and line-opening dialogue dashes. Assembly logs start, duration and counts or failure for link computation.
Narrator mentions (`plus/narrator-mentions.ts`): a singular name on the narrator's cast counts unless it starts with a lowercase article or possessive determiner, or follows an article, a number, or a possessive determiner or noun. Plurals are detected by `variantKey` using names on the same cast. A single quote opens after whitespace or at the start of a paragraph and needs a plausible closing mark in that paragraph. Passages with double quotes or guillemets use single quotes only inside other speech. The quote scanner distinguishes nested marks, possessives and elisions. The lexicon supplies line-opening dash dialogue, whose speech alternates with unquoted speaker tags and narration. Often-together links skip class mentions. In fiction ties, a cited quote with a spoken first-person word needs an unquoted first-person speaker tag or an unquoted first-person word within six words of the spoken quote edge with no intervening cast name. This evidence also lets any entry on the narrator's cast qualify when the quote otherwise names only the class. Tie checks mask class mentions without shifting UTF-16 offsets, keep the original quote span, and mask spoken first-person words for Plus's evidence rule. The narrator title change also publishes the pending tie and often-together changes with the assembly version at upstream + 16.
Narrator titles: fictional entries use the earliest ledger self-name as the payload title, dated to
its first reveal. Public names remain searchable aliases, and a name on a separately revealed
identity stays on its dated join. The existing public key stays in fixes, ties, links, the chronicle
and card references. People rows keep their public title before the reveal, then ask for an identity
line starting with the self-name and crediting whoever uses the public name when the chapter shows it.
Profiles are upstream + 21, the people guard is version 5, and assembly is upstream + 16.
The naming verdict accepts a distinct self-name that other characters also use. Shared self-names
switch the narrator's title and identity line at their dated anchor and stay available to other cards
according to ordinary name visibility. Private self-names keep their visibility gate. The ledger can
attach the name to an established narrator when its anchor has no local narrator vote.
The naming step is version 2 and the identity ledger is version 3.
The pre-beta narrator title pipeline was `x1.v030a02060c020305030p0201.ca16.p18`.
Family join guard: review's dated-link union (`castFromDatedLinks` in `plus/plus-review.ts`) indexes full names by surname in each component. Conflicting first names (upstream's `namesConflict`) block a shared-surname join when at least one character is also named by that first name alone. A dated identity statement, explicit alias naming the other entry, or attested abbreviation lets that edge pass. Mere co-mentions, a shared surname and collective names cannot supply that evidence. The review step version is upstream + 10.
The fiction names prompt says a relation stated only inside a disguise, cover story, lie or false introduction is not a relation; the names step version is upstream + 8.
Nonfiction concept link cap (`capConceptLinks` in `plus/plus-ties.ts`, after `resolveNonfictionLinks`): each entry ranks all its concept-to-concept links (the `CONCEPT_LINK_TYPES` in `plus/fork-tie-types.ts`, a concept on both sides) as a and as b in one list and keeps the top six, ranked by passage count, then the other end's entity `passageCount` (a joined key counts as its entity), then evidence (quote when both sides have occurrences in the quote in the same term index that validates links, including folded plurals, else passage), then the earlier anchor, then the key; a link survives only when both ends keep it, and an entry with `passageCount` of two or more left with no concept link gets its best one back. People and creation links are uncapped.

Published strand labels are dated at their creation chapter's end. The label also feeds card
headings from the first part, so the strand step checks it against names visible in the first unit
of the chapter. People cards date their own stage phrases by unit. People and world prompts use the unit's tense, and people restatements take effect
at the unit that shows a death or reclassifies an earlier opening. Personality and Bonds keep
labelled earlier facts within the existing sections. Strand and stage headings use up to four words
and appear above the facts in each section. Main-story rows seek missing nature and bonds, refresh
the identity when it changes time (asked once, in the first main-story chapter; a full character keeps
the earlier line if none comes back), and use dated joins and personas to deduplicate bonds.
World rows get chapter counts by visible strand. Full and brief places and single-strand groups
store a dated timeline role in the opening and ask for it again when the strand split changes.
The strand step also returns each chapter's setting, picked from the places named in it; roles rank
chapters set in a place above chapters that only mention it. People answers whose line or intro opens
with another character's name (not a possessive) are dropped, and non-character entries whose name-step
kinds disagree are promoted from line-only to brief cards. Appearance asks for features that identify
a person in a crowd and leaves passing states to Now.
Place lines and intros are checked for standalone context. Blank text updates leave the current
version in place, and deliberate section retirement uses an end anchor.
Review can type named sets of beings as groups, including in bench focus builds. In fiction, review also retypes entries the names step called idea into group (peoples, ranks, pantheons) or character (gods, stage roles). Brief group cards
collect named members from their evidence. Assembly merges those members with dated membership ties
and resolves aliases to the same entry. Place cards include related places and groups.
Ties use all supporting passages for the earlier flag, and later values can close residence and
employment ties at their evidence anchor. New passage results require a literal-kinship flag for
family ties. The TypeScript and Python bench renderers show those dates. The optional fiction guises
step classifies name families before merge and retries a truncated batch in two halves. Merge reuses
or appends guise entities without renumbering the cast, and review keeps each guise apart from its
wearer and dates their link from the passage
evidence. Format 1 exposes those links and persona card fields. Focus includes linked guises and
wearers. Stored results without these fields retain their original shape. Names-step marks remain
a later batch.

Plus records first-person passages from its existing reads. Review keeps narrator names out of
automatic variant joins, and a single careful-slot check distinguishes ordinary delayed naming
from discovery. The dated narrator ledger adds appearances and supplies passage-scoped names to
the writing steps. An identity known from the start can join its narrator readings at the first
narrated passage. Other identities preserve the inherited review join and its reveal flag,
including when changing the cast head. The writing steps exempt a narrator member's name from
the later-name guard from the unit where its join is visible, or throughout for an identity
known from the start. Private self-names still follow their own visibility dates. An unnamed stand-in joins the named entry at the naming passage. Format 1
carries an optional stand-in flag on the entry and card.

**Beta fixes.** A provider outage during guise classification pauses the job. A bad request
still skips that optional unit. Cast review fails after two invalid JSON replies on any batch, so Try again
can rerun it. The names pass uses upstream's reply-length splitter, combines names and relations
in passage order, and grounds them once against the full passage. Nonfiction names keep the term
checklist and omit the fiction tie rules. Nonfiction retention decides up to 60 IDs per request
within each chapter, retries bad replies once, and warns and keeps that chunk on a second bad reply.
The packed name includes `ke` for retention (26 digits). Older 22- and 24-digit names still expand.
Fiction gets its lines from card assembly. The estimate omits the separate lines pass when the
saved mode is fiction and budgets for it when mode is unknown. The nonfiction lines cache includes
its own system prompt. Pair-reveal dating walks sorted mentions to bound comparisons on long lines.
Assembly measures ties, retention and link computation separately. Story recap suppresses failure
logs for position-only reads that throw a 4xx. The fork guide content ETag includes the BK extras
rewrite version and passes only a matching version's underlying tag to upstream.

New strand answers give a `gap` of `same_period`, `years_before` or `years_after`.
A same-period answer joins the named strand, and only answers set years apart create a new
strand. Tie `until` is shipped only when the superseding evidence comes later in reading
order. Ties carry `strands` and guise links carry `strand` for resolving earlier at the
reading position, like card facts. The existing `earlier` flag serves older readers.

People and world card requests are capped at 30 rows per batch, and events may name people
from any batch. People replies use an 8,000-token cap. A truncated batch of multiple people
retries once in halves. People batches that are refused, filtered or return invalid JSON are
dropped individually. Drop counts include only failed requests that leave rows unanswered,
including a failed half. World families and portraits keep usable results when a sibling call
is cut short or returns an unusable reply. World
`cards` depends on `strands` for the unit's era. The card steps use `openCardUnit` to apply
portrait rebases and close Now at guise reveals, then reuse prepared requests and replay prior
units once per run through `CardReplay`; assembly opens each unit through the same helper.
Bench playback uses stored people skip reasons when present and treats an empty batch
without a reason as cut short, so its halves replay.
The recap cut places tie and card text version `until` quotes at the reading offset even when
no other field cites them. The web reader drops a tie once its `until` anchor is visible, as it
already did for often-together links, and the bench describer marks a tie earlier only while
every strand in `strands` has an earlier range at the reading position.
The beta pipeline is `x1.v030b03070d020507040r020103.ca18.p21`.
Identity is version 5, strands is version 7, and assembly is upstream + 19.

Fiction people and world cards check their opening once, at the third appearance or the next
eligible present appearance. World evidence labels reader notes and book excerpts and includes
up to four earlier mentions for the check. Profiles are upstream + 24, the cards step is version 19
(nonfiction base + 12), and the people guard is version 6. Assembly remains upstream + 19 (`.p21`).
The pipeline is `x1.v030b03070d020507040s020103.ca19.p21` with world cards and
`x1.v030b03070d020507040s020103.p21` without them. Upstream footprint is 0 lines.

Before fiction entries merge, Plus checks at least five named first-person passage readings
for an 80 percent dominant name. A rival with at most two readings qualifies as a misreading
when it also has a plain entry in another passage. Plus clears the passage's narrator vote,
splits its grounded aliases into standalone entries, and discards the misattributed
description. The ledger can fill the passage from its run, and tie assembly uses the same
split entries. Merge is version 7. Later step fingerprints already include the merge result
through their dependencies.

The identity step uses the same dominance test when a passage or the POV naming verdict
marks a narrator name private. A flagged dominant name stays public and takes precedence
as the narrator title when it is the first narrator naming or the name is known from the
start; in a discovery plot that another name opens, it stays a dated private name, so it
never titles the narrator before its reveal. Other names follow the dated narrator joins above.
Assembly consumes the identity result.

When first person covers at least 60 percent of passages and the existing resolution threshold
passes, split narrator readings get one POV naming question. Heads with fewer than three named
first-person readings (an interlude or letter narrator) are left out; when only one head remains,
it leads the identity alone and the minor heads keep rival handling. The question gives the four
most-read heads at most, with their counts and up to three excerpts each, and asks for groups of
names that are one person, so a partial join is possible. Only the largest named group joins at the
opening. Unsure, invalid or empty answers keep rival handling. With no naming verdict, the title is
the name with the most named readings among names known by the naming passage. POV naming is
version 4 (3 plus the request wrapper) and identity is version 7.

A present full character row without an accepted line asks for one each time it appears in the
people prompt. The accepted line makes the existing portrait rules eligible. Profiles with no
opening prose are withheld for full characters, and dated facts stay in the card. People guard
is version 7 and profiles is version 29 (upstream + 25).

Plus asks for effort `minimal` on every request. Upstream's client sends a slot's chosen level
instead. A slot left on Automatic gets the model's own default on most providers: OpenRouter schema
requests send no reasoning field unless the level was chosen, and Anthropic rejects `minimal`, so
upstream retries without it. Pick an explicit level for Plus slots (GLM: Minimal or Low). The model
choices hook that pinned `minimal` over the slot's level was removed on 2026-12-08: it hid the
admin's setting and failed every Plus build on providers without `minimal`, such as Anthropic.
Plus wraps every model step, including reused upstream requests, and adds 4,096 tokens of
reasoning headroom to the answer budget. Review reserves that extra room in
its input batching and people cards declare a 14,000-token answer budget for full batches.
Every Plus model step gains one version. Assembly is upstream + 20. The pipeline is
`x1.v030c04070e030608050t030204.ca20.p22` with world cards and
`x1.v030c04070e030608050t030204.p22` without them.

**Main-line series.** `plus/series/` reads the book's primary series and finds the nearest
built lower whole-number volume with a matching artifact SHA whose seed lineage excludes the current text.
Legacy closing rows can seed a build if they have no predecessor. Decimal volumes, chapters, issues
and unindexed books use the standalone guide. The first built main volume can write closing
state while retaining the standalone payload. The per-job fork feature attaches the chosen
state, and the `series` step reconciles exact-name candidates after the narrator identity step.
The fork review view contributes carried joins and assembly remaps the format 1 keys. Live
facts and recorded events carry between volumes, with bounded model windows and anchored origins,
causes, follows links and reinforcement marks. A code (strict) match needs exactly one earlier
candidate, at least one shared name used by only that entry on both sides, the same kind, no guise,
stand-in or title on either side, and at least two shared spellings of which one has several words.
Every other candidate of the same kind goes to the model, up to the candidate cap.
Carried cards enter replay and display once the matching cast member's name and join are visible.
Carried lines and intros retain their identity and book of origin through the next volume's opening.
After the first present appearance a carried line can be rewritten. A prior death is a historical
fact with its origin. This book establishes its own deceased state. A rejected series portrait follows
the refresh rule for openings below.
Earlier artifacts and state rows are left as built.

The final `closing` unit saves the live card replay, ledger and events under the
book's own text key and records the full seed lineage through the existing `published` hook.
Closing keeps the first death record of a card; a second `died` adds no second entry.
Resumed jobs attach and publish state through the selected pipeline. Fork bootstrap SQL owns
`fork_story_guide_series_state`. The 8 MiB uncompressed cap reduces the least recently seen brief
cards to their lines first. Format 1 type extensions live in the fork's shared types.
The pipeline is `x1.w4d4ag4785F424572.ca30.p28` with world cards and
`x1.w4d4ag4785F424572.p28` without them. The last packed character is the `openings` step (`op`); names
from before it have 15 characters and still expand. `series` is version 5, `closing` version 7,
profiles version 41 and assembly upstream + 26. The guard versions are with the openings below. World cards depend on their own inputs and replay. Legacy names still expand for update estimates. Remove the series providers
and steps with the Plus overlay to remove the feature. The fork table can be dropped separately.

**Series state.** Before selecting a seed, Plus republishes up to 20 completed same-series artifacts
whose closing state is missing or stale. Whole-number indices such as `1.0` count as main volumes.
Corrupt stored closing state logs a failure and leaves the build standalone, and a rejected seed
resolution is not cached, so the next build retries. Series identity drops kind mismatches before the
model candidate cap, asks about entries with more passages first, and logs the capped candidates and
model-only joins. The narrator and ledger-position writers are gone from closing state.
Closing composes cards with empty focus, and its fingerprint omits the focus input.

**Chains side by side.** Plus runs `summaries` and, when enabled, world `cards` alongside `profiles`
through the `alongside` flag on the pipeline's steps (the runner hook is in the conflict surface);
`openings` starts once all three have finished, and `closing` waits for it. The three chains share one job progress field, so the displayed phase can
jump. On pause or failure the sibling chains settle first and their saved units are reused on resume.
Learned timings stay per step, so the summed build estimate can overstate elapsed time.
Two chains can pass the budget and ownership checks at the same moment; the same race exists inside a
pooled step, the overspend is bounded by one request per chain, and the checks are upstream's code.

**People cap and strand readiness.** Fiction people requests budget 4,000 output tokens plus the
existing 4,096 reasoning headroom. Strands lead profiles, summaries and enabled world cards after the lines step.
Profiles wait for their chapter's placement or skip before fingerprinting and include strand answers
and skips through that chapter in their fingerprint. World cards wait for every strand placement or
skip before enumerating units and fingerprinting the full timeline, then can run while profiles or
summaries are still active. Their unit list can depend on era changes.
Both waits poll for progress and exit on abort, a terminal strands request failure,
or two minutes without activity while no strands request is in flight. Timeline reads reuse
the replay of settled chapters and recompute provisional placements for the remaining chapters.
Card replay keeps its applied state when the timeline values it already used still match.
Card rows print their text fields in jsonb key order (shorter key first, then by name), so a
card replayed from cached results and one replayed from fresh results produce the same request
and fingerprint.
Plus consumes names results in text passage order, with unknown passage IDs last in sorted order,
so parallel completion and cache lookup produce identical inputs. Review fallback batches all settle
before review rethrows the earliest rejection, preserving provider and quota pauses when they fail first.
The pipeline name and step versions stay stable.

**Seeded bench replay.** The Plus replay bench takes `--seed STEPS_OR_JOB` to load an earlier volume's
closing state and compares card sections and events for seeded runs. On the server, the same Plus
series feature resolves the stored predecessor for full and cut builds. Seeded cut and focus builds
run series identity and emit series metadata. Cut and focus builds have no closing unit, so they
publish no series state.

People requests reserve up to five earlier-book events, including at most two major events,
inside the 15-event and eight-major caps. The window ranks earlier events by routed chapter IDs
in participants and places, then visible fact causes, open thread ends and recency. Each new series
event requires a listed `follows` link or null. New series looks, nature and identity facts
require `because` with a listed event reference, a same-answer position such as `new 1`, or null.
In series requests with events, events come before people (schema order, closing line and worked
examples). Event labels are strings: `E<n>` for current-book events and `P<n>` for earlier-book events,
used by both `follows` and `because` (`because` also takes `new <n>`). Legacy integer references to
current-book events are still read, and unknown labels are counted separately. Earlier-book event lines
print `P<n> (Book <b>)` with no chapter. The cause rule cites only non-claim events that happen to
the owner or are their own act. Earlier-book causes must name the owner in the event text.
Current-book events can also qualify when the first routed participant is the owner. Before adding
a new looks fact, the row rule retires the looks facts it replaces and any passing states, carried
ones included. A followed earlier event leaves
the prompt window unless a visible fact cites it. The standalone people prompt is pinned by a snapshot
test (`plus/card/people-prompt.test.ts`).
Series `follows` defaults to null and links only direct continuations. Each target can be followed once per unit; `repeat-follows` drops the duplicate link and keeps the event. The changed prompt invalidates cached people steps through their existing fingerprint.
Same-answer links become recorded event references if the event passes the guard and involves
that person. Accepted causes carry into cards and closing state.
A matched returning narrator carries their card from the opening when the book establishes the
identity without a discovery. Discovery and guise reveals retain their dated openings.

**Chapter-grounded portraits and descriptions.** Full fiction character openings follow the
identity sentence with an optional defining sentence and up to three other points. The deed window
holds up to 40 unique timeline notes, key events and identity facts. Points can also cite live nature
and bonds at the unit where each fact was first recorded. The prompt uses present-day facts once the
main story has shown the character and compares them with up to eight others. Chapter scenes show
pronoun and manner. Sentence checks and scene excerpts use the book lexicon's honorifics.
Trimming a line that is too long uses the same splitter (`profile-length.ts`), so neither a title nor
initials such as U.S. end a sentence.
Identity facts covered by the current line stay out of the deed window. Points that repeat that
line or retell a cited deed are dropped, and overlapping citations from the same chapter
collapse to one. The defining sentence cites only identity or past deeds. Each point needs at least
one citation unused by the defining sentence or an earlier kept point. A unit-level check drops
points whose evidence does not support them, in batches of 40, and points it could not check. The writer
offers up to five points and the first three that pass are shown, so a rejected one leaves no gap. A point that only repeats a listed trait or bond, with no deed behind it, is dropped
(`point-restates-list`), because the card already shows it. A new opening with only its background sentence left
(`thinOpening`) fills an empty place but does not replace a fuller one. It names
the unsupported words, and a reply that is malformed or names an unknown item is asked for once more.
The first opening needs at least three facts and deeds combined. An existing opening refreshes once
list changes and newer unique deeds total three, or after one new weight-3 event for the character.
The second needs only one change, because the first rests on a first meeting and may have yielded
nothing. An identity fact counts once towards these totals. The people step decides from the facts alone which openings a chapter calls for
(`unitOpenings`) and stores `opening` on the change; `CardState.opened` dates it for the next refresh.
The `openings` step (`card/openings.ts`) writes and checks them once every people chapter is stored,
one unit per chapter that has any, in any order. No people prompt reads an opening, so prose never
holds up the chapter chain. A character later marked invented therefore starts that part of the card
without the old opening in the prompt. A new opening replaces the old one when it is written. Only a death, a
reveal or a move to the earlier time removes one before that. When the main story turns out to be the past
(a strand rebase), everyone keeps their opening and whoever returns is due a new one, and while the only evidence is past deeds
the old one stays. Its fingerprint digests the facts up to its own chapter in one pass, so it does not
depend on the `profiles` step: a change in a later chapter keeps the openings before it. Assembly, series closing and bench replay apply these results right after
the people results. Bench exports from before the step replay from the people results, but their replies
have no points or checked claims, so ordinary openings are left out and only persona portraits return.
Carried deeds, nature and bonds stay available for citations. Requests mark them `earlierBook`
without a chapter and tell the model they precede every numbered chapter. The people guard is
version 25 and the openings guard version 4.
Intro versions keep the plain paragraph and optional points with evidence anchors for the reader's
info popover. Replay retains the first five and newest twenty distinct notes per character for
portrait requests. Series closing state carries only the opening prose. Persona portraits keep
their existing format.

World-card descriptions allow up to 110 words across one to four sentences and read up to six
lines from the current chapter that name the entry. Full world cards (place, group, object, idea,
event, no guise) get a separate description call after the world-card call
(`card/world-description.ts`). It runs when the world call wrote a draft intro, which goes along as input because facts it states were dropped
from the lists, when the card has none yet, or after three changed facts. Level, rank and upgrade
progress is filtered out of its line and facts unless the entry is about levels. A card that needs
a timeline role waits for it. The answer passes the portrait guard with the entry's own name words
left out of the narration overlap. A narrated sentence after the opening one is cut; a narrated
opening fails the answer. Places also reject chapter references. A rejected answer keeps the draft
minus its narrated and progress sentences (`keptDraft`), or no intro when its opening fails, and
stores its input fingerprint (scenes excluded) in `rejectedPortrait`, so the same input is not asked
again. In a series, the carried description goes along as
`previousDescription`. The viewer shows the newest line, not the composed profile, when a card has
fact sections but no intro, and the star map panel stops at Now.

Standalone full fiction people cards keep up to three twelve-word Identity facts that the opening
line does not already tell, and six in all, so a defining fact revealed late still fits. In a seeded
series book, the limit applies to the prompt window. Keyed facts are also window-limited in all
books. Carried facts rotate through a reserved window slot when the list overflows. Looks and nature
show every eligible fact up to twice the field cap. Partial overlap leaves the old fact live. Distinct
facts are added alongside it, duplicates are dropped, and restatements reinforce it. A duplicate must
also share a third of the longer fact's words, so two events around one named thing both stay. A restatement
requires one content-word set to contain the other and the shared words to cover at least 70% of
the larger set. Old facts end only through an explicit `gone`. A restatement after `gone` keeps the
fact's provenance, and a newly verified cause takes precedence over an inherited cause. A late
series match reconciles the carried facts with the matching in-book card instead of appending copies.
The facts use the
tagged lists, replay and closing state, so a line rewrite leaves them live. Format 1 emits
Identity before Appearance.

**Client series display.** The web Story Guide lists Identity first with the same fact styling as
Appearance and shows origin and reinforcement marks on visible
facts and lines, shaping events under their facts, and prior-book threads in Now and the timeline
at the existing event cut. The header summarizes seeding and skipped volumes. The display lives
in the fork-owned Story Guide tab and uses the optional format 1 fields. Current-volume reinforcement
marks are dated, limited to the newest 20 per fact, and counted at the reader's cut.

**Snapshot runs.** `STORY_GUIDE_SNAPSHOT_THROUGH_SECTION` configures an inclusive spine cut for
Plus, with the whole book used when unset. The cut source keeps the full book's key for the
existing reader and job lookups. The build logs the cut, uses only the retained sections, and
stores a distinct pipeline name and proportionate coverage. Snapshot builds publish to the usual
story-guide artifact slot, so use them on a bench server. Returning to full-book mode marks the
snapshot outdated. From `server/`, run
`node --import tsx src/modules/fork-story-guide/plus/bench/cut-pairs.ts A.json B.json '{"s":1,"o":0}' 12 SEED BOOK PREFIX`.
The tool ranks shared visible entities by A's passage count, uses a visible name for the label,
skips pairs with two empty descriptions, and uses `BOOK` for both the ID prefix and book label.

The snapshot pair tool accepts two optional trailing `legacy` or `card` arguments, one per
input. Legacy uses composed prose. Card renders visible sections and key events.

**Removal.** Restore upstream's providers in `story-guides.module.ts` as described in the
pipeline switch section. Revert the AI job selection and model-choice hooks listed in the conflict
surface, then delete the Plus directory and the selection files. Move the build-stats providers and
hooks if keeping build stats. Remove the settings UI and the `ai.fork.story-guide` managed row if
discarding the setting. Format 1 Plus artifacts remain readable and appear outdated under upstream.

### OpenRouter request overrides

`STORY_GUIDE_OPENROUTER_OVERRIDES` is an optional JSON object keyed by base model ID. The
Selection module registers it at startup. Invalid JSON or an invalid override shape raises a
`RangeError` during config load. The fork helper `ai/adapters/fork-openrouter-overrides.ts`
applies matching entries to OpenRouter chat requests after native routing decisions. Provider
keys overlay the adapter's provider object. A reasoning object replaces an existing reasoning field.
Both fields respect the adapter's retry omission set.
The lookup ignores a model's variant suffix and the request sends the original model ID, preserving
step fingerprints. With the variable unset, Selection prefers `relace/fp4`, then `wafer/us` for
`z-ai/glm-5.3-flash`, with provider fallbacks enabled. This applies to every OpenRouter feature
using that model. The variable replaces the defaults entirely and `{}` disables overrides.
Selection logs the configured model IDs at startup. An unregistered Selection module leaves the hook inert.

Plus fiction passage reads budget 6000 answer tokens and review budgets 8000, each with the
existing 4096-token reasoning allowance. A whole-cast review that exceeds its token allowance,
or answers with invalid JSON twice, retries in parallel with upstream's name-aware batches and waits
for all batches to settle before propagating a failure. A review reply cut short with at least 90%
of its output spent on reasoning ends the job with the fork failure reason `thinking-limit`, without
splitting: smaller batches do not stop a model thinking past its allowance (seen with GLM Flash on
effort low, 2026-12-11 and 2026-12-19). The Story Guide card and Jobs area tell the admin to lower the
Careful model's effort or choose another model, then dismiss the job and build again. Try again keeps
the models and effort recorded on the job's first claim, so it would fail the same way; a new build
records the slots afresh and reuses every cached step, since the failed review left no cached result. Anthropic reports no separate reasoning count, so
there the reply still splits. Both steps keep their existing fingerprints.

`thinking-limit` hooks these upstream files. Measured with `git diff -w --numstat` on 2026-12-19:
the feature column against `HEAD`, the total against `upstream/main`.

| Upstream file                                                     | Feature added / removed | Total added / removed | Hook                                                          |
| ----------------------------------------------------------------- | ----------------------: | --------------------: | ------------------------------------------------------------- |
| `packages/types/src/ai-jobs.ts`                                   |                   1 / 1 |                 1 / 1 | `thinking-limit` in `AI_JOB_FAILURE_REASONS`                  |
| `client/src/features/story-guide/lib/story-guide-presentation.ts` |                   3 / 0 |                 3 / 0 | `thinkingLimit` notice kind, failed-reason map, settings hint |
| `client/src/features/story-guide/lib/story-guide-card-view.ts`    |                   2 / 0 |                 2 / 0 | Card short reason                                             |
| `client/src/features/story-guide/lib/story-guide-copy.ts`         |                   2 / 0 |                 2 / 0 | Card sentence                                                 |
| `client/src/features/jobs/lib/job-copy.ts`                        |                   1 / 0 |                 9 / 7 | Jobs area reason                                              |
| `client/src/locales/en.json`                                      |                   3 / 0 |            3158 / 161 | Three `thinkingLimit` / `thinking-limit` strings              |

## Remote read-aloud worker: local work folders

A native worker on another machine (an Apple Silicon Mac for MLX) shares the job folder with the server
over the network. STAlign makes many small reads and writes there, and each one costs a network round
trip: over Wi-Fi SMB a file create measured 58 ms against 1 ms locally, so a job ran about 5x slower
than on local disk even with bulk copies at 125 MB/s. With `READ_ALOUD_LOCAL_WORK_ROOT` set, a job runs
in `<localWorkRoot>/<jobId>` (split audio, emissions, intermediate EPUBs, stage markers; scratch is
upstream's `<tmp>/read-aloud-worker/scratch/<jobId>` since 2026-11-19, and `tmpDir` defaults beside the local work root) and
only what the server reads is copied into the shared job folder after validation, each file under a
`.partial` name first: `output.epub`, `report.json`, and `processed-audio/`, which edition sync's capture
hashes into the timing index (`edition-sync-index-store.service.ts`). Audio chunks whose size and
modification time match the shared copy are not copied again. The shared `output.epub` and `report.json`
are deleted when a run starts, as the runner does before aligning without local work, so a failed rerun
never leaves the last run's output behind. The event sequence file stays in the shared folder: the
server drops events numbered below what it has seen, and the local cache may be cleared. If the server ever
reads another file from the job folder, add it to `publishOutputs` too. Unset (the default, and the Docker
image) behaves exactly like upstream. The temp folder defaults beside the local root instead of the
shared one.

A local folder is pruned in the background when a later job starts and its shared job folder is
definitely gone (`ENOENT`), never while the shared root itself is missing (an unmounted share) or a
check fails for another reason. The disk check also covers the shared folder, which must hold the
processed audio and an output EPUB that carries it again. The same-folder check and the startup guard
on the temp folder both see through links. An edition-sync rebuild's `index.epub`, which the
server writes into the shared folder, is copied in before the runner starts; a missing one falls back to
full alignment as before, and an earlier attempt's local copy is deleted so it cannot stand in.

**Owned (fork-only) files:** `workers/read-aloud/src/local-work.ts`, `workers/read-aloud/test/local-work.test.mjs`.

| Upstream file                         | Hook                                                                                                                                                                                                            | Footprint |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `workers/read-aloud/src/config.ts`    | `localWorkRoot` field and env parse (`sameFolder` through links); temp folder defaults beside it                                                                                                                | ~18 lines |
| `workers/read-aloud/src/protocol.ts`  | `publishDir` on `RunnerJob`                                                                                                                                                                                     | 2 lines   |
| `workers/read-aloud/src/jobs.ts`      | `runFolders` in `resolve`, `prepareLocalRun` before the job folder is created, seq file in the shared folder, `publishDir` to the runner, a shared-folder disk check (`publishDiskBytes`), a `<work>` redaction | ~35 lines |
| `workers/read-aloud/src/server.ts`    | the startup temp-folder guard also covers `localWorkRoot`                                                                                                                                                       | 2 lines   |
| `workers/read-aloud/src/runner.ts`    | `publishOutputs` after `validateOutput` in both validating stages                                                                                                                                               | 3 lines   |
| `workers/read-aloud/test/helpers.mjs` | passes `localWorkRoot` through to the test worker config                                                                                                                                                        | 1 line    |

**Deploying a remote worker** (what a Mac worker for an Unraid server needed): the server sends absolute
paths and the worker compares them as written, so the library (`/books`) and the job folder
(`/data/read-aloud/jobs`) must resolve on the worker machine. Since 2026-11-19 upstream's
`READ_ALOUD_PATH_MAP` translates the server's paths to local ones, so the macOS `/etc/synthetic.conf`
links to the SMB mounts are no longer needed. Samba must write as the container's `PUID`
(`force user`). macOS SMB multichannel (`mc_on=no` in `~/Library/Preferences/nsmb.conf`) cut uploads
to 4.5 MB/s over Wi-Fi; turning it off restored 125 MB/s.

## Read-aloud audio splits (align patch)

STAlign splits a long audiobook into pieces of at most two hours, and the read-along EPUB carries those
pieces. Every client that maps the read-along onto the source audiobook (upstream's `buildAudioTimeline`,
Absorb) lays the pieces end to end, so a piece must start in the source exactly where the ones before it
end. `@storyteller/align` 0.2.19 (and 0.2.16 and 0.2.17 before it) breaks that in four ways, all fixed by
`patches/@storyteller__align@0.2.19.patch`:

- A cut found by voice activity (`getSafeRanges`, a file or chapter longer than the limit) ended the
  piece at the start of the longest pause and began the next at its end, so the pause was dropped:
  1.015 s and 2.127 s by the second and third piece of book 3308 (a 21,092 s single-file m4b). The cut
  is now the middle of the pause, shared by both pieces, as STAlign's chapter-mark cuts are.
- `splitFile` stream-copies (`-c:a copy`), which keeps whole packets, so a piece ran past its cut to the
  end of the packet and the next piece repeated that audio: half a frame per cut on average, at every
  chapter cut. It adds up: Century Rain (12 kHz AAC, 389 chapter cuts) was 16.3 s late by its end.
  `processFile` now moves each cut shared by two stream-copied pieces (cuts closer than 1 us count as
  shared) to the nearest packet boundary (`snapToPacketBoundary`, one ffprobe per shared cut, measured
  from the file's own start time; a cut in the last packet moves to that packet's start) before
  splitting and before writing the `.source.json` that records it. A file's first start and last end
  stay put, re-encoded pieces are not snapped, and a chapter that snaps to nothing is skipped without
  breaking the chain. ffmpeg copies packets for `to - ss` in whole microseconds, so `splitFile` rounds
  `-ss` up and `-to` down.
- A PCM demuxer hands out packets from wherever it seeks, so a WAV's packets share no grid to snap to
  (a 600 s WAV with five cuts overran by 275 ms), and a copied FLAC piece keeps the whole file's sample
  count in its header, so three pieces of a 250 s FLAC each claimed 250 s. `splitFile` re-encodes a
  file whose only audio stream is PCM or FLAC to the same codec instead, which is lossless, and each
  shared cut moves to the nearest sample (`snapToSample`): ffmpeg turns `-to` into a duration from
  the first sample it keeps, so a cut between samples dropped one. The pieces' samples are the
  source's, byte for byte. A file with several audio streams keeps the copy.
- ghost-story's VAD decodes into a scratch file named after `Date.now()`, and the files of a book look
  for chapter-cut silences at the same time, so two calls in one millisecond read or delete each other's
  audio: a four-file chaptered book failed 11 runs in 15 with "No RIFF id". `findSilences` now cuts its
  window and runs VAD one call at a time, so a book of many files also holds one window at a time, and
  a cancelled job starts no queued call.

If snapping the cuts of a file would leave a piece ending before it starts (cuts on both sides of a
gap between chapters can snap to the same point), that file is cut unsnapped, with a warning.

Stream copy stays (rather than re-encoding every piece or not splitting) because it is lossless and
fast, and with packet-aligned cuts it is exact. A copied MP3 piece has no gapless header, so it decodes
LAME's 529-sample delay (12 ms at 44.1 kHz) before its audio; the pieces still line up end to end. Not
fixed and older than the patch: on a source whose audio starts after zero, STAlign ends the last piece at
the metadata duration, about one frame short of the decoded end; on a raw ADTS `.aac` file the last
piece stops at an estimated duration, short of the real end; and a copied MP3 piece can open with up to
two frames of silence at a cut, because MP3 frames borrow data from the frames before them.
`AUDIO_PREPARE_VERSION` (in the fork-owned `xhe-aac.ts`) went to 4 so cached splits are redone; a
read-along generated before this keeps its drift until it is regenerated. BookOrbit's own timing indexes
place each piece at its recorded start for playback (`buildIndexNarration`). Progress sync with the index
as overlay source still lays the pieces end to end through upstream's `buildAudioTimeline`, so it keeps
any drift a piece carries; moving it onto upstream's `buildMappedAudioTimeline` is an open adopt (see the
2026-12-06 merge log).

Since upstream `8ce8bae54` the server maps BookOrbit-generated read-alouds through each piece's recorded
source range (`read_aloud_jobs.audio_source_map`), which fixes dropped pauses and packet overrun for
server sync on jobs that have a map. The patch stays: Absorb and other EPUB 3 players lay pieces end to
end, jobs without a map and upstream's legacy recovery (pieces must sum to each file within 1 s) still
depend on continuity, timing-index sync is end to end, and the VAD scratch-file race has nothing to do
with sync. The patch keeps track names (`NNNNN-NNNNN.ext`) and `.source.json` ranges in the shape
upstream's `parseSourceTracks` reads.

**Owned (fork-only) files:** `patches/@storyteller__align@0.2.19.patch`,
`workers/read-aloud/test/split-continuity.test.mjs`. Its cases: pause cuts, chapter cuts, a chapter
shorter than a frame, a long chapter cut at a pause, a chapter after such a cut, a mark in the last
packet, audio starting after zero, copied CBR MP3, PCM WAV and FLAC (both compared sample for sample),
a file with two PCM streams, cuts around a gap between chapters, and a book in four files. Each piece is
checked against the source by cross-correlation within 2 ms, and so is its recorded start. A further
case, VBR MP3 (which STAlign re-encodes, so the patch does not touch it), is a regression guard only. All
of them are skipped where ffmpeg is missing.

| Upstream file                   | Hook                                                 | Footprint          |
| ------------------------------- | ---------------------------------------------------- | ------------------ |
| `pnpm-workspace.yaml`           | `patchedDependencies` entry for `@storyteller/align` | 1 line             |
| `pnpm-lock.yaml`                | the patch hash on the align entries                  | generated, 3 lines |
| `workers/read-aloud/Dockerfile` | build fails if the deployed align lacks the patch    | 7 lines            |

**Merge hazard:** the patch is pinned to `@storyteller/align@0.2.19`. When upstream bumps align, the
install fails until the patch is redone with `pnpm patch` on the new version (0.2.16 to 0.2.17 and 0.2.17 to 0.2.19 carried
over unchanged once the `@storyteller-platform/` import scope in the context lines became
`@storyteller/`), or dropped if Storyteller fixed all of it. Run `split-continuity.test.mjs` against the
new version without the patch first, and update the Dockerfile check's path and message with it.

## Security version bumps

`pnpm-workspace.yaml` raises upstream's `ws` override from `^8.23.3` to `^8.23.4` (2 January 2027), and
`pnpm-lock.yaml` was regenerated for it. 8.23.3 has CVE-2026-162250 and CVE-2026-162251, both high, and
the image scan refuses to publish with them. No code changed. Drop this once upstream's override is at
8.23.4 or later.

## Investigated and rejected - do not re-chase

Each of these was analysed and deliberately left alone. Re-attempting them wastes time.

- **Common chapter-mark lock order** - upstream's scalar and series-only edit paths take locks in
  opposite orders. A common order would require editing upstream writers.
- **`audio.extractor.ts`** - 188 raw but only **26 semantic**. Upstream already owns the
  ASIN / `audible_asin` / `librofm_isbn` extraction and all audiobook parsing. The sole
  fork change is removing upstream's `try/catch` so ffprobe failures propagate instead of
  being swallowed (deliberate: "propagate audio probe failures"). **Nothing ABS-specific
  to extract**; a seam would add surface.
- **`scanner/scanner.service.ts`** - a first metadata-source-provider seam was built,
  measured (211 -> 251), and reverted on footprint. A redesigned variant
  (`EXTRA_METADATA_SOURCES` + `importProvidedCover`) was later landed anyway by the
  footprint-reduction work; after the v2.10.0 merge it measures **287 semantic** and is
  still the largest hook. Correction (2026-09-16): the `sidecar*` identifiers it carries
  are **upstream vocabulary** - `library.constants.ts` lists `sidecar` in
  `LIBRARY_METADATA_PRECEDENCE_DEFAULT` and upstream never implemented that slot - so
  they are not fork identifiers and principle 4 is not violated; the file has zero
  `audiobookshelf` / `abs` tokens. Upstream shipped nothing to `scanner/` or `metadata/`
  in v2.8 to v2.10, and its only cover registry (`COVER_PROVIDERS`) is a remote-search
  interface with a closed key union, so no upstream change enables a shrink. Status:
  **Phase B item**, fork-internal only: collapse the `refreshCovers` fan-out behind one
  fork-owned helper (about -20) and move `importProvidedCover`'s body into a metadata
  service (about -60 out of this file). Do not add to it in the meantime.
- **`hardcover/hardcover-import.service.ts`** - resolved by the v2.7.0 rebase. Upstream
  extracted its own scoring into `hardcover-import-fuzzy-index.ts`, so the fork's moved
  helpers now live in the fork-owned `common/utils/fuzzy-match.utils.ts`, imported only by
  ABS matching. Its `normalizeIsbn` was deleted on 2026-10-30 in favour of upstream's
  `text-match/isbn-normalize.ts` `normalizeMetadataIsbn`. `hardcover-import.service.ts` is byte-identical to
  upstream again and the old delete/modify merge hazard is gone. Re-checked 2026-09-16:
  thresholds are still byte-identical to upstream's, but upstream exports only
  `HardcoverImportFuzzyIndex` (a whole-library inverted index over `PreparedText`
  structs, single best match above a fixed confidence) and no pairwise string helpers,
  while the three fork call sites score pre-narrowed candidate batches (one scores series
  names). **Not substitutable; the copy stays.** It now carries upstream's
  `MAX_MATCH_TEXT_LENGTH` input cap, which the copy had missed. Re-check on each merge.
- **`audiobookshelf/audiobookshelf-cover-refresh.service.ts`** - was a copy of upstream
  `BookService.bulkReExtractCover`; since the v3.1.0 merge it is a **wrapper**. Upstream's per-medium
  re-extract plus its slot reconciler (which fills empty slots from folder images) already covers a
  sidecar ranked below embedded, so only books whose library ranks the sidecar **above** embedded are
  taken out of upstream's run and applied here, in bounded-concurrency batches. Delete it the day
  upstream lets a folder image outrank embedded art.
- **`monitored/monitored-exception.filter.ts` cause-chain walk** - duplicates the one-hop
  unwrap in upstream `common/utils/db-error.utils.ts`, but hoisting a shared
  `findPgErrorCode()` into that upstream file would add ~10 upstream lines to delete 25
  fork-only lines. Net loss on the surface that matters; rejected.
- **Upstream `AudiobookEbookProgressSyncService` vs the alignment overlay** (re-checked 2026-10-30,
  after the same-record switch). Both now work inside one book. Upstream maps audio through the
  read-along's SMIL playlist, refuses pairs whose durations differ by more than 5%, and writes every
  EPUB of the book (the read-along first, then plain copies, with a full CFI). The whisper overlay
  aligns the plain EPUB with no overlay and writes percentage-only projections. When a book has both,
  they would target the same plain-EPUB row, so the pair service reports no whisper pair for any book
  that holds a media-overlay EPUB, whatever its read-aloud sync mode, and the resolver
  also returns nothing when the opened file is not the aligned plain EPUB. Upstream's exact mapping
  owns every book with a read-along. **Not substitutable:** whisper exists for books with no
  read-along at all.
- **Upstream `TtsTextExtractorService` vs `EpubService.extractSpineText`** (checked at the v3.0.0
  merge). Upstream's extractor serves one chapter per call (it reopens the zip each time), is not
  exported from `TtsModule`, and splits text with `htmlToBlocks`, whereas alignment matching reads
  the whole spine in one pass through `extractVisibleText`. Swapping normalizers would shift every
  stored anchor. **Not substitutable; the seam stays.**

## Where the remaining work is

Re-measured 2026-10-30 on the v3.6.0 merge tree (`git diff -w --numstat --diff-filter=M upstream/main`,
locales, docs, JSON and tests excluded): modified upstream source files carry 9359 semantic lines
across 192 files for all overlays (2026-09-16: 1607 across 80 for three). The growth is mostly the
book-request work (Shelfmark, batch grab, release inspection), the command palette and the narration
player, not seams: four seams remain after the two edition-link seams were deleted. The largest are
the vendored `client/public/assets/foliate/epub.js` (671), `request-fulfillment.service.ts` (441),
`useMediaOverlay.ts` (435) and `request-import.service.ts` (402). Of the overlay hooks this document
tracks, `scanner.service.ts` (324, Phase B, fork-internal shrink only) and `metadata.service.ts` (149,
cover precedence) are still the largest; the monitored Hardcover client additions (231 + 126 types)
come next and are generic GraphQL.
The rest is genuine core coupling - progress sync into reading state, provider-ID unions,
registration lines - plus the propose-upstream queue below.

If a future ABS feature needs to reach into an upstream file, apply the principle above:
prefer a generic hook, and **measure `-w` before and after** to confirm it actually
shrinks the footprint.

### Propose upstream (each deletes fork lines for good)

- Kepubify rebuild recipe (the fork's 2026-11-19 Go 1.27.4 binaries were taken upstream byte for byte
  on 2026-11-24, so there is no divergence): kepubify commit
  `9546034bc023891af5ce30709de6ae2dcf264628`, `go get golang.org/x/sync@v0.24.0
golang.org/x/text@v0.43.0`, then `CGO_ENABLED=0 go build -trimpath -ldflags="-s -w"
./cmd/kepubify` per target (`GOARM=7` for linux-arm). Reuse it if a Go CVE fails Trivy before
  upstream rebuilds. On 2026-12-19 six Go 1.27.4 net/http, multipart and proxy CVEs went into the
  fork's `.trivyignore` instead, expiring 2027-01-19. Upstream added its own `.trivyignore` in
  `f8d0e9c41`, so the next merge keeps both files' entries.
- `Dockerfile`: `'sqlite-libs>=3.54.1-r1'` in the runtime `apk add` (2026-12-16, CVE-2026-119586). The build
  fails instead of reusing a layer with the old package. Drop it when the base image moves past that version.
- `client/src/features/book/components/BookListRow.vue`: one line, `:frame-aspect-ratio="coverAspectRatio"`
  on the row's `BookCoverArtwork` (2026-11-19). Upstream sizes the list row's cover box from the book's
  own ratio but lets the artwork fall back to the library's, so a 2/3 cover in a square-cover library is
  drawn at two-thirds width in the natural-bottom display mode. `BookCoverCard.vue` already passes the
  ratio. Drop the line when upstream fixes it; `BookListRow.spec.ts` has the case.
- `client/src/features/jobs/components/JobTableRow.vue`: +23/-1 lines and four `jobsArea.*` keys in
  `en.json` (`open`, `review`, `openOn`, `reviewOn`), 2026-11-19. A Jobs row in Needs you, Failed or Paused
  that offers no action but has a subject URL shows a Review (Needs you) or Open link-button in the lead
  slot. Upstream's request-download and read-along Needs-you rows have no action by design (review lives
  on the request or book page), so the row only led on through a title that underlines on hover. Client
  only, navigation only. Drop it when upstream adds an equivalent; `JobTableRow.open-link.test.ts` has the
  cases.
- `scanner.service.ts`: the `!selfWriteInProgress` guard the fork adds to steps 3c/3d/3e;
  upstream applies it to 3a/3b and states the rule in its own comment.
- `metadata.service.ts`: `!= null` instead of `!== undefined` for `audibleId` /
  `librofmId` so an automated `null` cannot clobber a higher-precedence ID, and
  `tags` / `isbn10` / `isbn13` parity in `persistAudioMetadata` via upstream's `replaceTags`.
- `dashboard-widget.service.ts`: subscribe to `book.status-changed` and bust the user's live
  scopes. (`clearForScopePrefix` itself shipped upstream in v3.0.0 and the fork now calls it.)
- `client useBookProgressRefresh`: pass the event to the callback; the fork's detail tabs
  would then filter by `bookId` again instead of relying on the debounce.
- `achievement-events.service.ts` / `koreader.service.ts`: the `occurredAt` widening, and
  the `audiobookshelf` member of the progress-source enums.
- `audiobook.service.ts`: emit `book:progress-changed` from `putPlaybackState`; upstream's
  web reader already emits it for ebooks. Since 2026-11-24 upstream emits a narrower
  `audiobook.progress-changed` there (StoryGraph only); the alternative is to point Hardcover,
  achievements and `scan.gateway` at that event and carry `bookFileId` in it.
- ABS pull: it calls `syncEbookProgressForAudiobookPlayback` and emits `book:progress-changed`, the
  same pair upstream's player does; if upstream ever emits from `putPlaybackState`, both fork emits
  can go.
- Read-aloud worker: `READ_ALOUD_LOCAL_WORK_ROOT` (local work folders for a worker on another
  machine). Any remote native worker hits the per-file network cost; upstream owning it deletes
  `local-work.ts` and the six hooks.
- `patches/@storyteller__align@0.2.19.patch` (also to Storyteller, which owns the code): split
  pieces that keep the pause at a voice-activity cut, cut on packet boundaries (on samples for PCM) and
  run VAD calls one at a time, so the pieces laid end to end match the source audiobook. Upstream's own
  `buildAudioTimeline` drifts without it.

### Edition sync content-file trigger dependency

The edition-sync bootstrap owns `edition_sync_book_files_changed` on upstream `book_files`.
It depends on `book_id`, `role`, `size_bytes`, `mtime`, `file_hash`, and `absolute_path`.
An upstream rename must be reflected in the bootstrap SQL or bootstrap fails loudly.
Content mutations flag only the affected books; the library catalog listener is removed.
`on_files_changed` chooses the next scheduled run (default) or immediate pinning after a
10-minute quiet period. Changed sources discard cached worker work before a fresh claim.

### Edition sync metadata-only source changes

Provenance stays jsonb version 1, with optional `epub.chapterFingerprint`,
`audio[].audioFingerprint`, `chunks[].audioMd5`, and rebuild `chapterFingerprint`.
No schema changes are needed. The scheduler shares a 10-second content-check budget across each
tick; sync lookups never invoke ffmpeg and return off while a fingerprinted mismatch awaits verification.
The server uses typed `audioToolsConfig.ffmpegPath`; STAlign and the worker use ffmpeg on PATH.
The DB provenance owns refreshed source file metadata while the zip retains its capture snapshot.
Verification compares immutable alignment fields, source IDs and fingerprints across both copies.

`workers/read-aloud/src/rebuild-metadata.ts` runs STAlign upgrade and cheap markup and replays
the supported OPF delta onto the current source. Markup preserves the full-run serialization of
image-only cover pages while retaining their current image links. Chapter hrefs and IDs must agree.
Rebuild replay also compares STAlign's chapter classification, so classifier inputs outside chapter
bytes fall back to a full run if the classification changes. Audio-only added chapters alter both
spine and navigation and can derive titles from audio metadata; these, unknown manifest deltas,
and ID collisions fail closed to a full run. The worker ZIP and XML dependencies resolve through
the pinned STAlign/EPUB packages, so recheck their APIs and upgrade/markup/align behavior when
updating those packages. Old indexes retain exact size/SHA256 chunk and source-entry CRC checks.
Metadata replay also requires the fork worker health capability `rebuildMetadata: true`.
An older worker's `rebuild: true` alone is insufficient because its request validator drops the
new fields and could otherwise publish the stored OPF after the DB provenance was refreshed.

The metadata-only shortcut depends on upstream `server/src/modules/file-write`:
`epub-format-writer.ts` and the cover handler touch only the OPF, cover image and
cover page, leaving text-bearing chapter documents byte-identical;
`audio-metadata-embedder.ts` remuxes audio with `-c copy`. If upstream starts rewriting
chapter documents or re-encoding audio, metadata saves will re-index again.
The server and worker audio fingerprint helpers are twins and must change together.
The chapter fingerprint is implemented twice (cheerio on the server, xmldom in the
worker). Both implementations must pass the shared parity fixture at
`workers/read-aloud/test/fixtures/chapter-fingerprints.json`.

**Generated read-aloud hashes (since the 2026-12-06 merge).** Upstream's generated sync
(`resolveReadAloudSourceTimeline`) needs every audio file's current `file_hash` to equal the completed
read-aloud job's `input.sourceHashes`; any metadata write changes `file_hash`, so a tag save would turn
sync off. Each metadata-only check that moves a file to a new hash appends the old one to that file's
`provenHashes` on the DB provenance (`provenHashesAfter`, last 8, DB copy only; `immutableProvenance`
ignores it): hashes proven to carry the indexed content fingerprint. On every `ensureValid` that returns
true (valid or `metadata_only`), `edition-sync-read-aloud-hashes.ts` passes each fingerprinted audio file
with earlier proven hashes to `EditionSyncRepository.refreshReadAloudJobHashes`: one UPDATE on the
newest completed job of each output file (upstream's `findReadAloudAudioSource` ordering, `DISTINCT ON
output_file_id`), moving an audio hash only from a proven earlier hash to the file's current one, and
only while `book_files.file_hash` still equals it. Nothing is ever written on `content_changed` or
`retry`. Collecting new proof needs the server edition-sync switch on (the scheduler's content check):
with the switch off the scheduler's `tick()` returns before `recheckFlaggedIndexes`, and the book state
read calls `ensureValid` with deadline 0, so a changed source there is only flagged, never
content-checked. Proof already stored is applied on any book state read of a ready index, switch on or
off. A re-index keeps the proof (`carryProvenHashes` in the indexer) for each audio file whose file id
and audio fingerprint match the previous index. Because
the proof persists, two saves before one refresh, or a job that completes after the check (upstream
checks hashes when a job starts, not when it completes) all catch up on the next successful check. After
a failed refresh, or a failed index reread after `metadata_only` (which skips the refresh and still
returns true), the catch-up is the next book state read, whose valid branch refreshes again. A book
with no proven hashes costs no query; otherwise the steady state
is one indexed UPDATE that matches no row and writes nothing. It never throws. This is a fork write into
upstream's `read_aloud_jobs.input`: recheck its shape and `findReadAloudAudioSource`'s ordering at every
merge. Upstream's `generatedTimeline` cache key is built by the fork's `generatedTimelineKey`
(`overlay-source-provider.ts`): job id, `input.sourceHashes`, `audio_source_map.outputHash`, the EPUB
hash and upstream's audio tuples, never `map.tracks`. A job refreshed in place is re-resolved without
waiting for the playlist cache to drop.
Indexes from before this merge carry no `provenHashes`, so a job left behind by an earlier metadata
save stays off until the next read-aloud run. The proof never covers a metadata save on the generated
read-aloud EPUB itself (`audio_source_map.outputHash`), because the index source excludes media-overlay
EPUBs; that save still turns generated sync off until the read-aloud is rebuilt. The audio fingerprint
hashes packets without timestamps, so a timestamp-only remux passes as metadata-only; this refresh
inherits that edition sync behaviour.
