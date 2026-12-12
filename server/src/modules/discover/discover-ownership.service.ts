import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { BOOK_REQUEST_FORMATS_BY_MEDIA_KIND, Permission } from '@bookorbit/types';
import type { BookRequestAvailability, BookRequestAvailabilityQuery, DiscoverFormatState, DiscoverItem } from '@bookorbit/types';

import { PermissionService } from '../../common/services/permission.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../common/types/request-user';
import { BookRequestService } from '../book-request/book-request.service';
import { LibraryService } from '../library/library.service';
import { DiscoverOwnershipRepository, type OwnershipCandidate } from './discover-ownership.repository';
import type { BuiltItem } from './pipeline/pick-scoring';
import { authorToken, sameWork } from './pipeline/work-identity';
import { normalizeDiscoverAsin } from './providers/audible-similar.client';

const AVAILABILITY_LIMIT = 50;
const MEDIA_KINDS = ['ebook', 'audiobook'] as const;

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

  async annotate(items: BuiltItem[], user: RequestUser): Promise<DiscoverItem[]> {
    if (items.length === 0) return [];

    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const candidates = await this.repository.candidates(items, libraryIds, user.contentFilters);
    const byAsin = indexCandidates(candidates, ({ audibleId }) => [normalizeDiscoverAsin(audibleId) ?? '']);
    const byAuthor = indexCandidates(candidates, ({ authors }) => authors.map(authorToken));
    const restricted = this.isRestricted(user);
    const annotated = items.flatMap((item) => {
      const direct = byAsin.get(normalizeDiscoverAsin(item.audibleId) ?? '') ?? [];
      const possible = new Set(item.authors.flatMap((author) => byAuthor.get(authorToken(author)) ?? []));
      const byWork = [...possible].filter(({ title, authors }) => title && sameWork(item, { title, authors }));

      const owner = (kind: (typeof MEDIA_KINDS)[number]) => {
        const formats = BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[kind];
        const match = (candidate: OwnershipCandidate) => candidate.formats.some((format) => formats.includes(format));
        return direct.find(match)?.bookId ?? byWork.find(match)?.bookId ?? null;
      };

      const ebook = owner('ebook');
      const audiobook = owner('audiobook');
      if (restricted && ebook === null && audiobook === null) return [];
      return [{ ...item, ebook: formatState(ebook), audiobook: formatState(audiobook) }];
    });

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

  private async annotateRequests(items: DiscoverItem[], user: RequestUser): Promise<void> {
    const queries = items.flatMap((item) =>
      MEDIA_KINDS.map((mediaKind): BookRequestAvailabilityQuery => ({
        title: item.title,
        author: item.authors[0],
        isbn13: item.isbn13,
        mediaKind,
        ...(mediaKind === 'audiobook' && item.audibleId ? { providerKey: 'audible', providerId: item.audibleId } : {}),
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
        item[kind].requestId = result.existingRequestId;
        item[kind].requestStatus = result.existingRequestStatus;
      }
    }
  }
}
