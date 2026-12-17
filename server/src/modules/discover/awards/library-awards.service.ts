import type { DiscoverAwardMention, DiscoverLibraryAwardsResponse } from '@bookorbit/types';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { LibraryService } from '../../library/library.service';
import { COMPANION_TITLE_PATTERN, EXCLUDED_PICK_TITLE_PATTERN } from '../discover.constants';
import { DiscoverOwnershipRepository, type OwnershipCandidate } from '../discover-ownership.repository';
import { authorToken } from '../pipeline/work-identity';
import { AwardMentionsService } from './award-mentions.service';

const CACHE_MS = 5 * 60_000;
const MAX_CACHED_READERS = 200;
/** Award authors looked up per library query, so no single query carries thousands of names. */
const AUTHORS_PER_QUERY = 500;

/** A dramatization, part, boxed set or companion has an award book's title and author but is not that book. */
function otherEdition({ title, subtitle }: OwnershipCandidate): boolean {
  const name = `${title ?? ''} ${subtitle ?? ''}`;
  return EXCLUDED_PICK_TITLE_PATTERN.test(name) || COMPANION_TITLE_PATTERN.test(name);
}

/** The awards of the books a reader can see in the library, found from the award side so the library is never read whole. */
@Injectable()
export class LibraryAwardsService {
  private readonly logger = new Logger(LibraryAwardsService.name);
  private readonly cache = new Map<string, { expiresAt: number; answer: Promise<DiscoverLibraryAwardsResponse> }>();

  constructor(
    private readonly mentions: AwardMentionsService,
    private readonly repository: DiscoverOwnershipRepository,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
  ) {}

  async get(user: RequestUser): Promise<DiscoverLibraryAwardsResponse> {
    const startedAt = Date.now();
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user).then(
      (ids) => [...ids].sort((a, b) => a - b),
      (error: unknown) => this.logFailure(user, startedAt, error),
    );
    // The reader's libraries and content filters decide what they may see, so a change to either is a new answer.
    const key = JSON.stringify([user.id, libraryIds, user.contentFilters]);
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) return cached.answer;
    for (const [entry, { expiresAt }] of this.cache) if (expiresAt <= now) this.cache.delete(entry);
    if (this.cache.size >= MAX_CACHED_READERS) this.cache.delete(this.cache.keys().next().value!);
    const answer = this.load(user, libraryIds);
    this.cache.set(key, { expiresAt: now + CACHE_MS, answer });
    answer.catch(() => this.cache.delete(key));
    return answer;
  }

  private async load(user: RequestUser, libraryIds: number[]): Promise<DiscoverLibraryAwardsResponse> {
    const startedAt = Date.now();
    this.logger.debug(`[discover.library_awards] [start] userId=${user.id} libraries=${libraryIds.length} - library awards lookup started`);
    try {
      const lookup = await this.mentions.lookup();
      const authors = [...new Set(lookup.books.flatMap(({ authors: names }) => names.filter((name) => authorToken(name))))];
      const candidates = new Map<number, OwnershipCandidate>();
      for (let index = 0; index < authors.length && libraryIds.length; index += AUTHORS_PER_QUERY) {
        const works = authors.slice(index, index + AUTHORS_PER_QUERY).map((name) => ({ title: '', authors: [name], audibleId: null }));
        for (const candidate of await this.repository.candidates(works, libraryIds, user.contentFilters)) candidates.set(candidate.bookId, candidate);
      }
      const books: Record<string, DiscoverAwardMention[]> = {};
      for (const candidate of candidates.values()) {
        if (!candidate.title || otherEdition(candidate)) continue;
        const found = lookup({ title: candidate.title, authors: candidate.authors });
        if (found.length) books[candidate.bookId] = found;
      }
      this.logger.debug(
        `[discover.library_awards] [end] userId=${user.id} durationMs=${Date.now() - startedAt} authors=${authors.length} candidates=${candidates.size} books=${Object.keys(books).length} - library awards lookup completed`,
      );
      return { books };
    } catch (error) {
      this.logFailure(user, startedAt, error);
    }
  }

  private logFailure(user: RequestUser, startedAt: number, error: unknown): never {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const message = error instanceof Error ? error.message : String(error);
    this.logger.warn(
      `[discover.library_awards] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="${sanitizeLogValue(message)}" - library awards lookup failed`,
    );
    throw new ServiceUnavailableException('Could not look up the awards of library books');
  }
}
