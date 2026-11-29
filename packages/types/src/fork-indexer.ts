import type { BookRequestMediaKind } from "./book-request";
import type { DownloadDelivery } from "./download-client";
import type { IndexerColor, ReleaseCandidateItem, ReleaseSearchOverrides, ReleaseSearchResult, ReleaseUnitMediaKind } from "./indexer";

/** A source a streamed search has started but not yet heard back from. */
export interface IndexerSearchPending {
  indexerId: number;
  indexerName: string;
  color: IndexerColor | null;
}

/**
 * A manual search's merged list so far. Ranked and capped exactly like the final result, so the
 * picker can render it as-is; `pending` names the sources still searching.
 */
export interface ReleaseSearchProgress extends ReleaseSearchResult {
  pending: IndexerSearchPending[];
}

/** SSE event names on a streamed release search. `result` is the last event of a successful search. */
export const RELEASE_SEARCH_PROGRESS_EVENT = "progress";
export const RELEASE_SEARCH_RESULT_EVENT = "result";
export const RELEASE_SEARCH_ERROR_EVENT = "error";

/** Body of a streamed request release search. `overrides` is omitted for the request's default search. */
export interface StreamBookRequestReleasesPayload {
  refresh?: boolean;
  overrides?: ReleaseSearchOverrides;
}

/**
 * One file an operator picked inside a release. Release-relative with the root segment stripped,
 * so it stays meaningful wherever the release lands.
 */
export interface ReleaseSelectionFile {
  path: string;
  sizeBytes: number | null;
  /** The unit the file belongs to; null for files outside every unit. */
  unitIndex: number | null;
}

/**
 * What the operator selected from a release: a bounded file list plus the units those files
 * belong to, so a grab can be narrowed to chosen content rather than the whole torrent.
 */
export interface ReleaseSelectionManifest {
  rootName: string | null;
  files: ReleaseSelectionFile[];
  units: Array<{
    index: number;
    title: string | null;
    mediaKind: ReleaseUnitMediaKind;
    sizeBytes: number | null;
    primaryPath: string;
  }>;
  /** Unit indexes an earlier batch on this same torrent already placed in Book Dock, scoped to what the viewer can see. */
  alreadyImported?: number[];
}

export type ReleaseInspectionRanking = Pick<
  ReleaseCandidateItem,
  "score" | "tier" | "tierName" | "profileMismatch" | "format" | "formats" | "fileCount" | "bookCount" | "inspectionWanted"
>;

/**
 * A release source as a requester may see it: enough to choose which sources automation searches
 * for a request, nothing of its configuration. The full indexer list stays admin-only.
 */
export interface RequestSourceOption {
  id: number;
  name: string;
  delivery: DownloadDelivery;
  /** The media this source is searched for, after its adapter, categories and opt-outs. */
  mediaKinds: BookRequestMediaKind[];
}

/** The most sources one request may be limited to. */
export const REQUEST_SOURCE_LIMIT = 50;
