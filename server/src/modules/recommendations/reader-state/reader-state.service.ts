import type { DiscoverDismissalsResponse, DiscoverSavedResponse, DiscoveryMuteKind } from '@bookorbit/types';
import { Injectable } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import { DiscoverBrowseService } from '../browse/discover-browse.service';
import { DiscoverOwnershipService } from '../discover-ownership.service';
import { RecommendationsService } from '../discover.service';
import { BROWSE_SHOW_ALL_PAGE_SIZE as PAGE_SIZE } from '../discover.constants';
import { LatestFeedService } from '../latest/latest-feed.service';
import { LATEST_PREVIEW_SIZE, withPreview } from '../latest/latest-preview';
import { snapshotForReader } from '../latest/latest-snapshot';
import { workKey } from '../pipeline/work-identity';
import { ReaderStateRepository } from './reader-state.repository';
import type { ReaderWork } from './reader-work';

const format = () => ({ ownedBookId: null, requestId: null, requestStatus: null });

function savedItem(book: Awaited<ReturnType<ReaderStateRepository['savedPage']>>['books'][number]): DiscoverSavedResponse['books'][number] {
  const { at, ...work } = book;
  return {
    ...work,
    savedAt: new Date(at).toISOString(),
    subtitle: null,
    year: null,
    description: null,
    isbn13: null,
    language: null,
    reason: null,
    awards: [],
    ebook: format(),
    audiobook: format(),
    saved: true,
  };
}

@Injectable()
export class ReaderStateService {
  constructor(
    private readonly state: ReaderStateRepository,
    private readonly discover: RecommendationsService,
    private readonly ownership: DiscoverOwnershipService,
    private readonly latest: LatestFeedService,
    private readonly browse: DiscoverBrowseService,
  ) {}

  async saveBook(user: RequestUser, work: ReaderWork): Promise<{ workKey: string }> {
    const key = workKey(work);
    await this.state.saveBook(user.id, { ...work, workKey: key });
    return { workKey: key };
  }

  removeBook(user: RequestUser, key: string): Promise<void> {
    return this.state.removeBook(user.id, key, 'saved');
  }

  saveList(user: RequestUser, cardId: string): Promise<void> {
    return this.latest.save(user, cardId);
  }

  removeList(user: RequestUser, cardId: string): Promise<void> {
    return this.state.removeList(user.id, cardId);
  }

  async saved(user: RequestUser, page: number, includeBooks = false): Promise<DiscoverSavedResponse> {
    const [result, scope] = await Promise.all([
      this.discover.isRestricted(user) ? this.restrictedPage(user, page) : this.state.savedPage(user.id, page),
      includeBooks ? this.browse.librarySettings(user) : undefined,
    ]);
    const books = await this.discover.annotateSaved(result.books.map(savedItem), user, scope?.libraryId);
    return {
      ...result,
      savableLists: ['award', 'list'],
      books,
      lists: result.page === 1 ? await this.lists(user, includeBooks, scope?.libraryId) : [],
    };
  }

  private async restrictedPage(user: RequestUser, page: number): ReturnType<ReaderStateRepository['savedPage']> {
    const chosen: Awaited<ReturnType<ReaderStateRepository['savedPage']>>['books'] = [];
    let last: typeof chosen = [];
    let visibleCount = 0;
    for (let index = 1; ; index++) {
      const batch = await this.state.savedPage(user.id, index, PAGE_SIZE * 10);
      const visible = new Set((await this.ownership.visibleWorks(batch.books.map(savedItem), user)).map(({ workKey }) => workKey));
      for (const book of batch.books) {
        if (!visible.has(book.workKey)) continue;
        if (visibleCount % PAGE_SIZE === 0) last = [];
        if (Math.floor(visibleCount / PAGE_SIZE) + 1 === page) chosen.push(book);
        last.push(book);
        visibleCount++;
      }
      if (index >= batch.pageCount) break;
    }
    const pageCount = Math.max(1, Math.ceil(visibleCount / PAGE_SIZE));
    return { books: page > pageCount ? last : chosen, page: Math.min(page, pageCount), pageCount };
  }

  private async lists(user: RequestUser, includeBooks: boolean, libraryId?: number | null): Promise<DiscoverSavedResponse['lists']> {
    let rows = await this.state.savedLists(user.id);
    if (!rows.length) return [];
    const { dismissal } = await this.discover.readerDismissals(user.id);
    const restricted = this.discover.isRestricted(user);
    const lists: DiscoverSavedResponse['lists'] = [];
    while (rows.length) {
      const items = rows.flatMap(({ snapshot }) => [...snapshot.best, ...snapshot.rest]).filter((item) => !dismissal(item));
      const visible = new Set(await this.discover.visibleSaved(items, user));
      const shown = rows.map(({ snapshot, savedAt }) => {
        const { card, best, rest, matchedKeys } = snapshotForReader(snapshot, visible, restricted);
        const matched = new Set(matchedKeys);
        const inOrder = [...best, ...rest];
        const preview = includeBooks
          ? [...inOrder.filter(({ workKey }) => matched.has(workKey)), ...inOrder.filter(({ workKey }) => !matched.has(workKey))].slice(
              0,
              LATEST_PREVIEW_SIZE,
            )
          : [];
        return { card, preview, matched, savedAt };
      });
      const previews = includeBooks
        ? await this.discover.annotateSaved(
            shown.flatMap(({ preview }) => preview),
            user,
            libraryId,
          )
        : [];
      const byKey = new Map(previews.map((item) => [item.workKey, item]));
      for (const { card, preview, matched, savedAt } of shown) {
        const books = preview.flatMap((item) => {
          const state = byKey.get(item.workKey);
          return state
            ? [{ ...item, ebook: state.ebook, audiobook: state.audiobook, ...(matched.has(item.workKey) ? { tasteMatched: true as const } : {}) }]
            : [];
        });
        lists.push({ ...(includeBooks ? withPreview(card, books) : card), savedAt: savedAt.toISOString() });
      }
      rows = await this.state.savedLists(user.id, rows[rows.length - 1]);
    }
    return lists;
  }

  async hidden(user: RequestUser, page: number): Promise<DiscoverDismissalsResponse> {
    const result = await this.state.hiddenPage(user.id, page);
    return {
      ...result,
      books: result.books.map(({ workKey, title, authors, seriesName, coverUrl, at }) => ({
        workKey,
        title,
        authors,
        ...(seriesName ? { seriesName } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        hiddenAt: new Date(at).toISOString(),
      })),
    };
  }

  mutes(user: RequestUser) {
    return this.state.mutes(user.id);
  }

  unmute(user: RequestUser, kind: DiscoveryMuteKind, name: string): Promise<void> {
    return this.state.unmute(user.id, kind, name);
  }
}
