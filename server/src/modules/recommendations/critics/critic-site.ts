import type { DiscoverCriticOffReason } from '@bookorbit/types';

import type { GuardianOpinion } from '../opinions/opinion-sources';

export const CRITIC_SITE_NAMES = ['kirkus', 'bookmarks'] as const;
export type CriticSite = (typeof CRITIC_SITE_NAMES)[number];
export type CriticVerdict = 'positive' | 'mixed' | 'negative' | null;

/** What is kept of a review page. Never its HTML or the whole review. */
export interface CriticPage {
  title: string;
  authors: string[];
  isbns: string[];
  /** Book Marks' overall verdict. Kirkus's comes from `starred` and `label`. */
  verdict: CriticVerdict;
  starred: boolean;
  label: string | null;
  quote: string | null;
  quotes: { outlet: string; text: string }[];
  forAi: string[];
  publishedAt: string | null;
}

export interface CriticSiteConfig {
  site: CriticSite;
  host: string;
  query(title: string, author: string): string;
  /** Up to two review addresses the book is likely to have, the likeliest first. */
  guesses(title: string, author: string): string[];
  isReviewUrl(url: URL): boolean;
  /** Null when the page is not laid out as expected. */
  parse(html: string): CriticPage | null;
}

export interface CriticSwitches {
  kirkus: boolean;
  bookmarks: boolean;
  /** Set when the site's own answers turned it off, not an admin. */
  offReason: Partial<Record<CriticSite, DiscoverCriticOffReason>>;
}

/** Critics Book Marks also quotes, by the name it gives them. */
const QUOTED_CRITICS: { source: GuardianOpinion['review']['source']; outlet: RegExp }[] = [
  { source: 'guardian', outlet: /^(?:the )?guardian(?: \((?:uk|us)\))?$/i },
  { source: 'npr', outlet: /^(?:npr|national public radio)\b/i },
  { source: 'kirkus', outlet: /^kirkus(?: reviews?)?$/i },
];

/** The sites to read, as an injected list. */
export const CRITIC_SITES = Symbol('CRITIC_SITES');

/** One critic entry per site; `excerpt` is what the AI may read. `publishedAt` is empty when the page gives no date. */
export function criticOpinion(site: CriticSite, url: string, page: CriticPage): GuardianOpinion {
  const quotes = quoteLines(page.quotes);
  return {
    review: {
      source: site,
      title: page.title,
      url,
      byline: null,
      stars: null,
      publishedAt: page.publishedAt ?? '',
      excerpt: site === 'kirkus' ? page.quote : quotes || null,
      tone: siteTone(site, page),
      ...(site === 'kirkus' && page.starred ? { starred: true } : {}),
      ...(site === 'bookmarks' ? { quotes: page.quotes } : {}),
    },
    excerpt: (site === 'kirkus' ? page.forAi.join('\n') : quotes).trim(),
  };
}

/** The critics without the Book Marks quotes from one whose own text is among them. An entry left with no quotes stays, for its verdict and link. */
export function withoutRepeatedQuotes(critics: GuardianOpinion[]): GuardianOpinion[] {
  const present = new Set(critics.flatMap(({ review, excerpt }) => (excerpt ? [review.source] : [])));
  const repeated = QUOTED_CRITICS.filter(({ source }) => present.has(source));
  return critics.map((critic) => {
    const { quotes } = critic.review;
    const kept = quotes?.filter(({ outlet }) => !repeated.some((quoted) => quoted.outlet.test(outlet.trim())));
    if (!quotes || !kept || kept.length === quotes.length) return critic;
    const excerpt = quoteLines(kept);
    return { review: { ...critic.review, quotes: kept, excerpt: excerpt || null }, excerpt };
  });
}

function siteTone(site: CriticSite, { starred, label, verdict }: CriticPage): CriticVerdict {
  if (site === 'bookmarks') return verdict;
  const said = label?.trim().toLowerCase();
  if (starred || said === 'get it') return 'positive';
  return said === 'skip it' ? 'negative' : null;
}

function quoteLines(quotes: CriticPage['quotes']): string {
  return quotes.map(({ outlet, text }) => `${outlet}: ${text}`).join('\n');
}
