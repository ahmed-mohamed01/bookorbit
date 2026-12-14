import { authorToken, sameWork, seriesToken, workKey, type WorkRef } from './work-identity';

export type DismissedWork = WorkRef & { workKey?: string; seriesName?: string | null };

export function dismissalFilter(dismissals: DismissedWork[]): (work: DismissedWork) => boolean {
  // A series name alone is not unique ("Legacy"), so it hides only books by one of the dismissed book's authors.
  // A dismissal with no author shares none, so it hides no series.
  const series = new Map<string, Set<string>>();
  for (const { seriesName, authors } of dismissals) {
    const token = seriesName ? seriesToken(seriesName) : '';
    const tokens = authors.map(authorToken).filter(Boolean);
    if (!token || !tokens.length) continue;
    series.set(token, new Set([...(series.get(token) ?? []), ...tokens]));
  }
  const inSeries = (work: DismissedWork) => {
    const authors = series.get(seriesToken(work.seriesName ?? ''));
    return !!authors && work.authors.some((author) => authors.has(authorToken(author)));
  };
  const byAuthor = new Map<string, DismissedWork[]>();
  const keys = new Set<string>();
  for (const dismissal of dismissals) {
    const tokens = new Set(dismissal.authors.map(authorToken).filter(Boolean));
    if (!tokens.size) {
      keys.add(workKey(dismissal));
      if (dismissal.workKey) keys.add(dismissal.workKey);
    }
    for (const token of tokens) {
      const matches = byAuthor.get(token) ?? [];
      matches.push(dismissal);
      byAuthor.set(token, matches);
    }
  }
  return (work) =>
    inSeries(work) ||
    (keys.size > 0 && (keys.has(workKey(work)) || (!!work.workKey && keys.has(work.workKey)))) ||
    work.authors.some((author) => byAuthor.get(authorToken(author))?.some((dismissal) => sameWork(work, dismissal)));
}
