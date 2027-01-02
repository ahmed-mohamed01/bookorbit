import type { ReadAloudProgressSyncMode } from '@bookorbit/types';

export const READ_ALOUD_SYNC_DEFAULT = Symbol('READ_ALOUD_SYNC_DEFAULT');

/** What a reader's read-aloud sync mode is before they have chosen one for the book. */
export interface ReadAloudSyncDefault {
  defaultReadAloudSyncMode(userId: number, bookId: number): Promise<ReadAloudProgressSyncMode>;
}
