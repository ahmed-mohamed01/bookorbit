# Discover scoring: one score from the signals a reader trusts

Status: design for review, 19 December 2026. No code yet.

Builds on the feel ranking (`2026-12-18-discover-feel-ranking-design.md`) and the taste pool (`2026-12-19-discover-taste-pool-design.md`). Everything stays behind the feel ranking switch until the replay and a live test show it is better.

## Why

The reader asked that every recommendation be decided by one scoring algorithm built from these signals:

1. Lots of good reviews.
2. A reader likes it and compares it to a book the reader liked.
3. Good critic reviews.
4. Award winner.
5. People say the vibe is similar.
6. The moods are similar. Hardcover moods are hit and miss.

Today some of these already count, some do not, and the weights were set by hand without the reader. The page also cannot say which signals put a book there.

## Today's score

| Part    | Weight | What feeds it                                                                                                       |
| ------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| Similar | 36%    | "Also liked" on Audible and Goodreads, shared Goodreads reader lists, "fans of X" comparisons, Reddit threads (off) |
| Feel    | 20%    | The taste pool match on 11 feel axes, from Hardcover moods and the AI's read of review text                         |
| Curated | 16%    | Awards (winner above nominee) and book lists (NPR, Guardian, Goodreads Choice, Hardcover trending)                  |
| Genre   | 16%    | How well the book fits the reader's genres and lanes                                                                |
| Rating  | 12%    | Hardcover rating on the reader's own scale, or Audible stars, drawn to the middle when few readers rated it         |

Not scored at all: critic reviews and their tone, Audible's share of positive and negative ratings, and how many reviews a book has beyond the rating count.

## The new score

Six parts, each 0 to 1, added with the weights below into a score out of 100.

| #   | Part                          | Starting weight | Reader's signal                       |
| --- | ----------------------------- | --------------- | ------------------------------------- |
| 1   | Readers link it to your books | 30%             | 2 and 5                               |
| 2   | Taste match                   | 20%             | 6, and 5 through the review text      |
| 3   | Reader reception              | 18%             | 1                                     |
| 4   | Critics                       | 10%             | 3                                     |
| 5   | Awards and lists              | 12%             | 4                                     |
| 6   | Lane fit                      | 10%             | Keeps the page in the reader's genres |

The weights are starting values for the reader to change; see "Decisions for the reader".

### 1. Readers link it to your books (30%)

Votes that tie the pick to a book in the reader's taste pool, each worth the pool member's weight and verdict:

- **Comparison** ("if you loved X, read this", "fans of X"): from reader reviews, publisher copy and critics. Counts 1.5 times a plain vote, because someone made the link on purpose.
- **Also liked**: Audible and Goodreads similar-books lists. 1 vote each.
- **Shared reader lists**: Goodreads lists holding the pick and the reader's liked books. Smaller lists count more, as now.
- **Threads**: Reddit "books like X", when it is turned on.

A vote from a book the reader disliked or turned down counts against the pick at half weight. Votes are checked by feel as now: a vote from a book that feels nothing alike counts less. The sum saturates as today, so ten weak votes cannot beat three strong ones by much.

A book needs this part above zero, or a strong awards-and-lists part, to reach For you. That keeps For you personal.

### 2. Taste match (20%)

The taste pool match, as built: the pick against its 20 nearest pool books, above the typical pair, signed by the reader's verdict.

Change: **the AI's read of reviews leads and Hardcover moods only confirm.**

- An axis comes from the AI's read of review text when there is one.
- A Hardcover mood moves an axis only when at least 15 readers gave it (today 3) and it agrees with the AI's direction. Where they disagree, the AI's value stands and its confidence drops.
- With no review text, Hardcover moods are used alone at half confidence.

Why: the reader finds Hardcover moods hit and miss, and the replay showed flat profiles (most picks about 0.8 alike), so the moods blur books together.

### 3. Reader reception (18%)

"Lots of good reviews", in three pieces averaged by how much each knows:

- **Rating on the reader's scale**: the Hardcover rating through the reader's own curve, read within the pick's lane (as built).
- **Audible positive share**: the 4 to 5 star share against the lane's typical share. 89% positive in a lane where 80% is typical is good; 80% is ordinary.
- **Volume**: how many people rated it. It does not raise the score by itself; it decides how far the other two can move away from the middle. A book with 50 ratings is drawn most of the way to the median.

### 4. Critics (10%)

From saved critic reviews (Guardian, NPR) and their AI-labelled tone:

- Positive 1, mixed 0.5, negative 0, averaged over the book's critic reviews.
- A critic comparing the pick to a reader's book also counts in part 1.
- Most books have no critic review, mostly genre fiction such as LitRPG. **No critic review means the middle value, never a penalty**, so LitRPG is not pushed down for lacking newspaper coverage.

### 5. Awards and lists (12%)

As now: winners above nominees, each award once however many years, lists by source. A list the reader has turned books down from often counts less for them.

### 6. Lane fit (10%)

As now (the genre part), so picks stay in lanes the reader reads.

### Unknowns

Any part a pick has no data for takes the build's median for that part. Missing data neither helps nor hurts, the same rule the feel part uses.

## Why each pick is there

Every pick keeps its top two scoring parts. The because line names them in plain words:

- "Readers who loved Primal Hunter compare it to it · 92% of listeners liked it"
- "Feels like Mistborn: epic, wondrous · Hugo winner"
- "Critics loved it · on 3 lists you follow"

The book sheet shows all six parts as a small breakdown, so the reader can see why a pick ranks where it does and say "less like this" with that in mind.

## Coverage and cost

- **Critic and Audible share data** are saved per book by the opinion warm-up, capped at 100 summaries and 150 Guardian lookups a day. Picks without them use the median.
- **Feel profiles** fill one book a minute, at most 300 AI calls a day, as now.
- No new hosts. No new background jobs.

## How we know it is better

Replay on the scratch copy, before and after, with the reader's real ratings:

- Picks the reader turned down (Mage Tank, System Change, Dissonance) and books like them fall.
- Sanderson-style epic fantasy appears once Mistborn, Stormlight and Tress are rated.
- Primal Hunter-style progression stays in the LitRPG row.
- Every because line names real signals.
- No more than a third of feel matches name the same book.

Then a live test on the scratch copy server, with the background refreshes off, before anything reaches arda.

## Prior art

- **MainakRepositor/Book-Recommender** (Streamlit, BookCrossing dataset): three rows. Unread books by authors the user rated; random books friends rated; and item-to-item collaborative filtering, where books are ranked by the Jaccard overlap of the users who rated them, dropping overlaps above 0.8 (other editions). It has no quality, review or mood signal. BookOrbit has one reader per server, so it cannot compute collaborative filtering itself. Audible's and Goodreads' "also liked" lists are the same item-to-item idea, computed over millions of readers, which is why part 1 leans on them.
- **Hybrid recommenders** pair collaborative filtering (what similar readers liked) with content (what the book is like). Part 1 is the first and part 2 the second. StoryGraph is described as mood, pace and genre led, built from readers' own mood tags; its users have asked for the collaborative half.
- **Bayesian average** (IMDb's weighted rating: `(v / (v + m)) * R + (m / (v + m)) * C`, with R the book's mean, v its count, C the typical mean and m the count at which the book's own mean is trusted half): part 3 uses this form for the rating and the Audible positive share, with C and m set per lane, and part 4 uses it for critic tone, with C the median.
- **Re-ranking for variety** (maximal marginal relevance) is already used. Research on explanations suggests varying the reasons too: For you should not be twelve picks all "because Primal Hunter". The variety step will treat two picks with the same top reason as closer.

## Decisions for the reader

1. **Weights.** Are 30 / 20 / 18 / 10 / 12 / 10 right, or should critics or awards count more for you?
2. **Critics and LitRPG.** Agree that no critic review means neutral, not a penalty?
3. **Hardcover moods.** Keep them as confirmation only (15+ readers), or drop them entirely?
4. **For you gate.** Should a book with no link to your books ever reach For you on awards and reception alone, for example a Hugo winner with 90% positive?
5. **Breakdown in the sheet.** Show all six parts, or only the because line?

## Not in this change

- Turning Reddit back on, which needs a new API route.
- Learning the weights from the reader's likes and dismissals. Possible later, once there are enough of them.

## As built (19 December 2026)

Built behind the feel ranking switch, off by default. Where the build differs from the design above:

- **Comparisons:** reader and critic comparisons count 1.5 times a plain vote; publisher copy counts 0.7, since a blurb's "for fans of" is marketing more than a reader's verdict.
- **Critics:** each book has one saved critic lean (positive, mixed or negative), not a per-review count, so the part is that lean drawn halfway to neutral: 0.75, 0.5 or 0.25. No critic review is a neutral 0.5.
- **Reception:** the mean of the rating part and the Audible share part, or the rating part alone when there is no share. A book with no Hardcover rating keeps its Audible stars.
- **Hardcover moods:** an agreeing mood raises the AI's confidence on that axis to the higher of the two; it does not move the AI's value.
- **Why each pick is there:** the line that says how the pick relates to the reader's books (feels like, compared in reviews, shares lists) comes first, followed by up to two of the top-scoring parts.
- **Top spots rotate, nothing is hidden for being ignored:** a book shown many days in the first four spots of a personal row with no reaction moves down within its row and comes back to the top later, stronger matches sooner. Ignoring a book is never read as a dislike; only "Not interested" removes a book, from every row including award rows. The full award page still lists every winner and nominee.

### Later work

Designed above but not built yet:

- A vote from a book the reader disliked or turned down counting against a pick at half weight.
- A list the reader often turns books down from counting less for them.
- The Highly recommended row driven by this score rather than by awards and lists alone.
- "Critics loved it" and "92% of listeners liked it" as reason lines.
- Averaging the two reception parts by how much each knows, and critic tone averaged over individual reviews.
