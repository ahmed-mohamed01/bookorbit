import type { BookRequestStatus } from "./book-request";

export type DiscoverPersonalState = "ready" | "building" | "needs_seeds" | "source_off";
export type DiscoverSectionKind = "for_you" | "because_you_read" | "award";

export type DiscoverReason = { kind: "seeds"; seedTitle: string; otherSeedCount: number } | { kind: "award"; result: "winner" | "nominee" };

export interface DiscoverFormatState {
  ownedBookId: number | null;
  requestId: number | null;
  requestStatus: BookRequestStatus | null;
}

export interface DiscoverItem {
  workKey: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  seriesName: string | null;
  seriesIndex: string | null;
  coverUrl: string | null;
  year: number | null;
  description: string | null;
  audibleId: string | null;
  isbn13: string | null;
  language: string | null;
  reason: DiscoverReason;
  ebook: DiscoverFormatState;
  audiobook: DiscoverFormatState;
}

export interface DiscoverSection {
  id: string;
  kind: DiscoverSectionKind;
  title: string;
  subtitle?: string;
  items: DiscoverItem[];
}

export interface DiscoverResponse {
  generatedAt: string | null;
  personal: DiscoverPersonalState;
  sections: DiscoverSection[];
}
