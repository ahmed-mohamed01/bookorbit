import { createHash } from 'node:crypto';

import type {
  DiscoverItem,
  DiscoverLatestCard,
  DiscoverLatestCardPage,
  DiscoverLatestReason,
  DiscoverLatestResponse,
  DiscoverSection,
  DiscoverSignal,
  DiscoverWebArticle,
} from '@bookorbit/types';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../../common/types/request-user';
import { AWARDS } from '../awards/award.config';
import type { BrowseHeaderDraft } from '../browse/browse-header';
import { DiscoverBrowseService } from '../browse/discover-browse.service';
import { DAY_MS } from '../discover.constants';
import { RecommendationsService } from '../discover.service';
import { listLink } from '../lists/list-link';
import type { StoredList } from '../lists/list-store.repository';
import { DiscoverOpinionsService } from '../opinions/discover-opinions.service';
import { workKey } from '../pipeline/work-identity';
import { writeReaderState } from '../reader-state/reader-state-log';
import { ReaderStateRepository } from '../reader-state/reader-state.repository';
import { isTaken, latestGroup, latestPick, LATEST_PREVIEW_SIZE, withPreview } from './latest-preview';
import { snapshotForReader } from './latest-snapshot';
import {
  latestCandidate,
  latestInWindow,
  withoutRanking,
  LATEST_MAX_CARDS,
  LATEST_MAX_OPENED,
  LATEST_RERANK_DAYS,
  rankLatest,
  splitMatches,
  type CountedBook,
  type LatestDraft,
  type LatestSeen,
  type LatestStoredCard,
} from './latest-cards';
import { articleForDisplay, articlesForReader } from './latest-article';
import { LatestStateRepository } from './latest-state.repository';
import { logDiscoverRead } from './discover-read-log';
import {
  lateSince,
  namedVolumes,
  savedSwaps,
  swapArticle,
  swapBooks,
  swapCovers,
  swapMatches,
  volumeSwaps,
  type NamedVolumes,
  type VolumeSnapshot,
  type VolumeSwaps,
} from './named-volume';
import { fitOf, listLift, type TasteFit } from './taste-fit';
import { CLUB_PAST_ID, clubMonth } from '../lists/book-clubs';
import { webConsensus } from './web-consensus';
import { tooShort } from '../threads/reddit-rows-merge';

type AnnotatedMatch = CountedBook & { item: DiscoverItem };

const PAGE_SIZE = 50;
/** Kept with the ranking: more than the feed shows, so cards the reader opens still have a place in "Opened before". */
const MAX_STORED = 80;
const FINGERPRINT_VERSION = 6;
/** Looked up one at a time, and the first is nearly always free. */
const PICK_TRIES = 10;
const MADE_KINDS = new Set(['more_like', 'because_you_read']);
const SOURCE_NAMES = { npr: 'NPR', guardian: 'The Guardian', goodreads_choice: 'Goodreads Choice', hardcover: 'Hardcover readers' } as const;

/** A club card gathers several stored club lists, so it is lifted by the one the reader feels most about. */
function clubListId(row: BrowseHeaderDraft, fit: TasteFit | undefined, now: Date): string | undefined {
  if (row.source !== 'book_clubs') return undefined;
  const current = `:${clubMonth(now)}`;
  return Object.entries(fit?.lists ?? {})
    .filter(([id]) => id.startsWith('club:') && id.endsWith(current) === (row.id !== CLUB_PAST_ID))
    .sort(([, a], [, b]) => Math.abs(b) - Math.abs(a))[0]?.[0];
}

type LatestRows = Awaited<ReturnType<DiscoverBrowseService['latestRows']>>;

/** The card a browse row becomes, or undefined for a row the feed does not use. */
export function latestDraft(
  row: BrowseHeaderDraft,
  lists: ReadonlyMap<string, StoredList>,
  events: LatestRows['build']['events'],
): LatestDraft | undefined {
  if (row.source === 'for_you') {
    if (!MADE_KINDS.has(row.kind)) return undefined;
    const seedKey = row.id.slice(row.id.indexOf(':') + 1);
    const event = events.find((event) => workKey(event) === seedKey);
    const seedTitle = row.seed?.title ?? row.title;
    const reason: DiscoverLatestReason =
      event?.kind === 'rated' && event.rating
        ? { kind: 'rated', title: seedTitle, rating: event.rating }
        : event?.kind === 'finished'
          ? { kind: 'finished', title: seedTitle }
          : { kind: 'seed', title: seedTitle };
    return {
      id: `made:${row.id}`,
      kind: 'made',
      source: 'made_for_you',
      sourceName: 'Made for you',
      title: row.title,
      publishedAt: null,
      year: null,
      lane: null,
      reason,
    };
  }
  if (row.awardId && row.year !== null) {
    const award = AWARDS.find(({ id }) => id === row.awardId);
    if (!award) return undefined;
    return {
      id: `award:${award.id}:${row.year}`,
      kind: 'list',
      source: 'award',
      awardId: award.id,
      sourceName: award.title,
      title: row.title,
      publishedAt: null,
      year: row.year,
      month: award.month,
      lane: null,
      link: { kind: 'award', awardId: award.id, year: row.year },
      articleUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(award.page.replace(/ /g, '_'))}`,
    };
  }
  if (row.source === 'book_clubs') {
    return {
      id: `list:${row.id}`,
      kind: 'list',
      source: 'book_clubs',
      sourceName: 'Book clubs',
      title: row.title,
      publishedAt: row.publishedAt ?? null,
      year: null,
      lane: null,
    };
  }
  const list = lists.get(row.id);
  if (!list || list.source === 'goodreads_shelf' || list.source === 'goodreads_similar' || list.source === 'book_clubs') return undefined;
  if (list.source === 'web') {
    const split = list.title.indexOf(': ');
    return {
      id: `list:${list.listId}`,
      kind: 'list',
      source: 'web',
      sourceName: split > 0 ? list.title.slice(0, split) : new URL(list.url).hostname.replace(/^www\./, ''),
      title: capitalize(split > 0 ? list.title.slice(split + 2) : list.title),
      // A page's own date when it gives one; otherwise the feed dates it by when it was first seen.
      publishedAt: list.publishedAt ? new Date(list.publishedAt) : null,
      year: null,
      lane: list.lane,
      articleUrl: list.url,
    };
  }
  const sourceName = SOURCE_NAMES[list.source];
  const link = listLink(list.listId, row.year);
  return {
    id: `list:${list.listId}`,
    kind: 'list',
    source: list.source,
    sourceName,
    title: capitalize(list.title.replace(/^(The Guardian|Hardcover): /, '')),
    // Hardcover stamps its rolling list with each fetch, which is not when anything on it came out.
    publishedAt: list.publishedAt && list.source !== 'hardcover' ? new Date(list.publishedAt) : null,
    year: list.source === 'guardian' || list.source === 'hardcover' ? null : list.year,
    lane: list.lane,
    ...(link ? { link } : {}),
    articleUrl: list.url,
  };
}

function capitalize(title: string): string {
  return title.charAt(0).toLocaleUpperCase('en') + title.slice(1);
}

/** A reader with content limits may no longer see the book a list's matches came from, so it is not named. */
function forReader<T extends DiscoverLatestCard>(card: T, restricted: boolean): T {
  if (!restricted || card.kind === 'made' || card.reason?.kind !== 'seed') return card;
  const copy = { ...card };
  delete copy.reason;
  return copy;
}

function fingerprint(rows: LatestRows, drafts: { draft: LatestDraft; row: BrowseHeaderDraft }[]): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([FINGERPRINT_VERSION, rows.build.generatedAt, rows.build.personal, rows.libraryId]));
  for (const { source, listId, refreshedAt } of rows.lists) if (source === 'web') hash.update(JSON.stringify([listId, refreshedAt]));
  for (const { draft, row } of drafts)
    hash.update(
      JSON.stringify([draft.id, draft.title, draft.publishedAt, draft.links, row.items.map(({ workKey, webSiteCount }) => [workKey, webSiteCount])]),
    );
  return hash.digest('hex').slice(0, 32);
}

function takeWithClubs<T extends LatestStoredCard>(cards: T[], limit: number): T[] {
  const clubs = cards.filter(({ source }) => source === 'book_clubs').length;
  let remaining = Math.max(0, limit - clubs);
  return cards.filter(({ source }) => source === 'book_clubs' || remaining-- > 0);
}

function splitOpened(cards: LatestStoredCard[], opens: Map<string, Date>, saved: Set<string>) {
  const isOpened = ({ id, datedAt }: LatestStoredCard) => !saved.has(id) && (opens.get(id)?.getTime() ?? 0) >= Date.parse(datedAt);
  return {
    unread: takeWithClubs(
      cards.filter((card) => !isOpened(card)),
      LATEST_MAX_CARDS,
    ),
    opened: cards
      .filter(isOpened)
      .sort((a, b) => opens.get(b.id)!.getTime() - opens.get(a.id)!.getTime() || a.id.localeCompare(b.id))
      .slice(0, LATEST_MAX_OPENED),
  };
}

function hiddenAward(cardId: string, settings: LatestRows['settings']): boolean {
  const award = cardId.startsWith('award:') ? AWARDS.find(({ id }) => cardId.startsWith(`award:${id}:`)) : undefined;
  return !!award && (settings.sourcesOff?.includes('awards') || settings.awardsOff?.includes(award.id) || false);
}

function swappedPage(article: DiscoverWebArticle, page: DiscoverWebArticle['entries'], swaps: VolumeSwaps | undefined): DiscoverWebArticle {
  return { ...swapArticle(article, swaps), entries: swapArticle({ ...article, entries: page }, swaps).entries };
}

@Injectable()
export class LatestFeedService {
  private readonly logger = new Logger(LatestFeedService.name);

  constructor(
    @Inject(DiscoverBrowseService) private readonly browse: Pick<DiscoverBrowseService, 'latestRows' | 'catalogueRow'>,
    @Inject(RecommendationsService)
    private readonly discover: Pick<
      RecommendationsService,
      'annotateBrowse' | 'feedItems' | 'isRestricted' | 'visibleSaved' | 'annotateSaved' | 'visibleArticleWorks'
    >,
    @Inject(DiscoverOpinionsService) private readonly opinions: Pick<DiscoverOpinionsService, 'forItems'>,
    @Inject(LatestStateRepository) private readonly store: Pick<LatestStateRepository, 'state' | 'saveState' | 'opens' | 'markOpened' | 'see'>,
    @Inject(ReaderStateRepository) private readonly readerState: Pick<ReaderStateRepository, 'savedCardIds' | 'savedList' | 'saveList'>,
  ) {}

  async latest(user: RequestUser, now = new Date(), includeBooks = false): Promise<DiscoverLatestResponse> {
    const rows = await this.browse.latestRows(user, now);
    const drafts = this.drafts(rows);
    const [state, opens] = await Promise.all([this.store.state(user.id), this.store.opens(user.id)]);
    const ranked = await this.currentRanking(user, rows, drafts, now, state, opens);

    const saved = await this.readerState.savedCardIds(
      user.id,
      ranked.cards.map(({ id }) => id),
    );
    const { unread, opened } = splitOpened(ranked.cards, opens, saved);
    const restricted = this.discover.isRestricted(user);
    const ids = new Set([...unread, ...opened].map(({ id }) => id));
    const webArticles = new Map(rows.lists.flatMap(({ listId, webArticle }) => (webArticle ? [[listId, webArticle] as const] : [])));
    const selected = drafts.filter(({ draft, row }) => ids.has(draft.id) && (includeBooks || webArticles.has(row.id)));
    const counted = selected.length ? await this.counted(user, rows, selected) : new Map<string, AnnotatedMatch[]>();
    const eligible = new Map(
      selected.map(({ draft, row }) => [draft.id, (counted.get(row.id) ?? []).filter(({ item }) => !rows.build.dismissal(item))]),
    );
    const articles = await articlesForReader(
      selected.flatMap(({ draft, row }) => {
        const article = webArticles.get(row.id);
        if (!article) return [];
        const matched = new Set(eligible.get(draft.id)?.map(({ item }) => item.workKey));
        return [{ id: draft.id, article: articleForDisplay(article), matched }];
      }),
      rows.build.dismissal,
      user,
      this.discover,
    );
    const swaps = await volumeSwaps(
      selected.map(({ draft, row }) => {
        const books = eligible.get(draft.id) ?? [];
        return {
          id: draft.id,
          volumes: namedVolumes(webArticles.get(row.id)),
          read: new Set(books.flatMap(({ item }) => (item.read ? [item.workKey] : []))),
          keys: new Set(books.map(({ item }) => item.workKey)),
        };
      }),
      this.annotator(user, rows),
      rows.build.dismissal,
    );
    const shown = new Map([...eligible].map(([id, books]) => [id, swapMatches(books, swaps.get(id))]));
    const serveCard = (card: DiscoverLatestCard) => {
      const article = articles.get(card.id);
      const served = swapCovers(card, swaps.get(card.id));
      return forReader(article ? { ...served, articleTotal: swapArticle(article, swaps.get(card.id)).shown } : served, restricted);
    };
    const response: DiscoverLatestResponse = {
      rankedAt: ranked.rankedAt.toISOString(),
      personal: rows.build.personal,
      restricted,
      cards: unread.map((card) => serveCard(saved.has(card.id) ? { ...card, saved: true } : card)),
      opened: opened.map((card) => serveCard({ ...card, openedAt: opens.get(card.id)!.toISOString() })),
    };
    return includeBooks
      ? logDiscoverRead(
          this.logger,
          'discover.latest_previews',
          user.id,
          () => this.previews(user, rows, selected, shown, response, now),
          ({ cards, opened, pick }) => `cards=${cards.length} opened=${opened.length} pick=${!!pick}`,
        )
      : response;
  }

  private annotator(user: RequestUser, rows: LatestRows) {
    return (drafts: BrowseHeaderDraft[]) =>
      this.discover.annotateBrowse(drafts, user, rows.build.hideGoodreads, rows.libraryId, rows.mentions, false);
  }

  private async previews(
    user: RequestUser,
    rows: LatestRows,
    selected: ReturnType<LatestFeedService['drafts']>,
    eligible: Map<string, AnnotatedMatch[]>,
    response: DiscoverLatestResponse,
    now: Date,
  ): Promise<DiscoverLatestResponse> {
    const withSeed = ({ item, by, fit }: AnnotatedMatch): DiscoverItem => ({
      ...item,
      ...(fit !== undefined ? { tasteMatched: true } : {}),
      ...(!response.restricted && by ? { matchSeed: by } : {}),
    });
    const shownPreviews = selected.map(({ draft }) => {
      const { best, rest } = splitMatches(eligible.get(draft.id) ?? []);
      return { draft, items: [...best, ...rest].slice(0, LATEST_PREVIEW_SIZE).map(withSeed) };
    });
    const withState = new Map(
      (
        await this.discover.annotateSaved(
          shownPreviews.flatMap(({ items }) => items),
          user,
          rows.libraryId,
        )
      ).map((item) => [item.workKey, item]),
    );
    const sections: DiscoverSection[] = shownPreviews.map(({ draft, items }) => ({
      id: draft.id,
      kind: 'list',
      title: draft.title,
      items: items.flatMap((item) => {
        const state = withState.get(item.workKey);
        return state ? [{ ...item, ebook: state.ebook, audiobook: state.audiobook }] : [];
      }),
    }));
    const pick = await this.unrequestedPick(
      [...response.cards, ...response.opened].map((card) => ({
        ...card,
        books: eligible.get(card.id)?.map(withSeed),
      })),
      user,
      rows.libraryId,
      now,
    );
    const pickSection = 'daily-list-pick';
    if (pick) sections.push({ id: pickSection, kind: 'list', title: '', items: [pick.item] });
    const served = await this.discover.feedItems(sections, user, now);
    const previews = new Map(served.sections.map(({ id, items }) => [id, items]));
    const cards = response.cards.map((card) => withPreview(card, previews.get(card.id) ?? []));
    const opened = response.opened.map((card) => withPreview(card, previews.get(card.id) ?? []));
    const item = previews.get(pickSection)?.[0];
    return { ...response, cards, opened, ...(pick && item ? { pick: { cardId: pick.cardId, item } } : {}) };
  }

  /** The day's pick with its request state, which the counted books do not carry: one already requested gives way to the next. */
  private async unrequestedPick(cards: DiscoverLatestCard[], user: RequestUser, libraryId: number | null, now: Date) {
    const skip = new Set<string>();
    for (let tries = 0; tries < PICK_TRIES; tries++) {
      const pick = latestPick(cards, user.id, now, skip);
      if (!pick) return undefined;
      const [item] = await this.discover.annotateSaved([pick.item], user, libraryId);
      if (item && !isTaken(item)) return { ...pick, item };
      skip.add(pick.item.workKey);
    }
    return undefined;
  }

  async card(user: RequestUser, cardId: string, page: number, now = new Date()): Promise<DiscoverLatestCardPage> {
    const rows = await this.browse.latestRows(user, now);
    if (hiddenAward(cardId, rows.settings)) throw new NotFoundException('Unknown Latest card');
    const draft =
      this.drafts(rows).find(({ draft }) => draft.id === cardId) ??
      (await logDiscoverRead(
        this.logger,
        'discover.catalogue_card',
        user.id,
        () => this.catalogueCard(user, cardId, rows, now),
        (result) => `found=${!!result}`,
      ));
    if (!draft) {
      const saved = await this.readerState.savedList(user.id, cardId);
      if (!saved) throw new NotFoundException('Unknown Latest card');
      return this.snapshotPage(user, saved, page, rows, now);
    }
    const [live, saved] = await Promise.all([this.liveCard(user, rows, draft, now, page), this.readerState.savedCardIds(user.id, [cardId])]);
    const { card, best, rest, article, page: current, pageCount, restricted } = live;
    return {
      card: saved.has(cardId) ? { ...card, saved: true } : card,
      best,
      rest,
      ...(article ? { article } : {}),
      page: current,
      pageCount,
      restricted,
    };
  }

  async save(user: RequestUser, cardId: string, now = new Date()): Promise<void> {
    await writeReaderState(this.logger, 'save_list', user.id, async () => {
      const rows = await this.browse.latestRows(user, now);
      if (hiddenAward(cardId, rows.settings)) throw new NotFoundException('Unknown Latest card');
      const found =
        this.drafts(rows).find(({ draft }) => draft.id === cardId) ??
        (await logDiscoverRead(
          this.logger,
          'discover.catalogue_card',
          user.id,
          () => this.catalogueCard(user, cardId, rows, now),
          (result) => `found=${!!result}`,
        ));
      if (!found) throw new NotFoundException('Unknown Latest card');
      const { card, best, rest, matchedKeys, article, volumes } = await this.liveCard(user, rows, found, now);
      const group = latestGroup(card);
      const snapshot: VolumeSnapshot = {
        card: { ...card, ...(group ? { group } : {}) },
        best,
        rest,
        matchedKeys,
        ...(article ? { article } : {}),
        ...(volumes ? { volumes } : {}),
      };
      await this.readerState.saveList(user.id, snapshot);
    });
  }

  private async catalogueCard(user: RequestUser, id: string, rows: LatestRows, now: Date) {
    if (!id.startsWith('award:') && !id.startsWith('list:')) return undefined;
    const row = await this.browse.catalogueRow(user, id, now, rows);
    if (!row) return undefined;
    const lists = row.stored ? [row.stored, ...rows.lists] : rows.lists;
    const current = latestDraft(row, new Map(lists.map((list) => [list.listId, list])), rows.build.events);
    if (current) return { draft: current, row, catalogue: true };
    if (row.source !== 'guardian') return undefined;
    const draft: LatestDraft = {
      id,
      kind: 'list',
      source: 'guardian',
      sourceName: SOURCE_NAMES.guardian,
      title: row.title,
      publishedAt: null,
      year: row.year,
      lane: null,
    };
    return { draft, row, catalogue: true };
  }

  private async snapshotPage(
    user: RequestUser,
    snapshot: VolumeSnapshot,
    page: number,
    rows: LatestRows,
    now: Date,
  ): Promise<DiscoverLatestCardPage> {
    const { dismissal } = rows.build;
    const visible = new Set(
      await this.discover.visibleSaved(
        [...snapshot.best, ...snapshot.rest].filter((item) => !dismissal(item)),
        user,
      ),
    );
    const restricted = this.discover.isRestricted(user);
    const { card, best, rest } = snapshotForReader(snapshot, visible, restricted);
    const articles = snapshot.article
      ? await articlesForReader(
          [{ id: card.id, article: snapshot.article, matched: new Set(rest.map(({ workKey }) => workKey)) }],
          dismissal,
          user,
          this.discover,
        )
      : undefined;
    const article = articles?.get(card.id);
    const swaps = (
      await savedSwaps([{ id: card.id, books: [...best, ...rest], volumes: snapshot.volumes }], this.annotator(user, rows), dismissal)
    ).get(card.id);
    const pageCount = Math.max(1, Math.ceil((article?.entries.length ?? rest.length) / PAGE_SIZE));
    const current = Math.min(page, pageCount);
    const articlePage = article?.entries.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
    const shownBest = current === 1 ? best : [];
    const shownRest = articlePage
      ? rest.filter(({ workKey }) => articlePage.some((entry) => 'workKey' in entry && entry.workKey === workKey))
      : rest.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
    const annotated = await this.discover.annotateSaved(swapBooks([...shownBest, ...shownRest], swaps), user);
    const { sections } = await this.discover.feedItems([{ id: card.id, kind: 'list', title: card.title, items: annotated }], user, now);
    const bestKeys = new Set(swapBooks(shownBest, swaps).map(({ workKey }) => workKey));
    const items = sections[0]?.items ?? [];
    const servedCard = swapCovers(card, swaps);
    return {
      card: article ? { ...servedCard, articleTotal: swapArticle(article, swaps).shown } : servedCard,
      best: items.filter(({ workKey }) => bestKeys.has(workKey)),
      rest: items
        .filter(({ workKey }) => !bestKeys.has(workKey))
        .map((item) => {
          const copy = { ...item };
          delete copy.matchSeed;
          return copy;
        }),
      ...(article && articlePage ? { article: swappedPage(article, articlePage, swaps) } : {}),
      page: current,
      pageCount,
      restricted,
    };
  }

  private async liveCard(
    user: RequestUser,
    rows: LatestRows,
    found: { draft: LatestDraft; row: BrowseHeaderDraft; catalogue?: boolean },
    now: Date,
    page?: number,
  ): Promise<DiscoverLatestCardPage & { matchedKeys: string[]; volumes?: NamedVolumes }> {
    const cardId = found.draft.id;
    // Every list is seen, not just this one, so a card opened before any feed load cannot leave a partial baseline.
    const drafts = this.drafts(rows);
    const [state, opens, seen] = await Promise.all([this.store.state(user.id), this.store.opens(user.id), this.see(rows, drafts, now)]);
    const books = await this.counted(user, rows, [found]);
    const counted = books.get(found.row.id) ?? [];
    const made = found.draft.kind === 'made';
    const marked = made ? counted.map((book) => ({ ...book, fit: book.fit ?? 0 })) : counted;
    const club = found.draft.source === 'book_clubs';
    const webArticle = (found.row.stored ?? rows.lists.find(({ listId }) => listId === found.row.id))?.webArticle;
    const articles = webArticle
      ? await articlesForReader(
          [{ id: cardId, article: articleForDisplay(webArticle), matched: new Set(counted.map(({ item }) => item.workKey)) }],
          rows.build.dismissal,
          user,
          this.discover,
        )
      : undefined;
    const article = articles?.get(cardId);
    const { best, rest } = article || found.draft.kind === 'web_consensus' || club ? { best: [], rest: marked } : splitMatches(marked, PAGE_SIZE);
    const stored = state?.cards.find(({ id }) => id === cardId);
    const known = made ? this.madeSeen(state?.madeSeen, found.draft.id, now) : seen.get(found.draft.id);
    const fresh = forReader(latestCandidate(found.draft, counted, known, now, opens.get(cardId), true)!, this.discover.isRestricted(user));
    // Counts and covers come from what the reader can see now; the date and kind stay as the feed showed them.
    const card = stored
      ? { ...fresh, kind: stored.kind, datedAt: stored.datedAt, dated: stored.dated, ...(stored.added !== undefined ? { added: stored.added } : {}) }
      : fresh;
    const pageCount = Math.max(1, Math.ceil((article?.entries.length ?? rest.length) / PAGE_SIZE));
    const current = Math.max(1, Math.min(page ?? 1, pageCount));
    const shownBest = current === 1 ? best : [];
    const articlePage = article && (page === undefined ? article.entries : article.entries.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE));
    const shownRest =
      page === undefined
        ? rest
        : articlePage
          ? rest.filter(({ item }) => articlePage.some((entry) => 'workKey' in entry && entry.workKey === item.workKey))
          : rest.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
    const restricted = this.discover.isRestricted(user);
    const volumes = namedVolumes(webArticle);
    // A save keeps the first books, so what is shown in their place follows the reader's later reading.
    const swaps =
      page === undefined
        ? undefined
        : (
            await volumeSwaps(
              [
                {
                  id: cardId,
                  volumes,
                  read: new Set(counted.flatMap(({ item }) => (item.read ? [item.workKey] : []))),
                  keys: new Set(counted.map(({ item }) => item.workKey)),
                },
              ],
              this.annotator(user, rows),
              rows.build.dismissal,
            )
          ).get(cardId);
    const matchable = swapMatches(page === undefined || article ? marked : shownBest, swaps);
    const items = await this.served(
      user,
      rows,
      found.row,
      swapMatches([...shownBest, ...shownRest], swaps),
      now,
      !restricted && !club,
      restricted ? new Set<string>() : new Set(matchable.map(({ item }) => item.workKey)),
    );
    const openedAt = opens.get(cardId);
    const group = found.catalogue ? latestGroup(card) : undefined;
    const plain = swapCovers(
      { ...withoutRanking(card), ...(group ? { group } : {}), ...(article ? { articleTotal: swapArticle(article, swaps).shown } : {}) },
      swaps,
    );
    const bestKeys = new Set(swapMatches(shownBest, swaps).map(({ item }) => item.workKey));
    return {
      card: openedAt ? { ...plain, openedAt: openedAt.toISOString() } : plain,
      best: items.filter(({ workKey }) => bestKeys.has(workKey)),
      rest: items.filter(({ workKey }) => !bestKeys.has(workKey)),
      page: current,
      pageCount,
      restricted,
      ...(article && articlePage ? { article: swappedPage(article, articlePage, swaps) } : {}),
      ...(page === undefined && Object.keys(volumes).length ? { volumes } : {}),
      matchedKeys: marked.filter(({ fit }) => fit !== undefined).map(({ item }) => item.workKey),
    };
  }

  async markOpened(user: RequestUser, cardId: string, now = new Date()): Promise<void> {
    await this.store.markOpened(user.id, cardId, now);
  }

  private drafts(rows: LatestRows): { draft: LatestDraft; row: BrowseHeaderDraft }[] {
    const lists = new Map(rows.lists.map((list) => [list.listId, list]));
    const drafts = rows.rows.flatMap((row) => {
      const draft = latestDraft(row, lists, rows.build.events);
      return draft ? [{ draft, row }] : [];
    });
    const consensus = webConsensus(rows.rows, lists, rows.build.laneWeights);
    if (consensus) drafts.push(consensus);
    return drafts;
  }

  private see(rows: LatestRows, drafts: { draft: LatestDraft; row: BrowseHeaderDraft }[], now: Date): Promise<Map<string, LatestSeen>> {
    const late = new Map(rows.lists.map(({ listId, webArticle }) => [listId, lateSince(webArticle)]));
    return this.store.see(
      drafts
        .filter(({ draft }) => draft.kind !== 'made')
        .map(({ draft, row }) => {
          const seen = late.get(row.id);
          return { id: draft.id, entries: rows.entries.get(row.id) ?? [], ...(seen ? { seen } : {}) };
        }),
      now,
    );
  }

  private madeSeen(madeSeen: Record<string, string> | undefined, id: string, now: Date): LatestSeen {
    return { firstSeenAt: new Date(madeSeen?.[id] ?? now), baseline: false, entries: {} };
  }

  /** Every book of each row as this reader sees it, with its match. */
  private async counted(
    user: RequestUser,
    rows: LatestRows,
    drafts: { draft: LatestDraft; row: BrowseHeaderDraft }[],
  ): Promise<Map<string, AnnotatedMatch[]>> {
    const annotated = await this.discover.annotateBrowse(
      drafts.map(({ row }) => row),
      user,
      rows.build.hideGoodreads,
      rows.libraryId,
      rows.mentions,
      // Counting and ranking need ownership only; request availability is looked up for the books a page shows.
      false,
    );
    const { fit } = rows.build;
    return new Map(
      annotated.map((section) => [
        section.id,
        section.items.map((item): AnnotatedMatch => {
          const match = item.read ? undefined : fitOf(fit, item);
          return { item, ...(match ? { fit: match.score, ...(match.by ? { by: match.by } : {}) } : {}) };
        }),
      ]),
    );
  }

  private currentRanking(
    user: RequestUser,
    rows: LatestRows,
    drafts: { draft: LatestDraft; row: BrowseHeaderDraft }[],
    now: Date,
    state: Awaited<ReturnType<LatestStateRepository['state']>>,
    opens: Map<string, Date>,
  ) {
    const print = fingerprint(rows, drafts);
    return state && state.fingerprint === print && now.getTime() - state.rankedAt.getTime() <= LATEST_RERANK_DAYS * DAY_MS
      ? { cards: state.cards, rankedAt: state.rankedAt }
      : this.rank(user, rows, drafts, print, state?.madeSeen ?? {}, opens, now);
  }

  private async rank(
    user: RequestUser,
    rows: LatestRows,
    drafts: { draft: LatestDraft; row: BrowseHeaderDraft }[],
    print: string,
    previousMade: Record<string, string>,
    opens: Map<string, Date>,
    now: Date,
  ): Promise<{ cards: LatestStoredCard[]; rankedAt: Date }> {
    const startedAt = Date.now();
    this.logger.log(`[discover.latest_rank] [start] userId=${user.id} drafts=${drafts.length} - ranking Latest feed`);
    try {
      const seen = await this.see(rows, drafts, now);
      // A made list keeps the day the reader first got it while it stays; one that goes and comes back is new again.
      const madeSeen = Object.fromEntries(
        drafts.filter(({ draft }) => draft.kind === 'made').map(({ draft }) => [draft.id, previousMade[draft.id] ?? now.toISOString()]),
      );
      const known = (draft: LatestDraft) => (draft.kind === 'made' ? this.madeSeen(madeSeen, draft.id, now) : seen.get(draft.id));
      const current = drafts.filter(({ draft }) => latestInWindow(draft, known(draft), now, opens.get(draft.id)));
      const books = await this.counted(user, rows, current);
      const restricted = this.discover.isRestricted(user);
      const candidates = current.flatMap(({ draft, row }) => {
        if (tooShort(row.id, books.get(row.id)?.length ?? 0)) return [];
        const candidate = latestCandidate(draft, books.get(row.id) ?? [], known(draft), now, opens.get(draft.id));
        if (!candidate) return [];
        return [
          forReader({ ...candidate, score: candidate.score + listLift(rows.build.fit, clubListId(row, rows.build.fit, now) ?? row.id) }, restricted),
        ];
      });
      const cards = takeWithClubs(rankLatest(candidates), MAX_STORED);
      await this.store.saveState(user.id, now, print, cards, madeSeen);
      this.logger.log(
        `[discover.latest_rank] [end] userId=${user.id} durationMs=${Date.now() - startedAt} counted=${current.length} candidates=${candidates.length} cards=${cards.length} - ranked Latest feed`,
      );
      return { cards, rankedAt: now };
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = error instanceof Error ? error.message : 'Ranking failed';
      this.logger.warn(
        `[discover.latest_rank] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="${sanitizeLogValue(message)}" - ranking Latest feed failed`,
      );
      throw error;
    }
  }

  /**
   * The page's books as the rest of Discover serves them, with moods and saved sentiment. A match names the reader's
   * book behind it first, unless the reader has content limits, where that book may be one they can no longer see.
   */
  private async served(
    user: RequestUser,
    rows: LatestRows,
    row: BrowseHeaderDraft,
    books: CountedBook[],
    now: Date,
    nameSeeds: boolean,
    matchKeys: Set<string>,
  ): Promise<DiscoverItem[]> {
    if (!books.length) return [];
    const withSeed = ({ item, by }: CountedBook): DiscoverItem => {
      const shown = item as DiscoverItem;
      if (!by) return shown;
      const named = matchKeys.has(item.workKey) ? { ...shown, matchSeed: by } : shown;
      if (!nameSeeds) return named;
      const seed: DiscoverSignal = { kind: 'seeds', seedTitle: by, otherSeedCount: 0 };
      return { ...named, signals: [seed, ...(shown.signals ?? [])].slice(0, 3) };
    };
    const section: DiscoverSection = {
      id: row.id,
      kind: row.kind === 'highly_recommended' ? 'list' : row.kind,
      title: row.title,
      items: await this.discover.annotateSaved(books.map(withSeed), user, rows.libraryId),
    };
    const { sections } = await this.discover.feedItems([section], user, now, undefined, { libraryId: rows.libraryId, mentions: rows.mentions });
    const items = sections[0]?.items ?? [];
    const sentiment = await this.opinions.forItems(items);
    return items.map((item) => {
      const preview = sentiment.get(item.workKey);
      return preview ? { ...item, sentiment: preview } : item;
    });
  }
}
