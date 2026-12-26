import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { BOOK_REQUEST_FORMATS_BY_MEDIA_KIND, Permission } from '@bookorbit/types';
import type { BookRequestAvailability, BookRequestAvailabilityQuery, DiscoverFormatState, DiscoverItem } from '@bookorbit/types';

import { canonicalIsbn13 } from '../../common/text-match/isbn-normalize';
import { PermissionService } from '../../common/services/permission.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../common/types/request-user';
import { BookRequestService } from '../book-request/book-request.service';
import { LibraryService } from '../library/library.service';
import { DiscoverOwnershipRepository, type OwnershipCandidate, type WantedWork } from './discover-ownership.repository';
import { COMPANION_TITLE_PATTERN, EXCLUDED_PICK_TITLE_PATTERN } from './discover.constants';
import type { BuiltItem } from './pipeline/pick-scoring';
import { authorToken, sameWork } from './pipeline/work-identity';
import { normalizeDiscoverAsin } from './providers/audible-similar.client';

const AVAILABILITY_LIMIT = 50;
const MEDIA_KINDS = ['ebook', 'audiobook'] as const;

export type OwnedDiscoverItem = Omit<DiscoverItem, 'awards'>;

function indexCandidates(candidates: OwnershipCandidate[], keys: (candidate: OwnershipCandidate) => string[]): Map<string, OwnershipCandidate[]> {
  const byKey = new Map<string, OwnershipCandidate[]>();
  for (const candidate of candidates) {
    for (const key of new Set(keys(candidate).filter(Boolean))) {
      const matches = byKey.get(key);
      if (matches) matches.push(candidate);
      else byKey.set(key, [candidate]);
    }
  }
  return byKey;
}

/** A dramatization, part, companion or graphic novel carries the title and author of a book it is not. */
function isSameEdition(candidate: OwnershipCandidate, work: WantedWork): boolean {
  const names = [candidate, work].map(({ title, subtitle }) => `${title} ${subtitle ?? ''}`);
  return [EXCLUDED_PICK_TITLE_PATTERN, COMPANION_TITLE_PATTERN].every((pattern) => !pattern.test(names[0]) || pattern.test(names[1]));
}

function formatState(ownedBookId: number | null): DiscoverFormatState {
  return { ownedBookId, requestId: null, requestStatus: null };
}

@Injectable()
export class DiscoverOwnershipService {
  private readonly logger = new Logger(DiscoverOwnershipService.name);

  constructor(
    private readonly repository: DiscoverOwnershipRepository,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
    @Inject(BookRequestService) private readonly requests: Pick<BookRequestService, 'checkAvailability'>,
    private readonly permissions: PermissionService,
  ) {}

  isRestricted({ contentFilters: rules }: RequestUser): boolean {
    return [rules.includeTagIds, rules.excludeTagIds, rules.includeGenreIds, rules.excludeGenreIds].some((ids) => ids.length > 0);
  }

  async annotate(
    items: BuiltItem[],
    user: RequestUser,
    select?: (items: OwnedDiscoverItem[]) => Promise<OwnedDiscoverItem[]>,
    libraryId?: number | null,
  ): Promise<OwnedDiscoverItem[]> {
    if (items.length === 0) return [];

    const owned = await this.ownedCopies(items, user, libraryId);
    const restricted = this.isRestricted(user);
    const visibleElsewhere =
      restricted && libraryId != null
        ? new Set(
            await this.visibleWorks(
              items.filter((_item, index) => owned[index].ebook === null && owned[index].audiobook === null),
              user,
            ),
          )
        : undefined;
    const visible = items.flatMap((item, index) => {
      const { ebook, audiobook } = owned[index];
      if (restricted && ebook === null && audiobook === null && !visibleElsewhere?.has(item)) return [];
      return [{ ...item, ebook: formatState(ebook), audiobook: formatState(audiobook) }];
    });

    const annotated = select ? await select(visible) : visible;
    if (annotated.length && this.permissions.userHas(user, Permission.BookRequestAccess)) {
      const startedAt = Date.now();
      try {
        await this.annotateRequests(annotated, user);
      } catch (error) {
        const errorClass = error instanceof Error ? error.name : 'UnknownError';
        this.logger.warn(
          `[discover.request_availability] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not look up request availability" - returning ownership only`,
        );
      }
    }
    return annotated;
  }

  /** The works this reader can see in the library now. */
  async visibleWorks<T extends WantedWork>(works: T[], user: RequestUser): Promise<T[]> {
    if (works.length === 0) return [];
    const owned = await this.ownedCopies(works, user);
    return works.filter((_work, index) => owned[index].ebook !== null || owned[index].audiobook !== null);
  }

  private async ownedCopies(
    works: WantedWork[],
    user: RequestUser,
    libraryId?: number | null,
  ): Promise<Record<(typeof MEDIA_KINDS)[number], number | null>[]> {
    const accessible = await this.libraries.findAccessibleLibraryIds(user);
    const libraryIds = libraryId != null && accessible.includes(libraryId) ? [libraryId] : accessible;
    const candidates = await this.repository.candidates(works, libraryIds, user.contentFilters);
    const byAsin = indexCandidates(candidates, ({ audibleId }) => [normalizeDiscoverAsin(audibleId) ?? '']);
    const byIsbn = indexCandidates(candidates, ({ isbn13 }) => [canonicalIsbn13(isbn13) ?? '']);
    const byAuthor = indexCandidates(candidates, ({ authors }) => authors.map(authorToken));
    return works.map((work) => {
      const direct = [...(byAsin.get(normalizeDiscoverAsin(work.audibleId) ?? '') ?? []), ...(byIsbn.get(canonicalIsbn13(work.isbn13) ?? '') ?? [])];
      const possible = new Set(work.authors.flatMap((author) => byAuthor.get(authorToken(author)) ?? []));
      const byWork = [...possible].filter(
        (candidate) => candidate.title && sameWork(work, { title: candidate.title, authors: candidate.authors }) && isSameEdition(candidate, work),
      );

      const owner = (kind: (typeof MEDIA_KINDS)[number]) => {
        const formats = BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[kind];
        const match = (candidate: OwnershipCandidate) => candidate.formats.some((format) => formats.includes(format));
        return direct.find(match)?.bookId ?? byWork.find(match)?.bookId ?? null;
      };
      return { ebook: owner('ebook'), audiobook: owner('audiobook') };
    });
  }

  private async annotateRequests(items: OwnedDiscoverItem[], user: RequestUser): Promise<void> {
    const queries = items.flatMap((item) =>
      MEDIA_KINDS.map((mediaKind): BookRequestAvailabilityQuery => ({
        title: item.title,
        author: item.authors[0],
        isbn13: item.isbn13,
        mediaKind,
        ...(item.audibleId ? { providerKey: 'audible', providerId: item.audibleId } : {}),
      })),
    );
    const availability: BookRequestAvailability[] = [];
    for (let i = 0; i < queries.length; i += AVAILABILITY_LIMIT) {
      availability.push(...(await this.requests.checkAvailability(queries.slice(i, i + AVAILABILITY_LIMIT), user)));
    }

    if (availability.length !== queries.length) throw new ServiceUnavailableException('Incomplete request availability response');

    for (const [index, item] of items.entries()) {
      for (const [offset, kind] of MEDIA_KINDS.entries()) {
        const result = availability[index * MEDIA_KINDS.length + offset];
        // Another reader's request is theirs to know about; asking for the book joins it.
        if (!result.alreadySubscribed) continue;
        item[kind].requestId = result.existingRequestId;
        item[kind].requestStatus = result.existingRequestStatus;
      }
    }
  }
}
