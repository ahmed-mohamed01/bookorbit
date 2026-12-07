# Fork Changelog

Releases of the ahmed-mohamed01/bookorbit fork. Versions are `v<upstream base>-m<N>`; see [FORK_MAINTENANCE.md](FORK_MAINTENANCE.md). Upstream changes are in the [upstream releases](https://github.com/bookorbit/bookorbit/releases).

## v3.12.0-m1 - 2026-12-07

Upstream base: v3.12.0 · Previous: v3.11.0-m1

### Highlights

- **Up to date with upstream BookOrbit 3.12.0**: plus upstream `main` up to 8ce8bae54. Queue read-alouds and story guides for many books from the library, read-alouds that follow the audiobook's own timing, an option to run part of read-aloud generation on a remote server, fresher series, author and dashboard covers, and book requests filed into the default folder for their format. Publishing story guides to Guide Hub stays off in this fork.
- **Story Guide in the reader**: open the guide while reading, cut at your position. Names in cards link to their own entries and alternate names fold together. Characters get portraits drawn from the chapters they appear in, and terms and places get descriptions.
- **Read-alongs keep syncing after metadata edits**: a read-aloud made from an audiobook stays in sync when only the audiobook's metadata changes, instead of needing a rebuild.

### Features

- **story-guide:** chapter-grounded portraits and term and place descriptions (e139e583c)
- **story-guide:** open the Story Guide in the reader (61a052ea1)
- **story-guide:** link names, fold aliases and tip origins in the viewer (4c92a170c)

### Fixes

- **story-guide:** show the newest line when a card has no intro (1369377d7)
- **story-guide:** stop the star map panel at Now (11ce56098)
- **story-guide:** read names in passage order so rebuilds hit the cache (a51667582)
- **story-guide:** harden the strand wait and reuse cached world cards (e7d3f9d5c)

### Performance

- **story-guide:** pin routing and overlap profiles with strands (af212e338)

### Upstream syncs

- Merge upstream/main (v3.12.0 + 10) into monitored (0e1f7337a)

## v3.11.0-m1 - 2026-12-04

Upstream base: v3.11.0 · Previous: v3.5.0-m1

### Highlights

- **Up to date with upstream BookOrbit 3.11.0**: plus upstream `main` up to 9f59146e3, including sharing story guides between editions, story guide export, import and restore, an achievement reset, and work counts in the browse header.
- **Improved story guides, across a whole series**: upstream's story guide, extended and no longer limited to the iOS app: it works on the web and in third-party apps. A guide now follows the story across every book in a series, carrying characters, ties and what happened in earlier books into the next one. Character and place cards gain dated facts, relationships and a timeline, all cut at your reading position, with peek links between entries. A star map follows you as you read, and each guide shows its build stats. Settings switches between this pipeline and upstream's.
- **Edition sync and read along**: an ebook and its audiobook sync positions from a read-aloud timing index, and the ebook reads along with the audio. Sync sits in the book page's right rail, with queue and failure monitoring in Settings.
- **Watchlist**: an Upcoming tab for future releases, auto-download chosen per book, editable author watch settings, and display options for an author's book list.
- **Faster browsing**: lighter browsing views, smaller app chunks, cached static assets and covers, and thumbnails made ahead of time.
- **Audiobooks to M4B**: MP3 books are converted to M4B as soon as the Book Dock files them.

### Features

- **story-guide:** switch between plus and upstream pipelines (bd5d2baf5)
- **story-guide:** peek links and plus review rounds 1-2 (18c044721)
- **server:** story guide plus series cards, review fixes and fact info box (wip) (bf9e348b1)
- **client:** story guide star map follows the reader (e7a8b8fb9)
- **client:** story guide profile card, dated ties and build stats footer (724f5e855)
- **server:** story guide plus beta pipeline, review fixes and build stats (67e6689a6)
- **server:** retype story guide plus fiction ideas (wip) (9f808edae)
- **server:** add story guide plus card pipeline (wip) (2aa69580f)
- **story-guide:** add a toolbar with search, and tabbed entry sheets (0d8812122)
- **book-knowledge:** judge junk in both modes, decide fiction or nonfiction, and fix spoiler and filtering bugs (2ec0d524b)
- **story-guide:** page Previously and the Timeline, and redesign the entry sheet (86b8c09e2)
- **story-guide:** rank names from what you've read and show where a character was last seen (78a23f894)
- **story-guide:** story guide tab on the book page (64ebd047e)
- **book-knowledge:** build story guides through the AI job engine (e0a4e3f3d)
- **book-knowledge:** fiction entry gates, alias and description fixes (4f7f02ff2)
- **monitored:** keep Audible audiobook covers on Watchlist works (#26) (fb7a98fa9)
- **book-knowledge:** reader panel and term cards (266f8aab0)
- **book-knowledge:** spoiler-safe book knowledge index, reader API and X-Ray build (a98516166)
- **jobs:** drag handles, Move to top menu and request drawer in Jobs (1405d0857)
- **jobs:** queue actions and reordering for fork job queues (4ac0c1199)
- **edition-sync:** re-index a ready book from scratch (a7bad346c)
- **cover:** make missing thumbnails ahead of time and shrink new ones (86442fe5e)
- **reader:** read along from the edition sync timing index (8a81f6e44)
- **server:** convert MP3 books to M4B as soon as the Book Dock files them (3a71ae2c1)
- **server:** add a fork tool that converts audiobooks to M4B (645cefb86)
- **read-aloud:** run remote worker jobs in a local work folder (17d2508ef)
- **edition-sync:** monitor the queue and failures on the settings page (645f16986)
- **edition-sync:** fold position sync into the book page right rail (b9237c7fa)
- **edition-sync:** keep the timing index when only metadata changes (b6fc77e40)
- **edition-sync:** sync editions from a read-aloud timing index (7324b6488)
- **watchlist:** give upcoming releases their own tab (996aa51c5)
- **watchlist:** drop the per-format owned counts from author cards (6b4348fb9)
- **watchlist:** choose auto-download per book (c33fdf899)
- **watchlist:** restyle the author book bar with local search and a pinned toolbar (f4135cbf0)
- **watchlist:** edit an author's watch settings (0552b14cf)
- **watchlist:** add display options to the author book list (1fc329266)

### Fixes

- **story-guide:** drop a needless regex escape (dad923086)
- **story-guide:** show card lines as sentences (9d7a0971e)
- **server:** story guide plus rechecks first-sight card openings (33ea6e5fa)
- **reader:** centre narration controls inside the reader content wrapper (67f2a51d9)
- **server:** settle discarded batch units and mark chapters transactionally (ec83d1dba)
- **book-knowledge:** follow the AI settings toggle and drop the old switch (2c27a6187)
- **docker:** rebuild the read-aloud worker's runtime stage on every image build (74e027ce1)
- **book-knowledge:** bump onnxruntime-node to 1.31.1 to clear the adm-zip scan failure (31b6a145d)
- **requests:** Shelfmark search time limit and full time for searches you start (e48297876)
- **requests:** keep the release file list inside its card on phones (f3b270404)
- **read-aloud:** split audiobooks without losing or repeating audio (4272a1137)
- **reader:** stop xHE-AAC re-encodes hanging on decoder garbage (646a74269)
- **reader:** keep read-aloud timings in step for xHE-AAC audio (2f77474c3)
- **server:** stop repeat finishes from adding empty reads (589c8f710)
- **docker:** upgrade base packages in the read-aloud worker image (be24a4255)
- **scanner:** re-read file metadata only when the leading source changes (66f6e2948)
- **watchlist:** follow the Authors page rule for author artwork (74ac0e92d)
- **watchlist:** remove the watchlist line from the editions card (f398d9e78)
- **watchlist:** open book details from covers that have art (374bbc5ab)
- **docker:** install the pnpm version packageManager pins (d0600f95d)
- **client:** stop the browse header folding into a scroll loop (e82f98c12)
- **deps:** bump undici and zod past HIGH advisories (3b93006ce)
- **docker:** bump Node base image to 26.12.1 (#1912) (26efbc892)
- **watchlist:** drop the watching switch from owned formats (7c64dfd1d)
- **watchlist:** show books hidden on the author page under the Hidden filter (835dff8c8)

### Performance

- **client:** remove blur, stagger and will-change from browsing views (c0d6a3082)
- **client:** split vendor and icon chunks and overlap app boot (d2ee831d4)
- **client:** share progress refresh scheduling and cache session settings (780315a4a)
- **server:** cache static assets, portraits and hot aggregate queries (b2377188c)

### Security

- **deps:** rebuild kepubify with go 1.27.4 (e21a64972)
- **docker:** drop npm from the read-aloud worker runtime image (37033b4c0)

### Maintenance

- **server:** give eslint an 8 GB heap (a630f6ad7)
- **server:** move fork indexer and series merge code out of upstream files (27c1a6a45)
- **server:** move the ABS read import into a fork service (2a745849d)
- **server:** move fork admin request routes into a fork controller (06f14b9b7)
- **story-guide:** fix the lint and type errors in the story guide tests (e1c5ec3ae)
- **fork:** enforce FORK_MAINTENANCE.md with git hooks (8af843fb8)
- move fork code out of upstream files (515e59ba6)
- reuse upstream helpers in place of fork copies (9699e90f5)
- **edition-sync:** lay out edition sync settings as one-line rows (313e45309)
- **watchlist:** type the author modal spec mocks (b90999ebf)
- **release:** bake the release version into the tagged image (7be5b89dc)

### Upstream syncs

- Merge upstream 9f59146e3 into monitored (bfea55fab)
- Merge upstream 1b6847ee4 into monitored (2e0c36f71)
- Merge upstream v3.10.0 into monitored (6f4ce6a7e)
- Merge upstream v3.9.0+43 into monitored (33b0c8afa)
- Merge upstream v3.9.0 into monitored (7beae24bf)
- Merge upstream v3.8.0 into monitored (70c6a7cb0)
- Merge upstream v3.7.0 into monitored (5645466f9)
- Merge upstream/main (76450d6dd) into monitored (6bfeb748f)
- Merge upstream/main (ab9bd0099) into monitored (a9e5154f4)
- Merge upstream v3.6.0 into monitored (ef2a42e31)

## v3.5.0-m1 - 2026-10-22

Upstream base: v3.5.0 · Previous: v3.4.0-m6

### Highlights

- **Up to date with upstream BookOrbit 3.5.0**: the rebuilt KOReader plugin with four-way annotation sync, a customizable sidebar, correcting an author's metadata match, release-page links with hold-for-review imports, and new smart-scope and read-along filters, plus upstream `main` fixes for KOReader menus, series lists and night-mode covers.
- **Pick the files you want from a torrent**: View files now shows a folder tree for every release. Grab only the selected files, batch-grab several books from one pack, or add books to a torrent already in your client. BookOrbit also reads a release's format and book count from its .torrent, so trackers that state neither (such as Nyaa) can still reach your preferred tier.
- **Watchlist improvements and better error handling**: a library file is no longer owned by several Watchlist works at once, so bundles, translations and split parts stop showing as owned. Adding or refreshing an author returns at once while the catalog fetch runs behind it. A Hardcover failure shows a banner with Retry now instead of an empty author, and is retried automatically.

### Features

- **reader:** play narration from the book's playlist as one timeline (275d9d62)
- **monitored:** share or move a file when matching it by hand (f531a10d)
- **watchlist:** search watchlist books from the page search bar (eaa719c5)
- **watchlist:** link watched authors from the add panel (4ee16e4e)
- **watchlist:** fetch author catalogs in the background (efec91ce)
- **web-serials:** volume-first acquisition for light novels (7d5cd1ee)
- **server:** read English from a tracker's English-translated category (864a576d)
- **client:** check releases in the picker as they scroll into view (ee3791e1)
- **server:** learn a release's format and book count from its .torrent (5184a5f7)
- **client:** folder tree for every View files panel (8939352d)
- **server:** add books to a torrent already in the client, retry batch imports (978ca1e5)
- **server:** batch grabs from a release's folder tree (5b695a46)
- **server:** download only the selected files of a torrent (edc54f02)
- **monitored:** classify watchlist works with Hardcover's own signals (144ee1f9)
- **watchlist:** review hidden works across all authors from Releases (97f57f8c)
- **cover:** add a per-slot placeholder cover switch (e684b738)
- **book-requests:** stream manual release search results (9ac0d373)

### Fixes

- **server:** keep release inspection facts out of the upstream schema barrel (85b13f7d)
- **monitored:** keep the author watchlist lookup working when Hardcover throttles (657303f6)
- **reader:** keep narration audible into a new chapter in the background (d49473ca)
- **watchlist:** drop the chevron from the owned files folder row (9a0fc56f)
- **watchlist:** keep a split part as a possible match for the whole book (18938872)
- **monitored:** close gaps a review of one-file-one-work found (046bf703)
- **monitored:** give each library file to one work (c542fe66)
- **web-serials:** leave releases that do not name the series unmatched (b6eb6785)
- **web-serials:** count only unsettled volumes in the download heading (1f76b4d0)
- **server:** mark Elscione releases from Shelfmark as English (3b6e90b9)
- **server:** drop releases whose title names the other medium (97b7c003)
- **watchlist:** stop a shared title front from claiming a sub-series (d6112ee6)
- **monitored:** count release distance in days, then months, then years (53fd7ec9)
- **monitored:** read release dates through the probe and the owner's choice (15377b6d)
- **web-serials:** list Suwayomi repositories from extension stores (7841d580)

### Maintenance

- **reader:** log why narration could not start the next section (3db2cbb6)
- skip the kepubify Go x509 advisory in the image scan (b7968de3)
- **release:** describe release.mjs as an on-demand release step (a1662681)

### Upstream syncs

- Merge upstream/main into monitored (dab8e27b)

## v3.4.0-m6 - 2026-10-18

Upstream base: v3.4.0 · Previous: v3.4.0-m5

### Fixes

- **monitored:** match a trailing "Book N" title to the bare number (1b21dcb8)

## v3.4.0-m5 - 2026-10-18

Upstream base: v3.4.0 · Previous: v3.4.0-m4

### Features

- **authors:** mark watchlisted authors and offer removal (078fd7fb)

### Maintenance

- **release:** give upstream releases their own entries in the fork's list (9f3c8586)
- **release:** force-fetch version tags that origin holds as annotated copies (87dd2a15)
- **server:** move Shelfmark schema out of the Drizzle migrations (a6169799)

### Upstream syncs

- Merge upstream/main (ce118e38) into monitored (660d204e)

## v3.4.0-m4 - 2026-10-18

Upstream base: v3.4.0 · Previous: v3.4.0-m3

### Highlights

- **Watchlist asks before it guesses**: a library book with the same title but a different series number is no longer counted as owned or missing. It is flagged as a possible match and held back from automatic downloads until you accept or reject it. Your answers, and any book you link or unlink by hand, stick across every refresh.
- **Later volumes stop hiding behind volume one**: owning the first book of a series no longer marks Volume 6 or Book Seven as owned, so their releases get grabbed. The same check keeps Position sync from pairing different volumes.
- **Kind filters on the author page**: companions, box sets, translations and other non-book entries stay out of the watchlist by default, and the author page filters by kind instead of a review tray.
- **Torrent file lists for magnet releases**: when an indexer offers both a magnet and a .torrent, View files shows the real file list before you grab.

### Features

- **server:** list a release's files when it has a .torrent beside its magnet (4c6e5aef)
- **client:** give watchlist authors a silhouette placeholder (bc46fbeb)
- **server:** flag uncertain watchlist matches and let the owner fix them (3ff0c7e9)
- **monitored:** turn the author page Display menu into kind filters (25a25036)
- **monitored:** keep companions, box sets and translations out of the watchlist (4a2888ce)

### Fixes

- **series:** draw a full-size titled fallback for empty series stacks (c3e17e65)
- **client:** draw watchlist book covers with the shared placeholder (645f2a17)
- **monitored:** stop matching a different volume as the owned book (859ebb1e)
- **server:** re-run audiobookshelf matching after new books are added (5a5c2eb0)

## v3.4.0-m3 - 2026-10-17

Upstream base: v3.4.0 · Previous: v3.4.0-m2

### Highlights

- **Universal search**: Search your library, Watchlist, manga, light novels and Hardcover from one place with Cmd+K, and request or follow books you don't have yet straight from the results.

### Features

- **client:** search beyond the library in the command palette (4cc97f3d)

### Maintenance

- **release:** publish fork releases to the fork, not its parent (17e7b33e)

## v3.4.0-m2 - 2026-10-17

Upstream base: v3.4.0 · Previous: v3.4.0-m1

### Highlights

- **Watchlist**: The Monitored feature, revamped with a book panel that is easier to navigate and follow. Mark a book as a comic, anthology, collection and more, and the choice persists across refreshes.
- **Bulk downloads**: Select multiple books on the Watchlist and request their ebooks, audiobooks or both in one go.
- **Shelfmark integration**: Allow a self-hosted Shelfmark instance to be connected to BookOrbit as an indexer and download provider.
- **More series from metadata**: Books that belong in multiple series can fetch multiple-series membership from metadata sources that offer multiple-series.

### Features

- **server:** add Elscione as a Shelfmark source (a2d9d6f5)
- **client:** redesign the watchlist book panel around format cards (dc0bdc3e)
- **server:** add watchlist Mark as and keep owner choices across refreshes (3dfe54f0)
- **metadata:** fetch other series from providers that list several (bd41d2d7)
- **server:** add Shelfmark as an indexer and download client (3ef6a6c8)
- **client:** add watchlist select mode, bulk bar and sources picker (3bd7dcb6)
- **server:** add watchlist bulk requests and per-request release sources (9b83cd1e)
- **books:** show the artist on the book page (002ff467)

### Fixes

- **docker:** clear the novel-sources image scan findings (f70d82fa)

### Maintenance

- **release:** backfill fork releases and introduce the fork in the README (7c735d3e)
- **release:** cut a fork release on every monitored push (a0d8fb51)
- **client:** move the watchlist onto the shared browse header (84865384)

### Upstream syncs

- Merge upstream/main (428aefe8) into monitored (248f6bb4)

## v3.4.0-m1 - 2026-10-16

Upstream base: v3.4.0 · Previous: v3.3.0-m1

### Highlights

- **Manga and light novels**: Find a series, pick the chapters or volumes you want, and BookOrbit downloads them into your library. Requires a [Suwayomi](https://github.com/Suwayomi/Suwayomi-Server) instance for manga and the [novel-sources](https://github.com/ahmed-mohamed01/bookorbit/pkgs/container/bookorbit-novel-sources) container for light novels. See the [setup guide](https://github.com/ahmed-mohamed01/bookorbit/blob/monitored/docs/WEB_SERIALS_ADMIN.md) and the [user guide](https://github.com/ahmed-mohamed01/bookorbit/blob/monitored/docs/WEB_SERIALS.md).
- **Mini player**: Read-along narration keeps playing in a mini player after you close the reader.

### Features

- **web-serials:** get manga and light novels from online sources (bbd8890b)
- **server:** keep community ratings for watchlist books and show them in the drawer (6829a0d8)
- **client:** rework the watchlist drawer and cards around one status per format (98c7120d)
- **reader:** make the background narration pill movable and survive a reload (ae6e46db)
- **reader:** keep read-along narration playing after the reader closes (5dcd3d73)

### Fixes

- **monitored:** keep request ids and announcements across catalog churn (#2) (b7234861)

### Upstream syncs

- Merge upstream/main (2cc0906d) into monitored (5bee4da3)

## v3.3.0-m1 - 2026-10-13

Upstream base: v3.3.0 · Previous: v3.2.0-m1

### Highlights

- **Monitor from the author page**: Start monitoring an author without leaving their page. Monitoring is now per author only.
- **Cleaner release list**: Adjustable row density, a header filter, and release counts you can trust.

### Features

- **authors:** monitor an author from their page (fde1eb1d)
- **monitored:** add release row density and a header filter (1fbf3fd4)

### Fixes

- **monitored:** count releases the way each view draws them (d84b028a)
- **client:** show the global search above sticky page headers (54374ad5)
- **books:** stop Your Reading clipping and keep badges on one row (2a094632)
- **monitored:** keep long omnibus slugs inside the work id column (ac2f68d7)

### Maintenance

- **monitored:** remove the Books tab and per-book monitoring (7623eba8)
- **books:** remove the read-aloud sync card from book details (92d2afe3)
- **client:** drop the link badge from Currently Reading stacks (01a6022f)

### Upstream syncs

- Merge upstream/main (ddc7e848) into monitored (3675908d)
- Merge upstream/main (3e993af1) into monitored (0e9eff95)

## v3.2.0-m1 - 2026-10-11

Upstream base: v3.2.0 · Previous: v3.1.0-m1

### Highlights

- **Position sync, rebuilt**: A clearer Position sync panel that shows how the ebook, audiobook, read-along and Audiobookshelf item are connected, and what needs attention.
- **More accurate read-along sync**: Reworked the readalong-audiobook position sync to be more acurate.
- **One book, one reading history**: Linked ebook and audiobook editions share one spot in Currently Reading and one reading log.
- **Narration player**: A proper player for read-along narration, with smoother chapter changes.
- **Requests from monitored releases**: A new release of a monitored book can file its download request automatically.

### Features

- **client:** lay the Position sync panel out as one spine with an audio group (64caf342)
- **server:** let an edition link keep its read-along without an ebook (4e57b77d)
- **client:** redesign the Position sync panel as a modality chain (1721b7a1)
- **server:** expose paused Audiobookshelf matches, read-along attach and stale alignment (0bae4bec)
- **dashboard:** stack linked editions in Currently Reading (ae77dd9f)
- **books:** merge a linked work's sessions into one reading log (84951fde)
- **notifications:** expand long items, request from a release, open the request (cdc8c935)
- file download requests when a monitored release arrives (50ace8ff)
- **sync:** map read-alongs through stored narration offsets and show honest sync states (8b7ac97d)
- **reader:** replace the read-along narration bar with a pill and full player (9cfe46c2)
- **reader:** start read-along at the audiobook default speed (34ffb9c5)

### Fixes

- **reader:** save read-along progress on an interval instead of every sentence (53dc6727)
- **reader:** stop read-along repeating words after a stall (939a27dd)
- **client:** trim the Position sync panel and keep its rail joined (60301c9b)
- **reader:** keep the linked ebook's progress live while the audiobook plays (9748c4b6)
- **server:** stop proposing a sibling volume as the edition pair (fd4474e9)
- **monitored:** drop a subtitle that is nothing but a marketing tail (6da39c6b)
- **monitored:** store catalog titles without their marketing tail (02eddbce)
- **client:** keep the request table's title column readable (8c2acab7)
- **reader:** stream read-along audio so chapters change without a pause (0884dd1e)
- **auth:** let WebSocket messages past the global JWT guard (21087740)

### Maintenance

- **client:** remove the Reading Log position sync popover (e867698c)
- **release:** add fork issue, versioning and release protocol (126e2225)
- **notifications:** mark release announcements with their own icon (32c2df7f)
- record the read-along narration player overlay in FORK_MAINTENANCE.md (c139ab0c)

### Upstream syncs

- Merge upstream/main (8fecae94) into monitored (271b7419)
- Merge upstream/main (2855dbb8) into monitored (3ffbdd6a)

## v3.1.0-m1 - 2026-10-01

Upstream base: v3.1.0

### Highlights

- **Audiobookshelf sync**: Listening progress, finished books and sessions from Audiobookshelf show up in BookOrbit, and BookOrbit positions can be pushed back.
- **Position sync**: Link an ebook and its audiobook and pick up in one where you left off in the other. Requires link map to be built via whisper from the link panel in book description
- **Storyteller read-alongs**: Create read-along EPUB3 books from an ebook and its audiobook through your Storyteller server.
- **Monitored authors and books**: Get notified when an author or book you follow has a new release, and download the formats you want automatically.
- **Audiobookshelf sidecars**: The scanner picks up Audiobookshelf metadata and cover files.

### Features

- **audiobookshelf:** show the Audiobookshelf link in Position sync and harden the push (2762bf11)
- **audiobookshelf:** push BookOrbit listening positions back to Audiobookshelf (67890d95)
- **client:** compact the link edition panel into a position sync timeline (eb19fb30)
- **reader:** sync read-aloud progress across linked audiobook and read-along books (85ed5bdf)
- **audiobookshelf:** sync listening position to the linked read-along book (97a0a7e8)
- **reader:** resume read-along following once the highlight is back in view (b728500c)
- **reader:** keep read-along playing while the reader scrolls (4bed34e9)
- **storyteller:** resume read-along builds after a restart and pin their notifications (a0fb628f)
- **storyteller:** queue read-along builds and notify progress (d6914d5b)
- **storyteller:** cancel builds and keep read-alongs attached across relinks (503667c6)
- **client:** redesign the Link edition and Position sync popovers (c2c8704b)
- **storyteller:** generate read-along EPUB3 books via Storyteller (cc673424)
- probe each format's own release date for monitored works (bc85ef60)
- detect monitored releases and notify their owner (a0701121)
- **metadata:** start a monitor from the request destination settings (13dc8d82)
- **metadata:** let the monitored catalog collapse its sections (00210fd0)
- **metadata:** warn when the releases feed has no audiobook dates (a31ea7af)
- **metadata:** give the monitored catalog a Display menu (4ac4f8e4)
- **metadata:** filter the monitored catalog on Hardcover slot data (196f1a9f)
- **settings:** configure monitored refresh cooldown (ea0ac549)
- require a Hardcover token for monitoring and warn when missing (cd117946)
- **authors:** add monitor author action to the authors page menus (667e76ab)
- add monitored authors and books with per-format auto-download (241b24fb)
- gate cross-format sync on active reading and auto-provision whisper models (ff045188)
- add a re-extract metadata library action (c1a8d1b8)
- show library and path context on audiobookshelf matches (3e2870d0)
- add audiobookshelf path mappings and stale cleanup (048e95e3)
- carry the fork overlays onto upstream v2.8.1 (d3ec0cd5)

### Fixes

- **storyteller:** keep multi-file audiobooks in track order for read-along builds (f0c23b37)
- **book:** keep read-along sync working when Storyteller's narration differs from the chapters (e1d2b624)
- **server:** keep generated read-alongs attached, rebuildable and linkable (a2986cc2)
- **server:** file storyteller read-alongs through the book dock (51377453)
- **server:** keep generated read-alongs out of edition links (8abf5128)
- **reader:** pin the narrated sentence to the top while read-along follows (2679e620)
- **progress:** stop re-announcing progress that did not move (6a86735a)
- **dashboard:** keep shelves on screen during progress refreshes (6ec47cf7)
- **reader:** restore section swipes in scrolled flow (d0fef8d0)
- **docker:** build a portable whisper-cli and name the signal when it dies (991bb766)
- **client:** stop the library detail panel crashing for non-superusers (858fc0cc)
- **metadata:** tell a Hardcover outage apart from an author with no books (25b07c60)
- **metadata:** pick the fullest Hardcover record when names collide (eb68822e)
- **metadata:** keep collapsed sections to their own grouping and name (06c90f69)
- read monitored acquisition state from the request, not from its id (28be26ff)
- quiet the audiobookshelf hot tier and unblock the full poll (859ebfb6)
- **client:** stop the detail page leaving a gap above the shelf (474fd6cf)
- hide book-state rows from deselected audiobookshelf libraries (5c7011a7)
- refresh abs context on rows the matcher skips (d7e2c913)
- attribute the review card's sides and ABS provenance (75e7d6c4)
- keep audiobookshelf imports off the hardcover read link slot (91acfe0e)

### Security

- scope monitored authors and books to their owner (09865f07)

### Database

- move monitored schema to the fork bootstrap and quiet boot logs (260eadad)

### Maintenance

- **dashboard:** hold the background refresh open to check the old shelf stays (5fde5b82)
- **reader:** mock attachHostTouch in the useFoliate spec (58800d8f)
- **client:** remove monitored author progress hint (450ca80a)
- **docker:** build branch images on push and dispatch (758a8300)
- **deps:** floor fast-uri override at 3.1.6 (dbdb6998)

### Upstream syncs

- Merge upstream/main (acce1e15) into monitored (dbe66afa)
- Merge upstream/main (v3.1.0) into monitored (4f98500c)
- Merge upstream/main (v3.0.0) into monitored and shrink the fork surface (ff9727e4)
- Merge upstream/main (v2.10.0) into monitored and shrink the fork surface (7d72d5e9)
