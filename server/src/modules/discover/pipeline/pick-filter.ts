import { parseSeriesIndex } from '@bookorbit/types';

import { EXCLUDED_PICK_TITLE_PATTERN, PODCAST_DELIVERY_TYPE_PATTERN } from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { normalizeTitleText } from '../../../common/text-match/title-match';
import type { KnownBooks } from './seed-selection';
import { authorToken, seriesToken } from './work-identity';

export function isShowable(title: DiscoverTitle, languages: ReadonlySet<string>): boolean {
  return (
    !title.adult &&
    title.language !== null &&
    languages.has(title.language) &&
    !PODCAST_DELIVERY_TYPE_PATTERN.test(title.deliveryType ?? '') &&
    !EXCLUDED_PICK_TITLE_PATTERN.test(title.title)
  );
}

export function primarySeries(title: DiscoverTitle): DiscoverTitle['series'][number] | null {
  return title.series.find(({ index }) => parseSeriesIndex(index) !== null) ?? null;
}

export function inStartedSeries(title: DiscoverTitle, known: KnownBooks, startedSeriesAsins: ReadonlySet<string>): boolean {
  const series = primarySeries(title);
  if (series?.asin && startedSeriesAsins.has(series.asin)) return true;

  const authors = new Set(title.authors.map(authorToken).filter(Boolean));
  if (!authors.size) return false;

  const token = series ? seriesToken(series.name) : '';
  const words = series ? '' : ` ${normalizeTitleText(title.title)} `;
  return known.series.some((entry) => {
    const matches = series ? token === entry.token : entry.token.includes(' ') && words.includes(` ${entry.token} `);
    return matches && entry.authorTokens.some((author) => authors.has(author));
  });
}
