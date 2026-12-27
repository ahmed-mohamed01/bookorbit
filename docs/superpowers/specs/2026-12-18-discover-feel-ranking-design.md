# Discover: ranking by feel

Status: design approved in principle (the owner's answers are at the end), nothing built. Commits start
only on the owner's go-ahead. Written 2026-12-18 for the owner's ask:

> rank books im reading, if i am reading more lighthearted litrpg rec me more like it, if i thumbs up books
> like anathem, show more like it, and these will work as additional ranking signals, not just "oh quiet
> reincarnation has reincarnation in it so must be recommended to someone who read slime"

## What exists today

### "Cowpile ranking" is CAWPILE

There is no "cowpile" in the code. It is CAWPILE, the seven-part reader rating that upstream added in
`0f1eb327a feat(books): add CAWPILE ratings`. It's on this branch and on `monitored`. For each book
(`user_book_ratings`) or each read (`reading_attempts`) it stores a variant (fiction or nonfiction) and seven
scores from 1 to 10:

- Characters
- Atmosphere
- Writing
- Plot
- Intrigue
- Logic
- Enjoyment

It also stores a generated average, `cawpile_score_tenths`. The server turns the average into stars and writes
them through the normal rating path.

Discover only ever sees those stars. It never reads the seven scores, so "CAWPILE is enabled" today means
"my star ratings come from CAWPILE". It does not mean the slots steer anything.

### Mood and signal data

| Data                                                                   | Where                                     | Covers                                             | Feel?                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Audible categories (`DiscoverTitle.genres`)                            | Every candidate                           | Everything                                         | Coarse genre only                                                                                                                                                                                                                          |
| Audible description                                                    | Every candidate                           | Everything                                         | Yes, as raw text                                                                                                                                                                                                                           |
| Genre lane (`pipeline/genre-lane.ts`)                                  | Computed                                  | Everything                                         | 5 lanes: litrpg, science fiction, fantasy, nonfiction, other. Genre, not feel                                                                                                                                                              |
| Library genres and tags (`book_genres`, `book_tags`)                   | Library books                             | Varies by provider; Amazon puts categories in tags | Mostly genre                                                                                                                                                                                                                               |
| Hardcover `cached_tags`                                                | Hardcover API                             | Strong for SFF, weaker for LitRPG                  | **Yes, but dropped.** The metadata mapper keeps only `Genre` (`hardcover.mapper.ts:59`). Hardcover's `Mood` tags (adventurous, funny, lighthearted, dark, reflective, tense, ...) and its `Tag` and `Content Warning` tags are thrown away |
| Saved Audible reviews (`opinion-sources`)                              | Books whose reviews were opened or warmed | Highly recommended, plus whatever was viewed       | Yes: readers write "cosy", "slow", "dense", "funny"                                                                                                                                                                                        |
| Opinion sentiment (`DiscoverItemSentiment`) and critic tones           | Same                                      | Same                                               | **No.** Tone here means positive, mixed or negative: how much people liked it, not how it feels                                                                                                                                            |
| AI review summary points                                               | Same                                      | Same                                               | Partly: the "Writing:", "Pacing:" and "Narration:" points                                                                                                                                                                                  |
| Story guide and Book Knowledge (characters, places, events, summaries) | Library books with a built guide          | A handful of books                                 | Plot facts, no mood. Too sparse and too costly to be a source                                                                                                                                                                              |
| CAWPILE slots                                                          | Books the owner rated with CAWPILE        | Owner's own ratings                                | Says _what the owner valued_ in a book (atmosphere, writing), not how the book feels                                                                                                                                                       |

### How picks are scored now

- **Candidates** come from the Audible similar titles of up to 30 seed books, plus Goodreads similar books and
  the curated lists.
- **Score:** `score.ts` adds four parts, each 0 to 1, with `SCORE_WEIGHTS`:
  - similar votes 0.45
  - genre lane 0.2
  - settled Audible rating 0.15
  - curated lists and awards 0.2

  It then multiplies by the exposure and author penalties.

- **Seeds** (`seed-selection.ts`, `seed-weight.ts`): finished, rated, reread or kept-going books. Disliked
  books take half a vote off. A 👍 seeds at weight 1, with a 365-day half-life.
- **Lane fit** uses the same units with a 120-day half-life.
- **Books in progress count for nothing.** `wholeStarOpinion` returns null for `reading` and `on_hold` without
  a rating, so an unrated book being read now neither seeds nor shifts the lane.

The "Slime to quiet reincarnation" problem comes from the similar votes. Audible's similar titles for Slime
include anything readers of Slime also bought. Nothing checks whether the suggestion _feels_ like Slime, so
a shared premise rides on Slime's full vote.

## Design

### 1. A feel profile per book

Each book gets a fixed, small vector, in the spirit of StoryGraph's mood, pace and plot-or-character questions
(section 8). The values are numbers, not tags, so no single word can carry a match.

| Axis          | 0                   | 1                                      |
| ------------- | ------------------- | -------------------------------------- |
| `tone`        | dark, grim          | lighthearted                           |
| `humour`      | none                | comic                                  |
| `stakes`      | cosy, low stakes    | high stakes, peril                     |
| `pace`        | slow, contemplative | fast, action-driven                    |
| `density`     | easy read           | dense, idea-heavy, cerebral            |
| `emotion`     | light touch         | emotionally heavy                      |
| `wonder`      | grounded            | exploration, sense of wonder           |
| `romance`     | none                | central                                |
| `progression` | none                | power growth, stats and levels central |
| `drive`       | plot-driven         | character-driven                       |
| `violence`    | gentle              | violent, graphic                       |

Each axis also has a confidence from 0 to 1, so a guess from a blurb counts for less than one from 50 reviews.

**Themes** are a short controlled list (reincarnation, found family, politics, first contact, heist, and so
on). They are stored, but only ever used as a tie-breaker (section 4).

**Sources.** Hardcover comes first, as the owner chose. Each source fills the same vector:

1. **Hardcover moods, no AI.** Hardcover's `cached_tags` carry reader-tagged Mood tags with counts, beside
   Genre, Tag and Content Warning. Commit 2 must check the exact mood names and counts against the live API.
   - A fixed table maps each mood to axes, for example:
     - lighthearted: `tone` +, `stakes` −
     - funny: `humour` +
     - dark: `tone` −
     - fast-paced: `pace` +
     - challenging and reflective: `density` +
     - emotional and sad: `emotion` +
     - adventurous: `wonder` and `pace` +
     - mysterious: `wonder` +
   - An axis's value is the count-weighted share of its moods. Its confidence grows with the number of
     readers who tagged it, so one reader's tag is weak and fifty are strong.
   - **Consensus rule** (from Romance.io): a mood counts only when readers broadly agree on it. That means at
     least 3 readers, and at least 20% of the book's mood votes. A mood one or two readers added, or one
     outvoted by its opposite (lighthearted against dark), is ignored.
   - Content Warning tags feed `violence` only through the same consensus rule.
   - The metadata mapper drops `cached_tags.Mood` today, so a fork-side Discover lookup reads it. That keeps
     the upstream mapper untouched.
2. **AI fill-in** only where Hardcover is thin, for example LitRPG with few or no mood tags, or an axis
   Hardcover can't say, such as `progression` or `drive`.
   - Input: the description, Audible categories, any Hardcover moods, and up to ten saved review snippets when
     the book has them.
   - Runs on the fast slot as feature `discover-feel`, with a JSON schema of the axes.
   - Reviews are only used when already saved, so this adds no Audible calls.
   - The AI never overrides an axis Hardcover is confident about. It fills only the gaps.
3. **Nothing known:** no vector. Every feel step below treats such a book as neutral, neither helped nor hurt.

**Storage.**

- `discover_provider_cache`, kind `feel`, keyed by work key, kept until replaced, with a `version`.
- A book's profile is the same for every reader, so it's stored once.
- No schema change and no migration, following the fork's bootstrap rule.

**Filling it in for candidates outside the library.**

- Each build already holds the Audible title (description and categories) for every candidate. Missing
  profiles are queued, not fetched during the build.
- The background job that warms opinions (one book a minute, with daily caps) gets a `feel` lane, with its
  own daily cap of 300 profiles. It takes the books on show first, then the rest of the candidates, then
  library books.
- Until a profile exists, the book is neutral. The next build, an hour later, uses whatever was filled in.

### 2. Taste anchors: what the reader is into now

Feel profiles are not averaged into one point. An owner who likes both cosy LitRPG and Anathem would average
to a beige middle that matches neither. Instead the reader has a short list of **anchors**: up to 12 books,
each with a weight.

| Anchor                                                                | Weight                                                                | Fades with                                                           |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Reading now (`reading`, past 10%, a session in the last 30 days)      | 1.0, or 1.2 when progress passes 50% (still going means it's working) | Half-life of 21 days from the last session                           |
| Finished, as now (`opinionWeight`: 5★ 1.0, 4★ 0.8, finished 0.6, ...) | As now                                                                | Half-life of 120 days (the lane half-life, not the 365-day seed one) |
| 👍                                                                    | 1.0                                                                   | Half-life of 120 days from the like                                  |
| 👎 rated 1-2 or abandoned                                             | Negative, as now                                                      | Half-life of 120 days                                                |

- **Series:** a series keeps one anchor, its newest book, so ten Cradle books are one anchor and not ten.
- **On hold:** paused books are not anchors.
- **Under 10%:** a book being read counts only once it passes about 10%, the furthest of its formats, so
  a book tried and dropped never steers picks. Below that it is ignored, not counted against.
- **CAWPILE, when the owner used it:** only Enjoyment is used. It replaces the star-derived opinion weight:
  (E − 5.5) / 4.5, kept between −1 and 1. Books without CAWPILE scores use stars, as now. Atmosphere and
  Writing stay out. The replay test checks whether they would help (section 5) before any later change.

The anchors are the 12 strongest by weight × fade. A book being read now always makes the list, which
answers "what I'm reading now counts most".

### 3. Scoring a candidate

**Similarity** of two profiles:

- A weighted distance over the axes both books know, each axis weighted by the smaller of the two
  confidences, turned into 0 to 1.
- Axes neither book knows are skipped. Fewer than four shared axes means "unknown".

**Feel part (0 to 1)** of a candidate:

```
feel = max over positive anchors of (anchor weight × fade × similarity)
       − 0.5 × max over negative anchors of (|weight| × fade × similarity)
```

The result is clamped to 0 to 1, and is 0.5 when the candidate's feel is unknown. Taking the maximum, not the
sum, means one strong match counts, and many weak matches can't add up to one.

**Joining the existing score.** A fifth part, `feel`, joins `ScoreParts`. The other weights are scaled down
so the total stays out of 100 and `MIN_FOR_YOU_SCORE` keeps its meaning:

| Part    | Now  | With feel |
| ------- | ---- | --------- |
| similar | 0.45 | 0.36      |
| genre   | 0.20 | 0.16      |
| rating  | 0.15 | 0.12      |
| curated | 0.20 | 0.16      |
| feel    |      | 0.20      |

These are starting values for the replay test (section 5) to confirm or move.

**Votes checked by feel (the Slime rule).**

- Each similar vote from a seed is multiplied by `0.35 + 0.65 × similarity(seed, candidate)` before
  `similarPart` sums them.
- A suggestion that feels like the seed keeps its full vote. One that shares only a premise keeps a third.
- When either profile is unknown, the factor is 1, as today.

This is where most of the effect comes from: the feel part lifts good matches, and the vote check stops
premise-only matches.

**"Feels like..."** A new signal kind, `feel`, names the anchor that gave the best match, with up to two
words for what they share: "Light and funny, like _Beware of Chicken_". It's shown on picks in the web app
and in Lectern (section 10).

- It's given only when the feel part is at least 0.6.
- The words are two traits on which both books are strong, both above 0.7 or both below 0.3, with
  confidence of at least 0.6 on each side.
- A pick has at most one feel signal, placed first among its signals.

### 4. No single tag can match

- Similarity uses only the number axes. Themes never add score on their own.
- A theme counts only as a tie-breaker: +0.05 × feel similarity, given only when feel similarity is already
  above 0.6. "Reincarnation" therefore adds nothing to a grim, slow book shown to a Slime reader.
- At least four shared axes are needed before a similarity counts at all.
- A profile built from the blurb alone gets low confidence (0.5 at most), so one word in a description
  can't decide the feel. Reviews and Hardcover moods raise confidence.

### 5. Replay test on real history

A script, `server/src/scripts/replay-discover-feel.ts`, beside the existing `preview-discover.ts`. It reads
only and never writes picks, likes or state.

**For each of the reader's last N finishes** (default 10) rated 4★ or more, or liked:

1. Cut the history at the date the book was started, so that book and everything after it is hidden. A
   book that was being read at that point counts as in progress.
2. Run the normal candidate and scoring pipeline as of that date, from saved Audible and list caches where
   possible, twice: as today (feel off), and with feel and the vote check on.
3. Record:
   - whether the hidden book, or its series, is among the candidates at all;
   - its rank in For you and in each lane row.

**Report:**

- **Pool recall:** how often the hidden book was a candidate at all. Feel can't fix this, so it's reported
  apart.
- **Hit@10 and hit@25, mean reciprocal rank:** off against on, over the books in the pool.
- **Feel mismatch:** the share of the top 25 picks whose feel similarity to every anchor is below 0.4, off
  against on. This is the "quiet reincarnation for a Slime reader" count, and it should fall.
- **Tuning:** a weight sweep over the feel weight (0.1, 0.2, 0.3) and the vote-check floor (0.2, 0.35,
  0.5).

**Where it runs:** read-only on arda, against the owner's reading history (approved). It writes its report
to a file outside the repo, and nothing to the database. It also reports whether CAWPILE Atmosphere and
Writing, used as feel weights, would have improved hit@10, so that change can be judged on data.

### 5b. Comparisons named in reviews

Critics, readers and publishers often name the books a book is like:

- "fans of _Cradle_ will love this"
- "in the vein of _Anathem_"
- "_Red Rising_ meets _Ender's Game_"
- "if you liked _Dungeon Crawler Carl_, try this"

That is a person saying two books are alike, which neither Audible's "also bought" nor any tag can say.

**Where the text comes from.** Only text BookOrbit already keeps:

- the publisher's description of every candidate ("Perfect for fans of ...");
- up to 50 saved Audible reviews;
- NPR's whole staff write-up;
- the Guardian standfirst. Full Guardian bodies stay out until the Guardian terms are checked.

**How they're read.**

- **Pre-filter:** a cheap pattern check finds text with comparison wording: "fans of", "readers of", "in the
  vein of", "reminiscent of", "if you liked" or "if you enjoyed", "meets", "for those who", "the next".
  Text without such wording costs nothing.
- **AI:** the same `discover-feel` call that writes a book's profile (section 1) also returns
  `comparisons: [{ title, author?, by: "publisher" | "critic" | "reader", quote }]`. The quote is at most 20
  words, kept to show the reason. That adds about 40 output tokens, and only for books whose text passed the
  pre-filter.
- **Readers' guesses are weighed by count:** a comparison counts once 2 or more readers make it, or a
  critic or the publisher makes it once. One reader's passing mention is ignored, following the same
  consensus idea as the Hardcover moods.

**What they're used for.**

1. **A new kind of vote.** When a candidate's text names one of the reader's anchors ("fans of _Anathem_"),
   the candidate gets a `comparison` vote from that anchor's seed:
   - weight 0.9 of an Audible vote for a critic, 0.7 for the publisher, 0.6 for readers;
   - publishers name famous books to sell their own, so their comparisons count least after readers';
   - it joins the similar part like an Audible or Goodreads vote, and goes through the same feel check
     (section 3), so "fans of _Slime_" on a grim book still keeps only a third of a vote.

   Matching a named title to an anchor is by normalized title and author, with no lookup needed.

2. **A new source of candidates, in the other direction.** An anchor's own reviews often name other books
   ("if you liked this, try _X_").
   - Those titles become candidates.
   - They're resolved through the existing Audible title lookup, at most 10 per anchor and 50 per build.
   - Each lookup is cached as other title matches are.
3. **The reason line.** When a comparison vote is the strongest reason for a pick, its signal says so (section
   10): "Critics compare it to _Anathem_", "Readers of _Cradle_ recommend it". It takes the place of the
   `feel` line for that pick; a pick shows at most one of the two.

**Storage.** The comparisons are cached with the feel profile, in the same `feel` entry and version, so one
AI call fills both.

**Replay.** The replay test (section 5) reports the gain from comparison votes and candidates separately
from the gain from feel.

### 5c. Books that share lists with yours

Added 2026-12-19 for the owner's ask: "a book recommendation algorithm that finds me books, also searches
lists of book recommendation".

Today's lists are mostly editorial "best of the year" lists: NPR, the Guardian, Goodreads Choice and shelves,
Hardcover trending. `curatedPart` only asks _how often_ a candidate is on such lists. It never asks whether
the lists have anything to do with the reader's taste. A book on NPR's 2021 list is not more likely to suit
an _Anathem_ reader.

Lists that readers make are different. A Goodreads list such as "Cosy fantasy with low stakes" groups books
by how they feel and what they're about. When a list holds two or three of the reader's own books, the
other books on it are probably close to their taste. This is item-to-item collaborative filtering, with
lists standing in for users. It works on a one-reader server, because the "other users" are the people
who made the lists.

**Sources, in order of build.**

| Source                                                          | How it's read                                   | Notes                                                                                                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Goodreads Listopia (`/list/book/<id>`, then each list's page 1) | Code, beside the existing Goodreads page parser | The main source: every book has "lists with this book", with voter counts. Shares the existing Goodreads budget (150 requests a day, one a minute) and robots check                            |
| r/Fantasy and r/litrpg wiki lists, and "books like X" threads   | GLM pulls title and author out of the text      | The best LitRPG and progression source, where Goodreads is thin. Needs a check of Reddit's API terms first, so it's a later commit. Read through `old.reddit.com/.json`, a few requests a week |
| Open Library lists (`/works/<id>/lists.json`)                   | Code                                            | Free and open, but sparse. Cheap to add as a small extra                                                                                                                                       |
| Shepherd ("the best books for fans of X", picked by authors)    | GLM, or code if the page has structured data    | Optional. Terms to check first                                                                                                                                                                 |
| Hardcover readers' lists                                        | Not used                                        | The API only shows a key its owner's own lists (`hardcover-lists.client.ts`), so other readers' lists can't be read                                                                            |

GLM is used only where the source is free text. It turns a page into `[{ title, author }]` and nothing
else. Every title then goes through the existing Audible title lookup, and a title that doesn't resolve is
dropped, so a made-up book can't become a pick. Structured pages are parsed by code.

**Searching per anchor ("books like _Anathem_").** Added for the owner's follow-up: "say I'm reading
anathem, search anathem like books reddit threads and formulate list".

1. **Search.** For each anchor (section 2: books being read past 10%, recent 4★+ finishes and likes), at most
   5 a day:
   - Reddit's own search, `old.reddit.com/search.json?q="books like Anathem"`, plus `"similar to Anathem"`
     and `"if you liked Anathem"`. It needs no search engine or key.
   - Optionally, a self-hosted SearXNG on arda for the open web (blogs, forums, Shepherd). It's free and
     keeps queries off a paid API. Brave Search's free tier is the fallback.
2. **Read.** Up to 5 threads per anchor, newest and highest-scored first, with their top 100 comments and
   each comment's upvotes.
3. **Extract.** GLM gets one thread at a time and returns `[{ title, author?, commentId, sentiment }]`.
   `sentiment` is "recommends" or "warns against", so "don't bother with X" isn't counted as a vote.
4. **Count.** A title becomes a candidate only when it's recommended in 2 or more threads, or in one comment
   with 10 or more upvotes. Its weight is `log2(1 + total upvotes)` over the comments that name it, summed
   over threads, and saturates like the list votes.
5. **Check.** Every title goes through the Audible title lookup. One that doesn't resolve is dropped, so a
   made-up book can't become a pick.
6. **Use.** Each surviving title gets a `thread` vote from that anchor, weighted like a list vote and checked
   by feel, with the reason "Recommended in 4 threads about _Anathem_". It becomes a `shared_lists` signal
   with `from: "threads"`.

Per anchor and month, a search costs about 3 Reddit requests, 5 thread reads and 5 GLM calls of about 4,000
tokens each, roughly $0.005. Results are cached for 30 days per anchor, so rereading _Anathem_ doesn't
search again. Reddit's API terms are checked before this ships, as for the wiki lists.

**Which lists count.**

- A list is read only when one of the reader's seeds (section 2's anchors and the existing seeds) is on it.
- Lists with more than 500 books are skipped. "Best books ever" says nothing about taste.
- Each list gets a **specificity** weight, `1 / log2(2 + size)`. A 20-book list counts about twice as much as
  a 400-book one.
- Each list gets a **fit** weight from the reader's own books on it: +1 per liked seed, -0.5 per disliked
  book, clamped to 0 to 3. A list with three of your favourites counts more than one with a single favourite.
  A list made mostly of books you disliked counts for nothing.
- Per seed, only the 8 strongest lists are fetched, by Goodreads voter count. That's at most 9 requests per
  seed, about 270 for 30 seeds: two days of budget for the first fill. Lists are cached for 90 days, like
  past years' lists, so later builds cost only new seeds.

**Scoring.**

For a candidate `c` and a seed `s`:

```
listVote(s, c) = 0.6 × seedWeight(s) × (1 − exp(−Σ over lists L holding both s and c of specificity(L) × fit(L) / 1.5))
```

- It joins `similarPart` as a third kind of vote, beside Audible and Goodreads similar votes, and goes through
  the same feel check (section 3). So a list that pairs _Slime_ with a grim book still gives the grim book only
  a third of a vote.
- 0.6 is a starting value. A list vote is weaker than an Audible "also bought", which is many readers' real
  behaviour, but stronger than one reader's passing comparison.
- **Popular books are damped.** A book that's on more than 40% of all fetched lists, across seeds that have
  nothing in common, is a famous book, not a taste match. Its list votes are multiplied by
  `0.4 / share`, so a book on 80% of lists keeps half.
- `curatedPart` stays as it is, for "critics liked this". The new votes answer "people who like your books
  like this", which is a different question.

**A new source of candidates.** The 50 best-scoring list books that aren't already candidates are resolved
through the Audible title lookup, cached as other title matches are, and join the pool.

**Reason line.** When list votes are a pick's strongest reason, a `shared_lists` signal says so: "On 12 lists
with _Mistborn_". It names the seed with the most shared lists and how many. A pick shows at most one of
`feel`, `comparison` and `shared_lists`.

**Replay.** The replay test (section 5) reports pool recall and hit@10 with and without list votes, apart from
feel and comparisons. Pool recall matters most here: lists can bring in books that no "also bought" list
reaches.

**Cost.**

- Goodreads: time, not money. About two days for the first fill, then a few requests per new seed.
- GLM, Reddit only: a thread is about 3,000 tokens in and 200 out, so roughly $0.001 per thread. A few dozen
  threads a month cost cents.

### 6. Cost

**Without AI:** Hardcover moods only. It costs Hardcover API calls, about one per book, from the existing
token. Expect thin coverage for LitRPG.

**With AI for the gaps, estimated:**

- Each profile is about 700 tokens in and 120 out, about a quarter of a review summary.
- On arda, the 197 summaries came to about $0.10, so one profile is roughly $0.0002 to $0.0005.
- First fill, if every one of 1,905 library books and about 2,000 candidates needed AI: roughly **$1 to $2
  once**. Since AI only fills what Hardcover leaves open, the real figure should be lower, and it is
  mostly LitRPG and small-press books.
- After that, only new candidates: a few hundred a month, **cents a month**.
- It's charged to the server like the warm-up job, not to a reader's monthly budget. The 300-a-day cap
  bounds it at worst.

### 7. Variety: Maximal Marginal Relevance

Rows are re-ranked for variety, so one series, one author or one feel can't fill For you. The rows are filled
one pick at a time. At each step the next pick is the candidate with the best:

```
λ × score − (1 − λ) × 100 × max over picks already in the row of closeness
```

- λ starts at 0.75.
- Closeness is 1 for the same series and 0.7 for the same author. Otherwise it is the feel similarity of the
  two books.
- The existing hard caps, such as `MAX_FOR_YOU_PER_AUTHOR`, stay as a floor.

This answers a side effect of ranking by feel: when you're reading cosy LitRPG, the top 20 shouldn't become
20 cosy LitRPG books. The best matches still lead, and the rest of the row mixes in your other anchors.

### 8. What is borrowed from where

| Source                     | Taken                                                                                                                                                                                                                                                       | Left                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| StoryGraph                 | A small fixed set of feel questions instead of free tags: mood, pace, plot or character driven (the axes, `pace`, `drive`)                                                                                                                                  | Its exact mood list. Hardcover's moods are the data we can get, and they map onto the axes                                                                                                                                                                                                                                                                             |
| Pandora's Music Genome     | "Similar" means similar traits, not the same label. This is the whole of sections 3 and 4, and the vote check                                                                                                                                               | Expert hand-scoring, which isn't possible for books we don't own                                                                                                                                                                                                                                                                                                       |
| Spotify audio features     | Recent listening sets a target profile, so books being read now and recent finishes set the anchors, with a fast fade                                                                                                                                       | One averaged target. Several anchors keep two tastes apart (section 2)                                                                                                                                                                                                                                                                                                 |
| Hardcover moods            | Reader-tagged feel data, the main source (section 1)                                                                                                                                                                                                        | Nothing; this needs a check of the live tag names and counts                                                                                                                                                                                                                                                                                                           |
| LightFM                    | The hybrid idea: "people who liked X also liked Y" plus book traits, and traits carry a book with few votes. Here the Audible and Goodreads similar votes are the "people" half, and feel is the traits half                                                | The library itself. It learns from many users' interactions, and this server has one or a few readers                                                                                                                                                                                                                                                                  |
| Embeddings and pgvector    | The feel vector is the embedding: 11 explainable numbers, compared by cosine. pgvector is already in the Postgres image, and upstream uses it in `book_metadata.embedding` (HNSW)                                                                           | A text embedding of the blurb. Blurb embeddings group books by premise, which brings back the Slime problem. The AI client also has no embeddings call yet. Upstream's own 256-dimension vector (`book-embedding-vectorizer.service.ts`) hashes title, genre, tag and description words: exactly the keyword matching this design avoids, so it is not reused for feel |
| Plex "sonically similar"   | Nearest neighbours by trait vector as a candidate source, not just a ranking: a later row, "Feels like what you're reading", could look up the closest profiled books with pgvector. This needs a fork table with a vector column, created by bootstrap SQL | Not in the first cut. Candidates stay Audible, Goodreads and the lists                                                                                                                                                                                                                                                                                                 |
| Maximal Marginal Relevance | Re-ranking for variety (section 7)                                                                                                                                                                                                                          | Nothing                                                                                                                                                                                                                                                                                                                                                                |
| ListenBrainz               | Recent activity with an explicit fade, and tag radio built from reader tags. Both are reflected in the anchors and the Hardcover source                                                                                                                     | Its collaborative-filtering jobs, which need many users                                                                                                                                                                                                                                                                                                                |
| NoveList appeal factors    | Its five appeal factors (pace, tone, style, story line, characters) as a checklist for the axes: pace is `pace`; tone is `tone`, `humour` and `stakes`; style is `density`; story line is `wonder` and `progression`; characters is `drive`                 | Librarian-written appeal terms per title, which aren't available here                                                                                                                                                                                                                                                                                                  |
| Whichbook                  | Its paired sliders (happy or sad, funny or serious, safe or disturbing, gentle or violent, easy or demanding) confirm the two-ended axes, and add `violence`                                                                                                | The sliders as a search screen. Here the anchors set the target, and a manual "I'm in the mood for" control could come later                                                                                                                                                                                                                                           |
| Romance.io                 | A tag counts only when readers strongly agree (the consensus rule in section 1)                                                                                                                                                                             | Its romance-specific tags                                                                                                                                                                                                                                                                                                                                              |

Everything above is from general knowledge. It was checked against BookOrbit's own code (pgvector, the
upstream embedding, the AI client) but not against those products' current documentation.

### 9. Commits

Each commit is small, tested and documented in FORK_MAINTENANCE.md. None starts before the owner's go-ahead.

1. `feat(discover): feel profiles and their similarity`: pure `pipeline/feel.ts` with the axes, distance,
   confidence, consensus rule and theme tie-break, plus tests. Nothing calls it yet.
2. `feat(discover): read Hardcover moods into feel profiles`: first checks the live mood names and counts;
   a fork-side Hardcover mood lookup, the mood-to-axis table and the `feel` cache kind. No AI.
3. `feat(discover): fill feel gaps with AI`: the `discover-feel` feature for axes Hardcover leaves open;
   the prompt, schema, versioned cache and the warm-up job's `feel` lane with its daily cap of 300.
4. `feat(discover): taste anchors from reading now, finishes and likes`: pure anchor selection, with books
   being read past 10% and CAWPILE Enjoyment, plus tests.
5. `feat(discover): compare books the way reviews do`: the pre-filter, the `comparisons` field of the AI
   call, consensus counting, comparison votes and the comparison candidate source, plus tests.
6. `feat(discover): books that share Goodreads lists with yours`: the Listopia fetch and parser on the
   Goodreads budget, list weights, list votes, popular-book damping and the list candidate source, plus tests.
7. `feat(discover): read recommendation threads with AI`: after a check of Reddit's API terms. The r/Fantasy
   and r/litrpg wiki lists and "books like X" threads, the per-anchor search, GLM title extraction, resolution through the Audible
   lookup, plus tests. Open Library lists ride along here as a code-only source.
8. `feat(discover): rank picks by feel`: the `feel` score part and the vote check, behind a server setting
   that is off by default.
9. `feat(discover): say what a pick feels like`: the `feel`, `comparison` and `shared_lists` signals in `@bookorbit/types` and the web app's
   "Light and funny, like ..." line. The Lectern part is in the Lectern repository, built by its own session.
10. `feat(discover): vary rows by feel`: Maximal Marginal Relevance over For you and the lane rows.
11. `test(discover): replay recent finishes with and without feel`: the replay script and its report, run
    read-only on arda.
12. `feat(discover): rank by feel by default`: turns it on with the weights the replay picked. This commit
    waits for the owner's go-ahead on the numbers.

### 10. What the API sends for "feels like"

`DiscoverSignal` in `packages/types/src/discover.ts` gains one variant:

```ts
export type DiscoverFeelTrait =
  | "lighthearted" | "dark" | "funny" | "cosy" | "tense" | "fast_paced" | "slow_burn" | "dense" | "easy_read"
  | "emotional" | "wondrous" | "romantic" | "progression" | "character_driven" | "plot_driven" | "gentle";

| { kind: "feel"; seedTitle: string; traits: DiscoverFeelTrait[] }
```

- A second new variant, `{ kind: "comparison"; seedTitle: string; by: "critic" | "reader" | "publisher" }`,
  covers section 5b: "Critics compare it to {title}", "Readers of {title} recommend it", "Its publisher
  pitches it to fans of {title}".
- A third, `{ kind: "shared_lists"; seedTitle: string; count: number; from: "lists" | "threads" }`, covers section 5c: "On {count} lists
  with {title}". An item has at most one of `feel`, `comparison` and `shared_lists`.
- `seedTitle` is the anchor's title, already shown elsewhere, so it adds no privacy risk.
- `traits` holds one or two traits, most telling first. Clients turn them into words, and the web app uses
  i18n keys `discover.feel.<trait>`.
- English pattern: "{Trait} and {trait}, like {title}", or "{Trait}, like {title}" for one trait. For
  example, "Light and funny, like _Beware of Chicken_".
- It arrives in `DiscoverItem.signals`, first when present, at most one per item. That's the same place as
  the Goodreads and list signals.
- **Older clients:** a client that doesn't know `feel` must skip the signal, as the web app already skips
  kinds it doesn't know. **Lectern must check that it ignores unknown signal kinds** rather than failing
  to parse the item.
- **Older servers:** they never send it.

## The owner's answers (2026-12-18)

1. **AI profiles: yes.** About $1 to $2 once, then cents a month, charged to the server. Hardcover's
   LitRPG coverage is too thin on its own, so AI fills the gaps (section 1).
2. **Reading now:** a book counts once it passes about 10% (section 2).
3. **CAWPILE:** only Enjoyment replaces stars for now. Atmosphere and Writing wait for the replay
   (sections 2 and 5).
4. **Replay test:** may run read-only on arda (section 5).
5. **"Feels like" line: yes**, in the web app and in Lectern (sections 3 and 10).

## As built (19 December 2026)

Where the build differs from the plan above:

- **Hardcover consensus.** A mood counts with at least 3 readers and at least 20% of the votes of the top tag
  in the same category, not 20% of all mood votes. Readers pick several moods each, so the share of all votes
  dropped moods most readers agreed on.
- **AI feature.** The feel profile, comparisons and thread reading use the existing `discover-opinions`
  feature and its fast slot, not a new `discover-feel` feature. That adds no upstream AI settings hook, and
  the one opinions switch turns all of it off.
- **Switch.** `GET` and `PUT /api/v1/discover/feel-ranking`, gated by `ManageAppSettings`. Off by default.
  While it is off, builds rank as before; profiles still fill in the background. While it is on, a build adds
  the feel part, review comparisons, Goodreads reader lists and Reddit threads.
- **Goodreads reader lists.** `/list/book/<id>` and the first page of up to 8 lists per seed with 500 books or
  fewer, most voted first, on the shared Goodreads budget. Both paths are allowed by robots.txt (read
  19 December 2026). A build reads saved lists only; one background fill fetches the rest.
- **Reddit.** Through Reddit's OAuth API, as its API terms ask of every client, not `old.reddit.com/.json`.
  It is off until `REDDIT_CLIENT_ID` (and, for a script app, `REDDIT_CLIENT_SECRET`) is set. Search runs over
  eight book subreddits with one query per anchor; at most 20 anchors a day are read. The AI must name the
  comment ids behind each book, and a book no shown comment names is dropped. SearXNG, Brave and the wiki
  lists are not built.
- **Open Library lists.** Not built: too sparse to justify the requests yet.
- **Thread and list votes** go through the same Audible lookup as other new candidates, capped at 50 new
  lookups a build.
- **Replay.** `server/src/scripts/replay-discover-feel.ts <userId> --cache-dir=<dir>` builds one reader's
  picks from a read-only database twice, as today and with the switch on, and prints both.
