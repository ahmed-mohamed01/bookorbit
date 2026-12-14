import { primarySeries } from './pick-filter';
import type { SeedList } from './pick-scoring';
import type { Seed } from './seed-selection';
import { authorToken, seriesToken } from './work-identity';

function voiceIdentity({ seed, match }: SeedList) {
  const series = primarySeries(match);
  return {
    seed,
    asin: series?.asin,
    series: seriesToken(series?.name ?? '') || seriesToken(seed.seriesName ?? ''),
    authors: match.authors.map(authorToken).filter(Boolean),
  };
}

function sameVoice(a: ReturnType<typeof voiceIdentity>, b: ReturnType<typeof voiceIdentity>): boolean {
  if (a.seed.unit === b.seed.unit) return true;
  return (!!a.asin && a.asin === b.asin) || (!!a.series && a.series === b.series && a.authors.some((author) => b.authors.includes(author)));
}

export function seedVoices(lists: SeedList[]): Map<number, Seed> {
  const identities = lists.map(voiceIdentity).sort((a, b) => a.seed.rank - b.seed.rank);
  const voices = new Map<number, Seed>();
  for (const identity of identities) {
    const { seed } = identity;
    if (voices.has(seed.rank)) continue;
    voices.set(seed.rank, seed);
    const members = [identity];
    for (const member of members) {
      for (const other of identities) {
        if (voices.has(other.seed.rank) || !sameVoice(member, other)) continue;
        voices.set(other.seed.rank, seed);
        members.push(other);
      }
    }
  }
  return voices;
}
