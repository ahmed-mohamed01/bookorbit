# Discover: pick by taste, not by link

Date: 27 December 2026. Status: draft for the owner's approval. Nothing is built.

This is a design for the BookOrbit server (`server/src/modules/recommendations`, branch `monitored`).
It is written in the Lectern repo because this session works there; it belongs beside the earlier
Discover designs in BookOrbit's `docs/superpowers/specs/` once a build session starts.

Lines marked **(my call)** are choices the owner has not made. Everything else under "Design" is
either the owner's words or follows from the code as merged in commit `1601a1cd4`.

## Why

The owner's words: BookOrbit should "keep track of books I am reading and books I like and bring
other books I may like to me". The sources are "scaffolding"; what is missing is "an algorithm to
improve what BookOrbit thinks I want". It has to know:

1. what I have read;
2. what a book, or a group of books, was about: the vibe, and what a reader would enjoy in it
   (what Cradle and Mark of the Fool have in common);
3. what someone who read it would also enjoy, "not just a book seller's idea of also bought";
4. what people with my tastes read, and which good, award-winning books fit my tastes. A Hugo
   winner with time travel: tell me. An award winner set in the 19th century: don't.

Tastes are several and depend on mood. Stressed: Beware of Chicken, Expeditionary Force. Energetic:
The Dictator's Handbook, The Alignment Problem. After Wind and Truth: more of that. The Final Empire
and The Alignment Problem are very different and equally enjoyed.

## What exists today

Read in the code, not measured:

- **Built around books and links.** A build starts from the reader's 30 strongest, most recent books
  (`selectSeeds`), collects what Audible, Goodreads, reader lists, threads and review comparisons link
  to each, and adds up points.
- **Two scores, by a switch.** With feel ranking off, the default: reader links 45, genre lane 20,
  reception 15, awards and lists 20. With it on, six parts: reader links 30, taste match 20,
  reception 18, awards and lists 12, critics 10, genre lane 10.
- **Taste never rejects.** Even with the switch on, a poor fit only loses points.
- **A book is 11 sliders.** Plus up to 4 themes from a fixed list of 24, which only break ties.
  "Inventive hero", "clever characters", "prose" and "competency" are none of them.
- **Fit is the mean over the 20 nearest pool books,** so a taste of three books is averaged with
  seventeen others.
- **Highly recommended is not personal.** It is pinned first on the page, above the personal rows. A
  book gets in by appearing in three different sources, where each list site and each award counts
  once (`browse/highly-recommended.ts`). It is the same for every reader; only "Not interested" books
  are taken out. The owner, 27 December: this "doesn't necessarily mean it matches my tastes. This is
  what we are trying to change."
- **Award histories bring in no books to the personal rows.** There, an award only adds points to a
  book another source found. One win also sits just under the bar for a book with no reader link
  (0.49 against 0.5).
- **The AI sees little of what is fetched.** Blurb, Audible genres, up to 10 critic excerpts and 10
  reader reviews cut to 600 characters, most-helpful first. Dropped: the other 30 saved reviews, the
  8-point review summary, most Hardcover tags, the genres and reviews on the Goodreads book page, and
  the words of Reddit comments.
- **The reader's own words are not read:** "My review" (`user_book_notes`), six of the seven CAWPILE
  scores, re-reads (`reading_attempts`) and reading pace.
- **Rows are fixed:** three fiction genres, nonfiction, "Something lighter", "More like" a 5-star book.

## Goals

1. A record of each book in words, built from every source BookOrbit already reads.
2. For each of the reader's books, how much they enjoyed it and what appealed to them, kept apart.
3. Several tastes per reader, each a group of their own books, never one blend.
4. Picking starts from the tastes: each taste finds, tests and shows its own books.
5. A pick must pass two tests: it fits a taste, and something independent backs it.
6. Award books are tested against the reader's tastes, and a winner that fits is shown.
7. Highly recommended shows only books that also fit one of the reader's tastes.
8. Acclaimed books that fit no taste keep one small row, labelled as outside the reader's usual.
9. The new ranking is measured against today's on the reader's real history before it replaces it.

## Not goals

- New outside sources. The list is settled (owner, 27 December). Award histories BookOrbit already
  saves start bringing in books; that is the only change to where books come from.
- New pages or a new page layout. The approved page design of 26 December stands.
- Guessing the reader's mood. Rows cover moods; the reader picks the row.
- Detecting dropped books. Dislike is marked by hand only: Abandoned, or finished with a low rating
  (owner, 27 December). No "Dropped it?" prompt.
- Training a "readers of X also read Y" model. A server has too few readers for one.

## What would make it a failure

- A book gets into a personal row on "also bought" links alone.
- A book is presented as a match for the reader on awards and lists alone, fitting no taste.
- A book is judged on its blurb or premise alone. The feel design of 18 December turned down blurb
  matching because it "groups books by premise, which brings back the Slime problem": a grim, slow
  reincarnation book shown to a reader of a light one. The owner said the same on 27 December: a
  blurb is "not enough info".
- Tastes blend into one, or a small taste is crowded out by the largest.
- The AI names a book or a reason that nothing else supports.
- An AI path the owner cannot change in settings.
- A reader's own reviews go to the AI with no way to turn that off.

## Constraints

- BookOrbit is a fork. New code lives in the fork's own module; hooks into upstream code stay as
  small as the feel design kept them (it reused the `discover-opinions` feature to avoid an upstream
  AI settings hook).
- AI calls use the existing client, the `discover-opinions` feature, and its daily cap (300 feel
  calls a day today). A new host needs the owner's OK.
- Postgres already has pgvector: upstream stores a 256-number vector in `book_metadata.embedding`.
  That vector hashes words and is not reused here. The AI client has no call for a text-matching
  (embedding) model yet.
- Goodreads is limited to 150 requests a day, one a minute, shared by every Goodreads job.
- The API stays additive. The official apps and an older Lectern must keep working.
- Screens appear whole. A build never shows a half-filled row.
- Tests run read-only on the scratch copy before anything reaches arda, as before.

## Approaches

1. **Tune today's engine.** Turn feel ranking on, adjust weights, add themes. Cheapest. It keeps the
   sliders and the book-by-book shape, so the owner's own reasons for liking a book still have nowhere
   to go.
2. **Upgrade the taste part.** Records in words and tastes, matched by meaning, feeding the existing
   20-point taste part. Smaller, but "also bought" still carries most of the points and nothing is
   ever rejected for poor fit.
3. **Pick by taste (chosen).** The same records and tastes, with the taste as the unit: starting books
   per taste, fit and backing as tests, a row per taste, and an AI that suggests and judges inside
   those tests.

Dropped: the AI choosing books outright (it invents and favours famous books), and a collaborative
model of our own (no data for one reader).

The owner asked what the revamp needs, settled its sources and answered its open questions, and did
not choose in so many words. Approach 3 is written up on that basis.

## Design

### 1. The book record

One per work, shared by all readers, saved like today's feel profile. It holds:

- **About:** two or three sentences on premise, setting or subject.
- **Appeal:** up to 8 short phrases for what readers enjoyed, in their words where possible
  ("an inventive hero who solves problems sideways"). Each is marked as said by many, some or few,
  and with the CAWPILE letter it speaks to (Characters, Atmosphere, Writing, Plot, Intrigue, Logic)
  **(my call)**.
- **Put-offs:** what readers who did not like it said, the same way.
- **Feel:** the 11 sliders and themes, kept as they are.
- **Tags:** genres and reader tags as the sources give them.
- **Compared to:** the "fans of X" comparisons already read.
- **How well known:** from how much text there was. A book known only by its blurb is weakly known.

It is read from everything the owner listed: Audible genres, blurb and reviews; Hardcover moods, tags
and rating; the genres and reviews on the Goodreads book page; Guardian and NPR critics; what Reddit
commenters say when they recommend the book (only where Reddit is switched on).

- Reviews are a balanced sample of favourable and critical ones, sized like the review summary's
  (24,000 characters), not the first 10.
- One AI call per book writes the sliders and the record together, replacing today's feel call
  **(my call)**.
- Records fill in the background for every book that gets judged, not only the best 300: the
  reader's own books first, then Highly recommended books, then the candidates nearest a pass
  **(my call)**. Reviews cost two
  Audible requests a book, so the fill takes days. Until then the book is weakly known.
- The Goodreads page is not required for a record, because of its daily limit. Its genres join the
  tags with no AI call. Its reviews are read for the reader's own books and for candidates close to a
  pass, and cause at most one rewrite of a record **(my call)**.

**Two matching vectors per book,** from a text-matching model: one from Appeal, Put-offs and Feel,
one from About and Tags. Fit leans on the first; the second is secondary **(my call)**. There is
never a vector of the blurb alone. This is the answer to the Slime problem.

### 2. The reader's side

Per reader and book, two separate things.

**How much they enjoyed it.** Today's verdict stays: stars, CAWPILE Enjoyment over stars, Abandoned,
"Not interested", series depth, fading with age. Added, in the owner's words "how fast I read, did I
drop and come back":

- a re-read raises it;
- finishing clearly faster than the reader's usual pace raises it **(my call)**;
- slow reading, a long pause, or dropping and coming back never lowers it **(my call)**, in line
  with the rule that a pause is not Abandoned.

**What appealed to them.**

- **The six other CAWPILE scores** weigh the book's Appeal phrases by their letter, in plain code. A
  high Characters score lifts the phrases about characters. The scores never leave the server.
- **"My review"** is read by the AI beside the book's record. It marks which Appeal phrases the
  reader confirms and adds any the reader named that the record lacks. One call per reviewed book.
  The owner allowed this on 27 December, "with an off switch".
- The reader's words outrank the crowd's: a confirmed phrase weighs more in that book's vector.

On 18 December the owner held Atmosphere and Writing back "for the replay". They are used here only
behind the new switch, and the test reports whether they help.

### 3. Tastes

Per reader, built from the liked books in the taste pool (up to 200, one per series).

- A taste is a group of the reader's books whose appeal is alike. A book may sit in two.
- It is represented by its own books, never by an average.
- It needs two liked series, or one the reader rated top marks or re-read **(my call)**.
- At most 12 tastes **(my call)**.
- The AI names each in a few words and one line, from what its books share.
- A taste keeps its identity between builds, so its row does not jump or rename itself.
- Each has a strength (how much and how recently the reader enjoyed its books).
- Disliked books form no taste. They count against picks close to them, at half weight as today.
- **"Not my taste"** on a row hides that taste and stops its picks, with an undo in settings
  **(my call**; the owner passed over the question of how to correct tastes).

### 4. Picking, per taste

1. **Starting books.** The budget of 30 is shared out: at least two per taste **(my call)**, the rest
   by strength. Candidates are gathered from each as today.
2. **Award and list books.** Every winner and nominee of every saved award year becomes a candidate
   (owner, 27 December), with list books as today. They are tested against every taste.
3. **Fit test.** A candidate is compared with that taste's own nearest books (up to 5), so a
   three-book taste is judged on its three books. The pass mark is set against how alike the taste's
   own books are to each other. A weakly known book cannot pass; it waits for its record
   **(my call)**.
4. **Backing test.** At least one kind of independent evidence:
   - readers link it to a book of that taste: similar lists, shared reader lists, review comparisons,
     threads, tier lists;
   - or it won a saved award. A win is enough on its own, from the owner's Hugo example;
   - or it stands high on lists and nominations, by today's bar. One nomination alone is not enough
     **(my call)**.

   Reader reception must not be poor. The AI naming a book is never backing.

5. **Order.** Books that pass both are ordered by the six parts of the scoring design, with the taste
   part now the fit to that taste. The new switch uses that six-part path itself, whatever the feel
   switch says. Weights come from the test.
6. **The judge** (last step to build). The AI gets the taste, its books with what appealed to the
   reader, and the top 20 candidates' records. It may reject a candidate and writes one reason sentence
   for each it keeps, using only what the record says. It cannot bring back a book that failed a test.

**The AI also names books for each taste** (last step to build): one call per taste. Each named book
goes through the normal lookup, gets a record, and must pass both tests like any other.

### 5. Rows

- **One row per taste,** strongest and most recent first, titled with the taste's name, with two of
  its books in the subtitle ("Like Beware of Chicken and Cradle"). A taste of one book is the "More
  like" row the owner approved, with the hook in its title.
- **"Picked for you"** takes the top of each taste in turn, so no taste owns it.
- Taste rows replace the genre rows and "More like". "Something lighter", "Next after", "Finish a
  series", list and award rows stay **(my call)**.
- **Both tests gate every personal row** **(my call)**: "Picked for you", the taste rows, "Next
  after" and "Something lighter". "Next after X" is tested against X itself and X's taste, so it is
  more like X and not what was bought with X. It may be short or empty.
- **Highly recommended** keeps its rule of three sources, which is its backing, and adds the fit
  test: a book shows only if it fits one of the reader's tastes. It is ordered by fit, then by number
  of sources. Each card says which taste it fits and names its sources. A book with no record yet
  waits. The row may be short; it is never padded with books that fit nothing.
- The plain Highly recommended, the same for everyone, stays under Lists and awards **(my call)**.
- **"Outside your usual"** (owner, 27 December: "Add the row"). One small row on For you for
  acclaimed books that fit none of the reader's tastes, so the page can widen a taste and not only
  feed it. The rules below are **my call**:
  - A book qualifies by the Highly recommended rule, three sources, and by failing the fit test for
    every taste. One award win alone is not enough here, since nothing about the reader backs it.
  - A book that fits a taste the reader hid with "Not my taste" is left out, and so is one close to a
    book they disliked.
  - A book with no record yet waits, since it cannot be shown to fit nothing.
  - Up to 8 books, spread across different kinds of book by the existing variety step, ordered by
    number of sources and then reader reception.
  - It sits below the taste rows. Its books never enter "Picked for you" or the daily pick.
  - Each card names its sources and nothing about taste. The subtitle says what the row is: "Widely
    praised, unlike what you read".
  - Reading, rating or liking one feeds the tastes as any book does. "Not interested" removes it and
    counts against books like it, as today.
- The daily pick is drawn only from books that passed both tests **(my call)**.
- A published list or award year shows whole, untested, as today.
- The reason sentence is a new optional field on a pick. The old structured reason is still sent, so
  older apps keep their line. The web app and Lectern each need a small change to show the sentence.

### 6. Settings and safety

- The new ranking sits behind its own switch, off by default, like feel ranking. Records, vectors and
  tastes fill in the background while it is off.
- The matching model is chosen in settings. Until one is set, builds rank as today **(my call)**.
  Changing it recomputes the vectors.
- "Use my reviews for picks" is a per-reader setting, on unless the reader turns it off.
- With the AI or the matching model down, a build uses what is saved. With nothing saved, it ranks as
  today. A failed build never replaces saved picks.

### 7. How we know it is better

The replay script and the hold-out check already exist. They are extended to:

- hide one liked series and everything read after it began, then rebuild from saved caches three
  ways: feel ranking off, feel ranking on, and the new ranking;
- report whether the hidden series was a candidate at all (the new ranking cannot fix that, so it is
  reported apart), and where it ranked each way, for each taste so small tastes are visible;
- report the share of top picks that fail the fit test.

The owner's own examples are checks:

- Cradle and Mark of the Fool share a taste, and so do Cradle and Beware of Chicken; The Final Empire
  and The Alignment Problem do not.
- A period-piece award winner reaches no taste row, "Picked for you" or Highly recommended. With
  three sources it may sit in "Outside your usual". A time-travel Hugo winner reaches a taste row if
  it fits.
- No book in "Outside your usual" fits a taste, a hidden one included.
- A book in three sources that fits no taste is absent from Highly recommended on the For you page.
- Picks the owner turned down before (Mage Tank, System Change, Dissonance) stay down.

**The bar (my call).** The new ranking is ready when it ranks the hidden series no worse than the
better of the other two overall, no taste does worse, and the owner's examples pass. The owner then
turns the switch on; nothing turns it on for them.

The replay covers steps 1 to 3 below by arithmetic over saved vectors. The judge is checked by eye on
a sample, since every replayed fold would cost AI calls **(my call)**.

## Build order

| Step | Built                                                                                                 | The owner can look at                 |
| ---- | ----------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 1    | Book records; the reader's side                                                                       | A record per book                     |
| 2    | Matching model, vectors, tastes                                                                       | Their tastes, listed with their books |
| 3    | Award candidates, picking by taste, rows, Highly recommended by taste, "Outside your usual", the test | New rows, scored against today's      |
| 4    | AI names books; the judge; reason sentences                                                           | Sentences on cards                    |

Step 2 ends with the owner checking the tastes. Step 3 is not started on tastes they say are wrong.

## Cost

From the figures in the feel design (18 December), not from a new measurement: a review summary read
about the same amount of text and 197 of them cost about $0.10. A record should cost about the same
each, so roughly $2 once for about 4,000 books (1,905 in the library, about 2,000 candidates), then
cents a month. Prices may have moved since.

- Every award winner and nominee adds to that. They are not counted yet; step 3 counts them and
  reports the size before the fill starts.
- The daily cap stays at 300 AI calls **(my call)**. The fill order above brings the useful records
  first.
- Vectors cost less than records. A build adds two or three AI calls per taste.

## Left to the builder

The grouping method, the pass marks, table shapes, prompt wording, how a taste keeps its identity,
how the matching model is reached with the smallest hook into upstream AI code, and the weights
(from the test).

## Decided with the owner, 27 December

- Dislike is marked by hand only. Books in "reading" are mostly samples; go by how far the reader got.
- A blurb is not enough. The record reads tags, genres, feel, reader reviews and online reviews.
- The source list is fine as it is.
- Award books: all winners and nominees, every saved year.
- Highly recommended must match the reader's tastes, not only count awards and lists.
- A small "Outside your usual" row keeps acclaimed books that fit no taste in view.
- The reader's written reviews may go to the AI, with an off switch.
