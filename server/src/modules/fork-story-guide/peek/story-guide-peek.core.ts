import type { ForkStoryGuidePeekPlace, ForkStoryGuidePeekTarget } from '@bookorbit/types';

import { collapsedPointToCfi, type ChapterDocument } from '../../position-converter/position-converter.core';

/**
 * The collapsed code point near a guide anchor's raw offset. The guide counts every body text node's
 * UTF-16 length (`rawSectionText`), so walking the index's runs in the same order lands in the right
 * run; inside it the position is approximate, which is enough to pick between repeats of a quote.
 */
export function collapsedHint(doc: ChapterDocument, raw: number): number {
  let start = 0;
  for (const run of doc.index.runs) {
    const length = run.parts.reduce((sum, part) => sum + part.rawLength, 0);
    if (raw < start + length) return run.collapsedStart + Math.min(raw - start, run.collapsedLength);
    start += length;
  }
  return doc.index.collapsedCpLength;
}

/** The reader CFI for a guide place in its spine section: on the quote when found, else the section's first text. */
export function peekCfi(doc: ChapterDocument, place: ForkStoryGuidePeekPlace): Pick<ForkStoryGuidePeekTarget, 'cfi' | 'precision'> | null {
  if (place.q) {
    const match = doc.index.searchNormalized(place.q, place.o === undefined ? null : collapsedHint(doc, place.o));
    const cfi = match && collapsedPointToCfi(doc, place.s, match.startCp);
    if (cfi) return { cfi, precision: 'exact' };
  }
  const start = collapsedPointToCfi(doc, place.s, 0);
  return start ? { cfi: start, precision: 'chapter' } : null;
}
