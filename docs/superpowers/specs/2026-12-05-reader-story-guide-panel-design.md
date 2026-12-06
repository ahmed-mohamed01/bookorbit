# Reader Story Guide panel (design, approved 2026-12-05)

## Intent

In the EPUB reader, the knowledge button opens the Story Guide for the book, cut at the page the reader is on,
instead of the older Book Knowledge panel. The Story Guide supersedes Book Knowledge; one viewer to improve.

## Goals

- Books with a Story Guide: the reader panel shows search, People / Places / Terms and the entry cards; tapping
  a card shows that entry's full sheet (who they are, role, Now, traits and profile sections, Timeline, Ties,
  info tips, folded names, name links) inside the panel.
- The cut matches the reader's current page: opening the panel saves progress, then fetches the cut. Reopening refreshes it.
  The cut follows the guide file's saved position, so reading another EPUB of the same book shows the guide as of that file's last saved place.
- Name links open that entry inside the panel; Back walks back through opened entries, then to the list.
- A "First mentioned" place in the same file jumps the reader there with Book Knowledge's Return / Continue bar and closes the panel.
  A place in another file keeps the normal peek route.
- Books without a guide keep the Book Knowledge panel unchanged.

## Non-goals

Story so far, Chapters, Timeline section and the map stay in the book's Story Guide tab. Book Knowledge data
and panel are untouched. The header tooltip stays "Book Knowledge" (ReaderHeader.vue is upstream-owned).

## Approaches

1. List + entry in the panel (chosen): fits a drawer, most reader lookups are about a name.
2. Whole guide in the panel: map and chapter lists cramped at drawer width.
3. Tab's pop-up sheet over the book: hides the page, no list to browse.

## Decided how

- The entry sheet body is split out of its dialog (StoryGuideEntityDetail.vue); the tab's sheet and the reader panel share it.
- KnowledgeReaderHost (fork-owned) chooses the panel; ReaderView.vue is not touched. The current file id comes from the route.
- Same right-hand drawer shell and widths as BookKnowledgePanel.

## Left to the builder

Exact list paging size, empty and error copy wording, loading skeleton.
