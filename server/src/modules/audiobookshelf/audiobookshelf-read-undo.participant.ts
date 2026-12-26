import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { AttemptTransaction } from '../user-book-status/reading-attempt.repository';
import { ReadingFalseFinishService, type ReadUndoParticipant } from '../user-book-status/reading-false-finish.service';
import type { AbsMediaProgress } from './audiobookshelf-client.service';
import { audiobookshelfBookState } from './schema/audiobookshelf.schema';

/**
 * Whether what Audiobookshelf reports is no newer than the read its reader took back. A finished item goes by
 * when it was finished: a player left at the end keeps moving its update time without finishing it again.
 */
export function precedesUndoneRead(
  mp: Pick<AbsMediaProgress, 'isFinished' | 'finishedAt' | 'lastUpdate'>,
  undoneAt: number | null | undefined,
): boolean {
  return undoneAt != null && ((mp.isFinished ? mp.finishedAt : null) ?? mp.lastUpdate) <= undoneAt;
}

@Injectable()
export class AudiobookshelfReadUndoParticipant implements ReadUndoParticipant, OnModuleInit {
  constructor(private readonly falseFinish: ReadingFalseFinishService) {}

  onModuleInit(): void {
    this.falseFinish.register(this);
  }

  async readUndone(tx: AttemptTransaction, userId: number, bookId: number, at: Date): Promise<void> {
    await tx
      .update(audiobookshelfBookState)
      .set({ readUndoneAt: at.getTime() })
      .where(and(eq(audiobookshelfBookState.userId, userId), eq(audiobookshelfBookState.bookId, bookId)));
  }
}
