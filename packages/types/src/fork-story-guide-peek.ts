/**
 * A place from a story guide's fact info box to open in the reader. `book` is the series position of
 * another book in the guide's series; without it the place is in the guide's own book. `s`, `o` and
 * `q` are the guide anchor's spine index, raw offset hint and quote.
 */
export interface ForkStoryGuidePeekPlace {
  book?: number;
  s: number;
  o?: number;
  q?: string;
}

/**
 * Where a place opens. `exact` lands on the quote; `chapter` lands on the start of the anchor's spine
 * section because the quote could not be found or the anchor marks a section end.
 */
export interface ForkStoryGuidePeekTarget {
  bookId: number;
  fileId: number;
  format: string;
  cfi: string;
  precision: "exact" | "chapter";
}

export interface ForkStoryGuidePeekRequest {
  places: ForkStoryGuidePeekPlace[];
}

/** One entry per requested place, in order; null when the place cannot be opened. */
export interface ForkStoryGuidePeekResponse {
  targets: (ForkStoryGuidePeekTarget | null)[];
}
