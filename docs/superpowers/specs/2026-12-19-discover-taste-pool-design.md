# Discover: judge picks against the reader's whole pool of books

Status: draft for review, 19 December 2026. Builds on `2026-12-18-discover-feel-ranking-design.md`.

## Problem

Discover finds candidates by asking "who points to this book": Audible's "listeners also enjoyed", Goodreads similar books, reader lists. That is purchase overlap. It says the same people bought both books, not that the pick is as good as, or feels like, what the reader loved. The reader's complaint: Mage Tank is nowhere near Chrysalis in quality or vibe, and System Change is a poor match for Primal Hunter.

The two checks added so far each judge a pick against a single book, and both failed in the replay on the arda library copy:

- **Feel** matched each pick to whichever one of the reader's books it resembled most. 1% Lifesteal, suggested by Primal Hunter, took its feel from Last Ride. Profiles built from blurbs are so alike (similarity 0.8 to 0.98) that the closest book is close to random.
- **Review quality** read Audible reviews and compared a pick with the seed that suggested it. Audible reviews score the reader's own loved books low (Chrysalis 0.4, Wind and Truth 0.2), because late series books and the "most critical" sample draw complaints from long-time fans. No seed set a bar above Mage Tank's 0.6.

## Goal

Judge every candidate against everything the reader has read and how they felt about it, so that one seed never decides on its own:

1. A quality bar learned from the reader's own ratings set beside each book's community rating.
2. A feel score measured against all liked books, minus closeness to disliked ones.
3. The "because you read X" line keeps naming books, now the ones that contributed most.

Not in scope: collaborative filtering across users (one reader per server in practice), new candidate sources, and the variety step, which stays as it is.

## The taste pool

The pool is every book on the reader's shelf with a known opinion. Each member gets a **verdict** from -1 (disliked) to +1 (loved) and a **weight** for how sure that verdict is.

| Evidence                                                               | Verdict                         | Weight |
| ---------------------------------------------------------------------- | ------------------------------- | ------ |
| Rating 5                                                               | +1                              | 1      |
| Rating 4                                                               | +0.5                            | 1      |
| Rating 3                                                               | -0.25                           | 1      |
| Rating 1 or 2                                                          | -1                              | 1      |
| CAWPILE score, when present                                            | from its total, the same scale  | 1      |
| Read, no rating                                                        | +0.4                            | 0.5    |
| Series read on past book 3                                             | +0.6 for the series' first book | 0.7    |
| Abandoned, or a dismissed Discover pick                                | -0.8                            | 0.8    |
| Book 1 of a series read, sequels out for over a year and never started | -0.3                            | 0.4    |
| Reading now, past a tenth                                              | +0.3                            | 0.4    |

Every weight fades with age the way anchors already do (`selectAnchors`). A series counts once, as its first book, so twelve Primal Hunter books don't outvote everything else.

On the arda copy this gives 369 read books but only 51 ratings (31 fives, 17 fours, 3 lower) and no abandoned books. Dislikes are therefore thin, so every negative signal is kept, and the stalled-series rule matters.

## Signal A: a quality bar from site ratings

Stars in the 4.5 to 4.8 range on Audible don't separate books. Hardcover and Goodreads averages spread wider, and what matters is where this reader's likes and dislikes fall on them.

1. **Calibrate:** for each pool member with a community rating, pair (site rating, genre lane) with the member's verdict. Fit, per site, a simple monotone curve from site rating to expected verdict for this reader: isotonic regression, falling back to a straight line under 30 points. Fit within each genre lane that has 15 or more points, otherwise on all of them. LitRPG and literary fiction sit at different averages.
2. **Score:** a candidate's quality part is the curve read at its own site rating, mapped to 0 to 1. A candidate under 100 site ratings is drawn toward the middle in proportion.
3. **Neutral when unknown:** a candidate with no site rating, or a reader with under 15 calibrated pool members, gets the build's median part. This follows the rule already set for feel.

The part replaces the Audible star part (`ratingPart`) when it is known. The weights stay out of 100, so with the switch off nothing changes.

**Sources, in order:** Hardcover (rating and ratings count already come through the metadata client, needs the key), then Goodreads (rating is on the book page the Goodreads client already reads, spaced at one request a minute). Library books may already carry a community rating in `book_community_ratings` from metadata refresh; the arda copy has none, so the pool needs its own fill: the reader's read books first, then candidates. Results are cached per work with a 90 day refresh.

## Signal B: pooled feel

For a candidate with a profile:

`feel = Σ wᵢ · vᵢ · sim(candidate, i) / Σ wᵢ · |vᵢ|`, over pool members with a profile and a similarity

with sim centred on the build's typical similarity first, as the fix of 19 December already does, so a typical pair counts for nothing. The result runs from -1 to 1 and maps to the 0 to 1 part. Only the 20 nearest members count, which keeps one large series of mild likes from flattening the score.

This uses the same feel profiles. It is only worth turning on once profiles discriminate, which means Hardcover moods or reviews in the profile prompt. Blurb-only profiles stay too flat, whatever the formula.

## Signal C: votes stay, explained by the pool

Candidate votes stay as they are today: each seed's vote is already weighted by the reader's opinion of it. Two changes:

- A vote whose seed is a pool member with a negative verdict counts against the pick, as disliked seeds already do.
- The reason line names the two pool members that added most to the pick's score across votes, feel and quality, for example "Because you loved Chrysalis and He Who Fights with Monsters".

## What is removed

The Audible review-quality check from 19 December (`quality/`, `pipeline/quality.ts`) is taken out before anything is committed. Review text measured complaints, not the reader's taste. The saved verdicts on the scratch copy go with it.

## Testing

- Unit tests for the pool verdicts, the curve fit and its fallbacks, and neutral handling.
- The replay script on `bookorbit_discover_replay`, before and after, with each pick's quality part, the curve point it read, and its top two pool members.
- The success check is the reader's own examples. Mage Tank should land below Chrysalis-like picks unless its community rating sits where the reader's 5-star LitRPG sit. System Change should rank on its own rating against the reader's progression fantasy, not on Primal Hunter alone.

## Open questions

1. Hardcover key on arda, or Goodreads only? Goodreads at one page a minute takes about 6 hours for 369 books plus top candidates on the first fill.
2. Should finished-but-unrated count as +0.4, or is "read" too weak to mean liked for this reader?
3. Is the stalled-series rule right? Some series are simply waiting for the reader to get to them.
4. Should the reason line ever name a disliked book ("less like X")?

## As built (19 December 2026)

Built behind the same feel ranking switch, off by default. Where the build differs from the design above:

- **A series' member is its newest book, not its first:** that is the book that already has a feel profile (anchors and seeds are queued for one), and the verdict is the mean over the series' books.
- **What counts, and how much (revised after review the same day):** a rating fades from when it was given, over three years and never below 0.6, so rating an old favourite brings it back. Recent reads are often time filler, so an unrated finish counts at most 0.4 and fades over 120 days, and a book being read counts 0.2. Within a series, ratings decide the verdict; an unrated series read three books deep counts as a strong like.
- **Dislikes:** a book marked abandoned and a Discover "Not interested" pick both join the pool at -0.8. Dismissed picks need not be in the library, count from the moment they are made, and fade like a rating (three years, never below 0.6), so a pile of old dismissals cannot crowd likes out of the pool. A long pause is never read as abandoned, since the reader leaves books and comes back.
- **Books being read** count only while the reader has had a session in the last 30 days, the same rule the anchors use.
- **Lanes by neighbours:** instead of genre lanes, each pick's Hardcover rating is shifted by how far the reader's 20 liked books nearest it by feel sit from the median of the reader's liked books, so a LitRPG pick is read against LitRPG ratings.
- **Verdicts reuse the seed weights:** a rating, or CAWPILE Enjoyment when used, mapped to -1..1 through `opinionWeight` (5 stars 1, 4 stars 0.8, finished unrated 0.6, 3 stars 0.3, 2 stars -0.5, abandoned -0.7, 1 star -1); a book being read past a tenth counts +0.3; a Discover like +0.8. Faded with a one year half-life, never below 0.25.
- **One curve, shifted per pick:** reading rows carry no genres, so the curve is fitted on all pool books (a point counts by the member's weight times min(1, ratings / 20)) and each pick's lane shift is taken from its neighbours.
- **The curve's range is set by the reader's books** between their 10th and 90th percentile Hardcover rating, so a pick's part is where its rating sits on the reader's own spread.
- **Ratings come only from Hardcover,** saved with the feel profile from the same search. Goodreads ratings are not read yet.
- **Not built yet:** the stalled-series negative, negative votes from disliked pool books, and the two-book reason line. The feel signal still names one book, now the liked pool book that adds the most.
- **The review-quality check is removed,** as planned.
- **Variety (maximal marginal relevance) lambda is 0.85,** chosen from the replay of 19 December.
