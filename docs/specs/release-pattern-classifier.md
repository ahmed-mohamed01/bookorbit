# Release-pattern classifier (Watchlist)

Status: draft for review, 2026-12-09. No code yet.

## Problem

Last Ride (Expeditionary Force 20) released as an audiobook on 2026-12-08. Hardcover added its
Kindle edition at 21:38 UTC that day, about 7 hours after the release probe had checked the work
and stored the ebook as `unlisted`. The next check was 3 days out, so the ebook was neither dated
nor auto-requested in time. The Watchlist had no idea that Craig Alanson's books almost always
release both formats on the same day, and nothing told it to look again within hours.

The same blind spot has the opposite effect too. `monitoredWorkIsAudiobookOnly` means "no ebook
date yet", so any work whose ebook is a few hours late counts as audiobook-only and gets refused.

This spec adds a per-work **release pattern**. It is a small classifier that says how the two
formats of a work relate. It drives:

1. an **expected date** for the format that is not listed yet, always labelled as a guess;
2. how often `nextProbeCheckAt` rechecks that format;
3. the meaning of "audiobook-only".

Out of scope: these fixes belong to the original session (auto-grab timeouts reported as a
score-floor miss, the fixed 20 s Torznab timeout, the popover lookup not saving what it finds, and
manual ebook requests being blocked). Apple Books is not a signal here, because it carried none of
the four test books.

## Classes

Each class describes how the two formats of one work relate. A class belongs to the work, and each
format row stores it together with its own expected date.

| Class         | Meaning                                                                            | Expected date for the missing format   |
| ------------- | ---------------------------------------------------------------------------------- | -------------------------------------- |
| `same_day`    | Both formats release within 7 days of each other                                   | The listed format's date               |
| `ebook_first` | The ebook leads by more than 7 days                                                | Ebook date + median gap (audio only)   |
| `audio_first` | The audiobook leads by more than 7 days                                            | Audio date + median gap, or print date |
| `audio_only`  | Audio-only **so far**: an Audible Original with no ebook or print edition anywhere | none                                   |
| `unknown`     | No rule below applies, or the history is mixed                                     | none (today's behaviour)               |

`audio_only` never means "never". The Infinite Extent was an Audible Original on 2026-09-10 and got
an S&S/Saga print and Kindle edition for 2027-01-05. Hardcover listed that Kindle edition two days
after the audio release. So `audio_only` means: keep rechecking like any unlisted format, do not auto-request an ebook, and
still allow a manual request.

## Signals

### 1. Audible Original flag (new, cheap)

Checked against `api.audible.com` on 2026-12-09:

- An Original has `program_participation: "Audible Original"`, an SKU starting with `OR_ORIG_`,
  `format_type: "original_recording"` and publisher "Audible Originals". This holds for both
  Exoplanet and The Infinite Extent.
- Last Ride (Podium) has `format_type: "unabridged"`, SKU `BK_PODM_…` and no `program_participation`.
- **`format_type: "original_recording"` alone is not enough.** A Great Courses lecture
  ("The Search for Exoplanets", SKU `BK_TCCO_000418`) has it without being an Original.
- **No new response group is needed.** All three fields come back under `product_attrs`, which
  both `audible-bibliography.provider.ts` and `release-probe/audible-catalog.client.ts` already
  request, on both the single-product and the keyword-search endpoints. (The brief suspected that
  `product_extended_attrs` or `sku` was required. With those groups alone only `sku` comes back.)

Rule: a work counts as an Original when its Audible observation has
`program_participation === 'Audible Original'` or an SKU starting with `OR_ORIG_`.

Plumbing, all in fork-owned files:

- `BibliographyAudibleProduct` (fork type in `audible-bibliography.provider.ts`) gains the optional
  `program_participation`, `sku` and `format_type` fields. Upstream's `audible.types.ts` is not
  touched; it is extended locally, the same way `AudibleCatalogProduct` adds `issue_date`.
- `Observation` gains `audioProgram: 'audible_original' | null`, which `mapAudibleObservations` sets.
- `cluster-merger.ts` sets the work's `audioProgram` when any Audible observation in the cluster is
  an Original.
- A new column `author_catalog_works.audio_program varchar(20)` is added by the bootstrap SQL in
  `monitored-schema.ts` (`ADD COLUMN IF NOT EXISTS`, the same pattern as `audio_cover_url`). It is
  null on existing rows until the next catalog refresh. No Drizzle migration.
- Fallback when Audible is not configured: add `publisher { name }` to `PROBE_EDITION_FIELDS`. An
  audiobook edition published by "Audible Originals" (both Originals show this on Hardcover) sets
  the same flag for the current decision. This value is not stored.

### 2. Hardcover editions (exists, with two fixes)

**Fix A: misfiled ebook editions.** Hardcover tags The Infinite Extent's Kindle edition with
`reading_format_id` 1 (print) but `edition_format` "Kindle". `FORMAT_BY_ID` in
`hardcover-edition-evidence.ts` reads only the id, so the ebook date (2027-01-05) is counted as print
and lost.

- Add `edition_format` to `PROBE_EDITION_FIELDS`, and the matching field to
  `HardcoverProbeEdition`.
- Replace the plain id lookup with `editionFormatOf(edition)`: an edition with id 1 whose
  `edition_format` matches `/\b(kindle|e-?book|epub|nook|kobo)\b/i` is an **ebook**. Every other
  case keeps today's id mapping. Only the "print id, ebook text" case is overridden. Ids 2 and 4
  are left as they are.
- The query slices editions by `reading_format_id`, so a misfiled Kindle edition arrives in the
  `print_editions` slice (limit 15, sorted by `users_count` desc). On a book with many print
  editions, a new zero-user misfile could be cut off. Add one small slice to `EDITIONS_BY_SLUGS_QUERY`:
  `recent_print_editions: editions(where: { reading_format_id: { _eq: 1 } }, order_by: { created_at: desc }, limit: 5)`.
  Hardcover refuses `_ilike` with a 403, so the slice has no text filter: it brings the newest
  print-id editions and the `edition_format` check above picks out the Kindle ones.
  Deduplicate across slices by edition id, so `id` joins the fields too.

**Fix B: print date as an ebook hint.** `PhysicalEditionEvidence` keeps only a count and seeds. Add
`date` and `precision`, chosen the same way `evidenceFor` chooses them (the earliest strong edition
with a precise date). The classifier uses it as described below, and `decideFormat` keeps ignoring it.

### 3. Series and author history (exists in the catalog)

`author_catalog_works.ebook_release_date` / `audio_release_date` already hold the history. Data from
2026-12-09:

- RinoZ: 9 of 9 ebook-first, median gap 132 days.
  - Chrysalis gaps: 85, 118, 132, 252, 356.
  - Book of the Dead gaps: 3, 203, 147, 28.
- Zogarth 68, Matt Dinniman 83, David Weber 259 (median gap, ebook-first).
- Craig Alanson: 22 of 30 same day.
  - Expeditionary Force 14 to 19 gaps: 0, 0, 0, 0, 28, 2.
- Dennis Taylor: same day or audio-first.
- Casualfarmer (Beware of Chicken) gaps: 1, 0, 0, 28, 294, 0.

**Which works count as a pair:**

- Both columns have day precision (`'^\d{4}-\d{2}-\d{2}$'`).
- Both dates are on or before today, and the leading date is within the last 6 years.
- `kind is null` (no collections, dramatizations or split parts).
- `flags` has neither `foreign_language` nor `placeholder`. This drops "Buch der Toten",
  "Chrysalis (German Edition)" and "Expeditionary Force (Polish Edition)".
- The work is not the one being classified.

**Scope and dedupe:**

- History is read per `monitor_author_id`. A monitor belongs to exactly one owner, so this satisfies
  owner scoping. It also keeps out the duplicate rows that come from two owners monitoring the same
  author: Alanson's rows appear twice in `series.txt` for this reason. Never aggregate history by
  author name.
- Within one monitor, deduplicate by `(lower(series_name), series_index)` when both are set,
  otherwise by `lower(title)`. Keep the row with the most recent lead date.

**Reducing the history to a class:**

- The gap of a pair is `audio - ebook` in days. A gap of `|gap| <= 7` counts as `same_day`, more
  than 7 as `ebook_first`, less than -7 as `audio_first`.
- **Series basis:** use the last 6 pairs in the same series (by lead date). It applies with at least
  3 pairs.
- **Author basis:** use the author's last 10 pairs. It applies with at least 3 pairs.
- The class is the majority class when its share is at least 2/3. Otherwise the result is
  `unknown`, and the basis is recorded as `mixed` so the tooltip can say why.
- The expected gap is the median of the winning class's gaps. The window runs from the 25th to the
  75th percentile of those gaps, nearest-rank. Precision is `day` when the window is 14 days wide or
  less, and `month` otherwise.

Worked results:

- Chrysalis: `ebook_first`, 5 of 5. Median 132, window 118 to 252, so month precision.
- Expeditionary Force: `same_day`, 5 of 6. Median gap 0, day precision.
- Casualfarmer: `same_day`, 4 of 6 (exactly 2/3, so it qualifies).

## Decision rules and precedence

The classifier is a pure function `classifyReleasePattern(input)` in a new fork file
`release-probe/release-pattern.ts`, next to `decideFormat`. It **runs after `decideFormat`**, on the
decisions that `applyStickyEvidence` returns. It never changes a decision's status, date or source.
It only adds a `pattern` to each format's outcome and feeds `nextProbeCheckAt`.

Inputs per work:

- the final per-format decisions;
- the work's catalog dates for owned formats, which have no decision because `decideFormat` returns
  `null` for them (see "Owned sibling" below);
- `audioProgram`;
- the Hardcover evidence, including physical `date` and the Hardcover publisher flag;
- the Amazon evidence (whether an ebook swatch exists);
- the series and author history summaries for the work's monitor.

The first matching rule wins:

1. **Observed.** Both formats have a date on a `dated` decision, or an owned format's catalog date.
   The class comes from the actual gap, and the basis is `observed`. There is no expected date.
2. **Print edition** (ebook missing only). Hardcover has a dated physical edition and no ebook
   edition. The expected ebook date is the print date with the print precision, and the basis is
   `print_edition`. The class is `audio_first` when the print date is more than 7 days after the
   audio date, otherwise `same_day`.
3. **Audible Original** (ebook missing only). `audioProgram = 'audible_original'`, and Hardcover has
   0 ebook and 0 physical editions after fix A, and Amazon shows no ebook swatch. The class is
   `audio_only`, the basis is `audible_original`, and there is no expected date. The history of an
   Original's author never applies: Dennis Taylor's same-day history says nothing about an Audible
   exclusive.
4. **Series history**, as described above. The basis is `series`.
5. **Author history**, as described above. The basis is `author`.
6. Otherwise the class is `unknown` (basis `none` or `mixed`). Expected date and cadence behave as
   they do today.

A pattern from rules 4 and 5 sets an expected date only when its direction fits the work:

- `ebook_first` expects an audiobook only when the ebook is the listed format.
- `audio_first` expects an ebook only when the audiobook is listed.
- `same_day` expects either format.
- When the direction does not fit (for example an ebook-first author whose audio came first), the
  class is still stored but carries no expected date.

The existing branch in `decideFormat` that marks the ebook `unlisted` (ebook count 0, physical count
0, audio count above 0) stays as it is. It decides status, and the class decides cadence.

**Owned sibling.** When the listed format is already owned, its decision is `null`, so
`assembleFormatOutcome` builds `siblingDates` without it. The missing format then falls back to the
plain 7-day cadence. Both the classifier and `siblingDates` must fall back to the work's catalog
column for an owned format, so a downloaded audiobook still pulls its ebook onto the daily window.

## Expected dates: labelling and storage

An expected date is a guess. It is **never** written to `release_date`, the catalog date columns,
the overlay or the release ledger. It never moves a format to `missing`, never fires a release
notification, and never triggers an auto-request. In the client, `monitoredFormatStatus` keeps
returning `unannounced` for a format that has only a pattern date, and `monitoredWorkReleaseDate`
ignores it.

The bootstrap SQL adds these columns to `author_catalog_work_releases` (`ADD COLUMN IF NOT EXISTS`):

| Column                | Type          | Notes                                                                                |
| --------------------- | ------------- | ------------------------------------------------------------------------------------ |
| `pattern_class`       | `varchar(12)` | check in the five classes, nullable                                                  |
| `pattern_basis`       | `varchar(20)` | `observed`, `print_edition`, `audible_original`, `series`, `author`, `mixed`, `none` |
| `pattern_sample`      | `smallint`    | pairs used (history bases only)                                                      |
| `pattern_share`       | `smallint`    | pairs in the winning class                                                           |
| `expected_date`       | `varchar(10)` | median guess                                                                         |
| `expected_precision`  | `varchar(5)`  | `day` or `month`                                                                     |
| `expected_from`       | `varchar(10)` | window start                                                                         |
| `expected_to`         | `varchar(10)` | window end                                                                           |
| `pattern_computed_at` | `timestamptz` |                                                                                      |

`MonitoredFormatRelease` in `packages/types/src/monitored.ts` gains:

```ts
pattern: {
  class: MonitoredReleasePatternClass;
  basis: MonitoredReleasePatternBasis;
  sample: number | null;
  share: number | null;
  expectedDate: string | null;
  expectedPrecision: MonitoredDatePrecision | null;
  expectedFrom: string | null;
  expectedTo: string | null;
} | null;
```

Wording is always "expected around", never "dated" or "releases on". A month-precision guess is
shown as a month ("around Mar 2027").

## Recheck cadence

`nextProbeCheckAt` gains two inputs: `pattern` (class plus expected window) and the sibling's date,
including an owned sibling's catalog date. The existing order stays in front (`failed`, `user`,
`pending`, the far-past and far-future guards, `dated`, `expected`). The new rules apply only to a
format that is `unlisted`, or `expected` with no hint date of its own, and they replace the final
sibling-based line.

Constants are named so they can be tuned: `SIBLING_WINDOW_BEFORE_DAYS = 3`,
`SIBLING_WINDOW_AFTER_DAYS = 28`, `SAME_DAY_BURST_BEFORE_HOURS = 24`, `SAME_DAY_BURST_AFTER_HOURS = 72`,
`SAME_DAY_BURST_INTERVAL_HOURS = 6`.

**Sibling window (every class, `audio_only` included).** The window runs from 3 days before to 28
days after the sibling format's release date. Inside it the format is checked daily. Both real cases
fall well inside: Last Ride's Kindle edition appeared on the audio release day, and The Infinite Extent's
Kindle edition appeared 2 days after the audio release.

**`same_day` burst.** From 24 hours before the sibling's release until 72 hours after it, the format
is checked every 6 hours. This is the Last Ride fix: a 7-hour miss becomes at most 6 hours. The hours
before release catch a pre-order that lists the Kindle edition early. It costs a
Hardcover slug inside the batched query, which is already 50 slugs per query. Apple and Amazon still
draw from their per-tick budgets, so the burst cannot exceed them.

Outside the sibling window:

| Class                         | Before the expected window                  | Inside `[from - 7d, to]`   | After the window                             |
| ----------------------------- | ------------------------------------------- | -------------------------- | -------------------------------------------- |
| `same_day`                    | today's rule (3 d when sibling within 90 d) | (sibling window covers it) | 3 d until +45 d, 7 d until +180 d, then 30 d |
| `ebook_first` / `audio_first` | 7 d                                         | 2 d                        | 7 d until `to` +180 d, then 30 d             |
| `audio_only`                  | today's rule                                | n/a                        | today's rule                                 |
| `unknown`                     | today's rule                                | n/a                        | today's rule                                 |

Cadence never applies to a `dated` format; today's rules handle those. `audio_only` gets no cadence of
its own: outside the sibling window it is checked like any other unlisted format. The class only
changes what the work asks for (no ebook auto-request), not how often it is looked at.

Load stays bounded. Only works whose sibling is within about a month of release run daily, and only
same-day works inside the 4-day burst (24 h before to 72 h after release) run at 6 hours. For one owner that is a few dozen rows at
most. `WORKS_PER_TICK`, the owner budget sharing and the per-tick Apple and Amazon caps do not change.

## What "audiobook-only" means

`monitoredWorkIsAudiobookOnly(work)` becomes true only when all of these hold:

- the ebook format's `pattern.class === 'audio_only'`;
- the ebook row's status is `unlisted` (it has been checked, it is not `pending`);
- the ebook has no date from any source (`monitoredFormatReleaseDate(work, 'ebook').date == null`).

A work whose ebook is simply not listed yet (Last Ride on the morning of release, Cruelty's Antidote's
audio) is never audiobook-only.

Uses of the predicate:

- `monitoredBulkSkipReason` (`no_ebook`) keeps using it, so bulk requests skip real audio-only works.
- Background auto-request must not file an ebook request for an audio-only work. This also holds
  today, because the format has no date.
- The single request endpoint (`monitored.service.ts:989`) and the command palette
  (`usePaletteRowActions.ts`) should **not** refuse on it. The original session is fixing the manual
  block. This spec only fixes the predicate. Implementation must check which of the two lands first
  so the palette and the endpoint agree.

## UI

Every pattern marker is a lucide icon with a tooltip, never a text pill. Each one opens the existing
release-date popover (`MonitoredReleaseDatePopover.vue`), which already offers **Check now**
(`refreshWork`) and **Set date**. That covers the rule that every "unverified" marker needs an
action. The markers go in the format slot's date line (`MonitoredSlotDates.vue` /
`MonitoredFormatSlot.vue`):

| Case                           | Icon            | Tooltip example                                                                                                                              |
| ------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Expected date, `same_day`      | `CalendarClock` | "Ebook expected around 8 Dec 2026. This series usually releases both formats together (5 of 6 books). Not listed yet, last checked 2 h ago." |
| Expected date, `ebook_first`   | `Hourglass`     | "Audiobook expected around Mar 2027 (Mar to Jul). Chrysalis audiobooks follow the ebook by about 132 days (5 of 5 books). Not listed yet."   |
| Expected date, `print_edition` | `CalendarClock` | "Ebook expected around 5 Jan 2027, the date of the print edition. Not listed yet."                                                           |
| `audio_only`                   | `Headphones`    | "Audible Original: no ebook or print edition listed so far. You can still request an ebook."                                                 |
| `unknown`, `mixed`             | none            | (no marker)                                                                                                                                  |

The expected date itself appears in the slot in muted text with a leading "~", the same way the
slot shows an `expected` hint today. It never uses the styling of a dated release. The popover gets
one read-only line that states the basis, so the owner can see why the date was guessed. There is no
class override control. The owner's own route is the popover's manual search and **Set date**: a
date set there replaces the expected date when the owner chooses to apply it, and the probe never
overrides it (today's `source = 'user'` rule). The class is still computed underneath, and the
expected date returns only if the owner clears their date.

Strings go through the monitored i18n namespace. No em dashes.

## Scale

- History is read by one query per probe batch: `where monitor_author_id = any($monitorIds)`. The
  batch holds at most `WORKS_PER_TICK` (40) works, so at most 40 monitors.
  - Rows are filtered as listed above and ranked with `row_number()` per (monitor, series key) and
    per monitor. Only the rank-limited rows (up to 6 per series and 10 per author) come back.
  - The query uses the existing `author_catalog_works_monitor_author_id_idx`.
  - The result is cached in memory for the tick only. No full-library or cross-owner scan.
- `refreshWork` and `enrolAndProbe` run the same query for one monitor.
- No new provider calls. The additions are three edition fields, one 5-row slice per slug in the
  existing batched Hardcover query, and fields Audible already returns.
- The sweep's end log gains counters such as `patternSameDay=… patternEbookFirst=… patternAudioOnly=… burst=…`.
  A class change on one work is logged once, as
  `[monitored.release_probe.pattern] [end] workId=… format=… class=… basis=… sample=… - release pattern changed`,
  and not on every tick.

## Fork maintenance

Everything lives in fork-owned code:

- `server/src/modules/monitored/` (`release-probe/release-pattern.ts`, `probe-decision.ts`,
  `hardcover-edition-evidence.ts`, `providers/hardcover-catalog.client.ts` and types,
  `providers/audible-bibliography.provider.ts`, `reconcile/`, the probe service and store, and the
  bootstrap SQL);
- `packages/types/src/monitored.ts`;
- `client/src/features/monitored/`.

No upstream file changes. In particular, upstream's `metadata-fetch/providers/audible/audible.types.ts`
is extended locally and not edited. In the same change as the implementation, add a short paragraph
to the "Monitored overlay" section of FORK_MAINTENANCE.md. The conflict-surface table does not change.

## Test plan

Fixtures are trimmed to the fields used and come from the 2026-12-09 captures (`hc-full.json`,
`audible.jsonl`, `audible-rinoz.json`, `series.txt` in the investigating session's scratchpad). They
are small inline objects, not committed capture files.

### Unit (`release-pattern.test.ts`, `probe-decision.test.ts`, `hardcover-edition-evidence.test.ts`, `monitored.ts` type helpers)

1. **Last Ride.**
   - Audio is dated 2026-12-08 from Audible (Podium, not an Original). The EF history is
     0, 0, 0, 0, 28, 2.
   - Before the Kindle edition: the ebook is `unlisted`, with class `same_day`, basis `series`,
     share 5 of 6, expected 2026-12-08 (day precision).
   - With `now` at 2026-12-08T14:38Z, the next check is +6 h. It was +3 days before this change.
   - With the 21:38Z Kindle edition added (ASIN, 0 users): the ebook is `dated` 2026-12-08 from
     `hardcover_edition`, class `same_day`, basis `observed`.
   - `monitoredWorkIsAudiobookOnly` is false in both states.
2. **Exoplanet.**
   - Audible Original (`OR_ORIG_002347`), and Hardcover has only the Audible edition.
   - The ebook is `unlisted`, class `audio_only`, basis `audible_original`.
   - On 2026-11-10, inside the sibling window, the next check is +1 day. On 2026-12-09 the window has closed
     (2026-11-05 + 28 days = 2026-12-03), so today's rule applies: +3 days while the audio release is
     within 90 days.
   - `monitoredWorkIsAudiobookOnly` is true, so the bulk preview skips it as `no_ebook`.
   - Variant with no Audible observation and a Hardcover publisher of "Audible Originals": same result.
3. **The Infinite Extent.**
   - Original, but Hardcover has a Kindle edition with `reading_format_id` 1, `edition_format`
     "Kindle", 2027-01-05, 30 users.
   - With fix A: ebook evidence is `strong`, the ebook is `dated` 2027-01-05, class `audio_first`
     (gap 117 days), basis `observed`. `monitoredWorkIsAudiobookOnly` is false.
   - Regression case without fix A: the same input must not come out `audio_only`. The physical
     edition dated 2027-01-05 gives an expected ebook date by rule 2 at least.
   - The catalog's other ebook date (2027-01-10 in `series.txt`) does not override the probe's dated
     value.
4. **Cruelty's Antidote (Chrysalis 10).**
   - One Kindle edition (AETHON) dated 2026-11-11, no audio edition.
   - The audiobook gets class `ebook_first`, basis `series`, 5 of 5, expected 2027-03-23, window
     2027-03-09 to 2027-07-21, month precision.
   - On 2026-12-09 the next check is +7 days. On 2027-03-05 it is +2 days.
   - Not audiobook-only, and the ebook side is irrelevant because it is dated.
5. **Chrysalis 8.**
   - Ebook 2026-03-18, no audio. Expected 2026-07-28, window ends 2026-11-25.
   - On 2026-12-09 it is past the window, so the next check is +7 days and the tooltip reads as
     overdue.

### Edge cases

- **Dedupe.** History built from two monitors of Craig Alanson (two owners) stays separate per
  monitor, and duplicate rows inside one monitor count once.
- **Foreign editions.** Works flagged `foreign_language` ("Buch der Toten") and `kind`
  collections stay out of the sample.
- **Mixed history.** A history with no class at 2/3 or more gives `unknown` with basis `mixed`, and
  no marker.
- **Owned sibling.** When the audio is owned, its decision is `null`. The ebook still enters the
  daily sibling window from the catalog audio date.
- **Direction mismatch.** An `ebook_first` history on a work whose audio is listed and ebook missing
  stores the class but no expected date.
- **Guesses stay guesses.** A pattern expected date never reaches `release_date`, the overlay, the
  ledger or `monitoredFormatStatus`.

### Live

Use a copy of the dev DB with the outbound integrations neutered (download clients and ABS off,
Watchlist sync and the release probe cron left only for the run). Monitor Craig Alanson, Andy Weir,
Dennis E. Taylor and RinoZ. Then:

- run `refreshWork` on the four works and check the stored `pattern_*` columns and `next_check_at`
  against the unit expectations;
- open each slot's popover in the browser pane and check the icon, the tooltip and the
  **Check now** and **Set date** actions;
- confirm that a bulk "both" request skips only Exoplanet's ebook.

Run `pnpm run verify:fast` and the architecture-boundaries test. No new `@Inject(DB)` service is
planned: the history query lives in the existing probe store.

## Decisions from review (2026-12-09)

1. The sibling window runs to 28 days after the other format's release, not 14.
2. The `same_day` 6-hour checks also cover the 24 hours before release.
3. `audio_only` has no slow cadence of its own; it is rechecked like any other unlisted format.
4. No class override. The manual search and **Set date** in the popover replace the expected date
   when the owner chooses to.
