import { authorToken, sameWork, seriesToken, workKey, type WorkRef } from './work-identity';

export type DismissedWork = WorkRef & { workKey?: string; seriesName?: string | null };

// The phone app's tokens for a dismissal, which drop or keep odd characters unlike ours. It forgets its own mark when a
// book it matches comes back, so its matches are hidden too. Only for dismissals: work keys are saved data.
const clientAuthorToken = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{Nd}]+/gu, '');
const clientSeriesToken = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(?:a|an|the) /, '')
    .replace(/(?:^| )(?:series|saga|trilogy|duology|cycle|chronicles)$/, '');

// A series name alone is not unique ("Legacy"), so it hides only books by one of the dismissed book's authors.
// A dismissal with no author shares none, so it hides no series.
function seriesMatcher(dismissals: DismissedWork[], seriesOf: (name: string) => string, authorOf: (name: string) => string) {
  const series = new Map<string, Set<string>>();
  for (const { seriesName, authors } of dismissals) {
    const token = seriesName ? seriesOf(seriesName) : '';
    const tokens = authors.map(authorOf).filter(Boolean);
    if (!token || !tokens.length) continue;
    series.set(token, new Set([...(series.get(token) ?? []), ...tokens]));
  }
  return (work: DismissedWork) => {
    const authors = series.get(seriesOf(work.seriesName ?? ''));
    return !!authors && work.authors.some((author) => authors.has(authorOf(author)));
  };
}

export function dismissalFilter(dismissals: DismissedWork[]): (work: DismissedWork) => boolean {
  if (!dismissals.length) return () => false;
  const inSeries = [seriesMatcher(dismissals, seriesToken, authorToken), seriesMatcher(dismissals, clientSeriesToken, clientAuthorToken)];
  const byAuthor = new Map<string, DismissedWork[]>();
  const keys = new Set<string>();
  let authorless = false;
  for (const dismissal of dismissals) {
    const tokens = new Set(dismissal.authors.map(authorToken).filter(Boolean));
    if (!tokens.size) authorless = true;
    keys.add(workKey(dismissal));
    if (dismissal.workKey) keys.add(dismissal.workKey);
    for (const token of tokens) {
      const matches = byAuthor.get(token) ?? [];
      matches.push(dismissal);
      byAuthor.set(token, matches);
    }
  }
  return (work) =>
    inSeries.some((matches) => matches(work)) ||
    (!!work.workKey && keys.has(work.workKey)) ||
    // Hashing is the slow part of a long list. A work's own key is what the app compares; only an author-less dismissal needs both.
    ((!work.workKey || authorless) && keys.has(workKey(work))) ||
    work.authors.some((author) => byAuthor.get(authorToken(author))?.some((dismissal) => sameWork(work, dismissal)));
}
