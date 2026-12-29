import { languageSubtagOf, parseSeriesIndex } from '@bookorbit/types';

import { EXCLUDED_PICK_TITLE_PATTERN, FIRST_SERIES_INDEX, OTHER_EDITION_PATTERN, PODCAST_DELIVERY_TYPE_PATTERN } from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { normalizeTitleText } from '../../../common/text-match/title-match';
import type { KnownBooks } from './seed-selection';
import { authorToken, seriesToken } from './work-identity';

export function isOtherEdition({ title, subtitle, collection }: Pick<DiscoverTitle, 'title' | 'subtitle' | 'collection'>): boolean {
  return !!collection || EXCLUDED_PICK_TITLE_PATTERN.test(`${title} ${subtitle ?? ''}`);
}

/** The series a collection starts, if it starts one. */
export function openedSeries(title: DiscoverTitle): DiscoverTitle['series'][number] | null {
  return title.series.find(({ opens }) => opens) ?? null;
}

/** A series sold only in collections is worth offering by its first one, unless that is a box set or a dramatization. */
function isOffered(title: DiscoverTitle): boolean {
  return !isOtherEdition(title) || (!!openedSeries(title) && !OTHER_EDITION_PATTERN.test(`${title.title} ${title.subtitle ?? ''}`));
}

export function isShowable(title: DiscoverTitle, languages: ReadonlySet<string>): boolean {
  return (
    !title.adult &&
    !title.placeholder &&
    title.language !== null &&
    (languages.has(title.language) || languages.has(languageSubtagOf(title.language) ?? title.language)) &&
    !PODCAST_DELIVERY_TYPE_PATTERN.test(title.deliveryType ?? '') &&
    isOffered(title)
  );
}

/** Whether a series, if it is in one, begins with this book. */
export function opensItsSeries(title: DiscoverTitle): boolean {
  const series = primarySeries(title);
  return !series || series.index === FIRST_SERIES_INDEX || !!series.opens;
}

/** Showable to someone who reads its language. Which languages a reader reads is for the picks to decide. */
export function isOfferedTitle(title: DiscoverTitle): boolean {
  return title.language !== null && isShowable(title, new Set([title.language]));
}

export function primarySeries(title: DiscoverTitle): DiscoverTitle['series'][number] | null {
  return title.series.find(({ index }) => parseSeriesIndex(index) !== null) ?? openedSeries(title);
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
