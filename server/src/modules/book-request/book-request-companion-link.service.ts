import { Injectable } from '@nestjs/common';
import { ACTIVE_BOOK_REQUEST_STATUSES } from '@bookorbit/types';
import type { BookRequestStatus } from '@bookorbit/types';

import { BookRequestRepository } from './book-request.repository';

/**
 * Ties a request to the other format of the same work, for callers that file the two halves at
 * different times rather than through `submitPair`: either by naming the book the other format
 * already landed as, or by pairing the two requests so upstream's companion handling lands whichever
 * arrives second in the book the first one became.
 */
@Injectable()
export class BookRequestCompanionLinkService {
  constructor(private readonly repo: BookRequestRepository) {}

  /** The book a request landed as, once it has. */
  async findLandedBook(requestId: number): Promise<number | null> {
    const request = (await this.repo.findById(requestId))?.request;
    return request?.status === 'available' ? (request.matchedBookId ?? null) : null;
  }

  /**
   * Whether a request headed for `libraryId` may name `bookId` as the book to join. Only a book in
   * that library, the same rule upstream applies to pairs, so naming a book never moves a format
   * out of the library it was configured for; with no library configured, any present book.
   */
  async canJoin(bookId: number, libraryId: number | null): Promise<boolean> {
    const placement = await this.repo.findBookPlacement(bookId);
    return placement?.status === 'present' && (libraryId === null || placement.libraryId === libraryId);
  }

  /** False when the partner is gone or settled, or either side is already paired with another live request. */
  async linkToLivePartner(requestId: number, partnerId: number): Promise<boolean> {
    const partner = (await this.repo.findById(partnerId))?.request;
    if (!partner || !ACTIVE_BOOK_REQUEST_STATUSES.includes(partner.status as BookRequestStatus)) return false;
    return this.repo.linkCompanions(requestId, partnerId);
  }
}
