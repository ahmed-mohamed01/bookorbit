/** Audible dates a listing 2200 when it has no release date. */
const MAX_YEARS_AHEAD = 10;

function isFarAhead(year: number | null | undefined): boolean {
  return !!year && year > new Date().getUTCFullYear() + MAX_YEARS_AHEAD;
}

/** The year, or null for one too far ahead to be a real release. */
export function knownYear(year: number | null | undefined): number | null {
  return isFarAhead(year) ? null : (year ?? null);
}

/** Audible's stand-in for a book it does not sell: dated far ahead, with no cover. */
export function isStandIn({ year, coverUrl }: { year: number | null; coverUrl: string | null }): boolean {
  return isFarAhead(year) && !coverUrl;
}
