import type { CheerioAPI } from 'cheerio';

const MAX_SUMMARY_CHARACTERS = 1_500;

export type ReviewSummaryListener = (asin: string, url: string, text: string) => void;

/** The summary Amazon's AI writes from its customer reviews, as plain text. */
export function extractReviewSummary($: CheerioAPI): string | undefined {
  try {
    if (!$('[data-testid="ai-disclaimer"]').length) return undefined;
    // A copy, so that what reads the page next sees it unchanged.
    const span = $('[data-testid="overall-summary"] > span').first().clone();
    span.find('script, style').remove();
    span.find('br').replaceWith(' ');
    const text = span.text().replace(/\s+/g, ' ').trim();
    // A cut may leave half of a surrogate pair, which the database cannot store.
    const capped = text
      .slice(0, MAX_SUMMARY_CHARACTERS)
      .replaceAll('\0', '')
      .replace(/\p{Surrogate}/gu, '')
      .trim();
    return capped || undefined;
  } catch {
    return undefined;
  }
}

/** Runs apart from the lookup, so a listener that throws or is slow cannot touch its result. */
export function tellReviewSummary(listener: ReviewSummaryListener | undefined, asin: string, url: string, text: string): void {
  void Promise.resolve()
    .then(() => listener?.(asin, url, text))
    .catch(() => undefined);
}
