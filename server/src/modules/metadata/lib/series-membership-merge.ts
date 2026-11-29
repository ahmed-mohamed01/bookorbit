import type { SeriesMembershipService } from '../../../common/services/series-membership.service';

function normalizeSeriesKey(name: string): string | null {
  return name.trim().toLowerCase() || null;
}

export async function persistSeriesMemberships(
  seriesMemberships: SeriesMembershipService | undefined,
  bookId: number,
  memberships: { seriesName: string; seriesIndex: string | null }[],
  seriesLocked: boolean,
  normalizeName: (name: string) => string | null = normalizeSeriesKey,
): Promise<void> {
  if (!seriesMemberships) return;

  if (!seriesLocked) {
    await seriesMemberships.replaceForBook(bookId, memberships);
    return;
  }

  const current = await seriesMemberships.findByBookId(bookId);
  const seen = new Set<string>();
  for (const membership of current) {
    const key = normalizeName(membership.seriesName);
    if (key) seen.add(key);
  }

  const additions = memberships.filter((membership) => {
    const key = normalizeName(membership.seriesName);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (additions.length === 0) return;

  await seriesMemberships.replaceForBook(bookId, [
    ...current.map((membership) => ({ seriesName: membership.seriesName, seriesIndex: membership.seriesIndex })),
    ...additions,
  ]);
}
