export type AudiobookshelfSyncDisabledReason = "permission_denied" | "missing_config";

/**
 * One prefix rewrite from an Audiobookshelf absolute path to the BookOrbit absolute path for the same
 * folder on disk. Both servers usually scan the same storage behind different mount points.
 */
export interface AudiobookshelfPathMapping {
  absPrefix: string;
  localPrefix: string;
}

export interface AudiobookshelfSettings {
  serverUrl: string | null;
  tokenConfigured: boolean;
  /** Every matched book syncs on its own. When false, only the books turned on one by one do. */
  enabled: boolean;
  /** The account is connected and allowed to sync, whichever books that covers. */
  effectiveEnabled: boolean;
  disabledReason: AudiobookshelfSyncDisabledReason | null;
  syncStatus: boolean;
  syncPosition: boolean;
  pushPosition: boolean;
  syncSessions: boolean;
  excludedLibraryIds: string[];
  pathMappings: AudiobookshelfPathMapping[];
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  /** Audiobookshelf refused the saved token, so automatic sync waits for a new one or a sync that works. */
  tokenRejected: boolean;
  /** Matched books turned on one by one; they are what syncs while `enabled` is false. */
  selectedBookCount: number;
  /**
   * Removable stale entries counted during the last successful full inventory walk: rows whose
   * Audiobookshelf item was gone and that carry neither a link nor an exclusion, so a cleanup would
   * delete them. Zero until such a walk has run.
   */
  staleCount: number;
}

export interface UpsertAudiobookshelfSettingsPayload {
  serverUrl?: string;
  apiToken?: string;
  enabled?: boolean;
  syncStatus?: boolean;
  syncPosition?: boolean;
  pushPosition?: boolean;
  syncSessions?: boolean;
  excludedLibraryIds?: string[];
  pathMappings?: AudiobookshelfPathMapping[];
}

/**
 * One inferred prefix rewrite, with the number of Audiobookshelf items whose folder resolved to a
 * single BookOrbit folder under it. Suggestions are never saved by the server: the user reviews them
 * in the mapping editor and saves them with the rest of the sync options.
 */
export interface AudiobookshelfPathMappingSuggestion extends AudiobookshelfPathMapping {
  supportCount: number;
}

export interface AudiobookshelfMappingSuggestions {
  suggestions: AudiobookshelfPathMappingSuggestion[];
  /** Audiobookshelf items walked during the inference, whether or not they carried a usable path. */
  scannedItems: number;
}

export interface AudiobookshelfLibrary {
  id: string;
  name: string;
  mediaType: string;
  /** Absolute root folders the Audiobookshelf server scans for this library. */
  folderPaths: string[];
}

export interface AudiobookshelfLibrariesResponse {
  libraries: AudiobookshelfLibrary[];
  /** Absolute root folders of the BookOrbit libraries this user can access. */
  localFolderPaths: string[];
}

export interface AudiobookshelfConnectionTestPayload {
  serverUrl?: string;
  apiToken?: string;
}

export interface AudiobookshelfConnectionTestResult {
  success: boolean;
  username?: string;
  error?: string;
}

export type AudiobookshelfMatchMethod = "asin" | "isbn" | "path" | "title_author_series" | "manual";

/** `selected` is the part of `linked` turned on one by one. */
export type AudiobookshelfBookStateBucket = "linked" | "selected" | "needs-review" | "unmatched";

export interface AudiobookshelfBookState {
  absLibraryItemId: string;
  absTitle: string;
  absAuthorName: string | null;
  absSeriesName: string | null;
  absLibraryName: string | null;
  absPath: string | null;
  bookId: number | null;
  bookTitle: string | null;
  bookAuthorName: string | null;
  bookSeriesName: string | null;
  bookLibraryName: string | null;
  bookFolderPath: string | null;
  matchMethod: AudiobookshelfMatchMethod | null;
  matchConfidence: number | null;
  needsReview: boolean;
  matchError: string | null;
  syncExcluded: boolean;
  /** Whether the book syncs on its own, given both its own switch and which books the account syncs. */
  syncOn: boolean;
  syncError: string | null;
  lastSyncedAt: string | null;
}

/** Which way audiobook positions flow between BookOrbit and Audiobookshelf for a matched book. */
export type AudiobookshelfPositionSyncDirection = "two_way" | "from_abs" | "to_abs";

/**
 * synced: nothing waiting in either direction. sending: a BookOrbit position is waiting to be pushed.
 * receiving: Audiobookshelf holds a newer position the next pull will bring in. unreachable: the live
 * check could not reach the server.
 */
export type AudiobookshelfSyncLinkStatus = "synced" | "sending" | "receiving" | "unreachable" | "diverged";

/** Why both sides hold a position and nothing is moving them together. */
export type AudiobookshelfDivergedReason = "push_off" | "pull_refused" | "stale";

export interface AudiobookshelfLocalProgress {
  percentage: number;
  capturedAt: string;
}

export type AudiobookshelfReconcileDirection = "push" | "pull";

export type AudiobookshelfSyncPausedReason = "excluded" | "not_selected" | "needs_review" | "position_sync_off";

export interface AudiobookshelfReconcilePayload {
  direction: AudiobookshelfReconcileDirection;
}

export interface AudiobookshelfItemProgress {
  percentage: number;
  isFinished: boolean;
  lastUpdate: number;
}

export interface AudiobookshelfBookSyncLink {
  audioBookId: number;
  absLibraryItemId: string;
  title: string | null;
  authorName: string | null;
  libraryName: string | null;
  direction: AudiobookshelfPositionSyncDirection;
  /** Whether position sync is active for this matched item. */
  syncing: boolean;
  /** Why position sync is paused, or null while it is active. */
  pausedReason: AudiobookshelfSyncPausedReason | null;
  webUrl: string | null;
}

/** The live half of a sync link, read from Audiobookshelf itself so it arrives after the link. */
export interface AudiobookshelfBookSyncLive {
  status: AudiobookshelfSyncLinkStatus;
  /** Audiobookshelf's own progress for the item; null when it has none yet or could not be read. */
  progress: AudiobookshelfItemProgress | null;
  /** BookOrbit's own position for the matched book; null when it has none. */
  local: AudiobookshelfLocalProgress | null;
  divergedReason: AudiobookshelfDivergedReason | null;
}

export interface AudiobookshelfBookStatePage {
  items: AudiobookshelfBookState[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AudiobookshelfLinkBookPayload {
  bookId: number;
}

/** The book's own switch. While only chosen books sync, `false` adds the book to them and `true` takes it out. */
export interface AudiobookshelfExclusionPayload {
  syncExcluded: boolean;
}

export interface AudiobookshelfRescanResult {
  queued: number;
}

/**
 * Options for an explicit stale-entry cleanup. A row the user manually unlinked is a deliberate
 * decision, so it is kept unless the caller opts in to removing it.
 */
export interface AudiobookshelfCleanupPayload {
  includeManuallyUnlinked?: boolean;
}

/**
 * Outcome of an explicit stale-entry cleanup. `removed` covers only pure unmatched rows whose
 * Audiobookshelf item is gone; stale rows that still carry a link, an exclusion, or (unless opted
 * in) a manual unlink are counted and kept.
 */
export interface AudiobookshelfCleanupResult {
  removed: number;
  staleLinked: number;
  staleExcluded: number;
  staleManuallyUnlinked: number;
  seenItems: number;
}

export interface AudiobookshelfSyncResult {
  matched: number;
  statusApplied: number;
  positionApplied: number;
  sessionsApplied: number;
  skipped: number;
  failed: number;
}
