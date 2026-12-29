import { MAX_SEEDS_PER_SERIES } from '../discover.constants';
import type { SeedList } from '../pipeline/pick-scoring';
import type { Seed } from '../pipeline/seed-selection';
import { SEEDS_PER_TASTE } from './picking-constants';
import type { TasteMembers } from './taste-members';

/** One way through the starting books. A series may have up to `perSeries` of them by the end of it. */
export interface SeedPass {
  perSeries: number;
  order: Iterable<Seed>;
}

/** Every series gets its first seed before any gets a second, so the seeds cover as much of the reading as they can. */
export function seedPasses(eligible: readonly Seed[]): SeedPass[] {
  return Array.from({ length: MAX_SEEDS_PER_SERIES }, (_, turn) => ({ perSeries: turn + 1, order: eligible }));
}

/** The same, once each taste in turn has had its own seeds. `accepted` is read as it grows. */
export function tasteSeedPasses(
  eligible: readonly Seed[],
  accepted: readonly SeedList[],
  members: TasteMembers,
  shown: readonly number[],
): SeedPass[] {
  return [{ perSeries: MAX_SEEDS_PER_SERIES, order: ownSeeds(eligible, accepted, members, shown) }, ...seedPasses(eligible)];
}

function* ownSeeds(eligible: readonly Seed[], accepted: readonly SeedList[], members: TasteMembers, shown: readonly number[]): Generator<Seed> {
  const left = new Map(shown.map((taste) => [taste, eligible.filter((seed) => members.of(seed).has(taste))]));
  const offered = new Set<Seed>();
  for (let round = 1; round <= SEEDS_PER_TASTE; round++) {
    for (const [taste, own] of left) {
      const has = () => accepted.filter(({ seed }) => members.of(seed).has(taste)).length;
      while (has() < round) {
        const units = new Set(accepted.map(({ seed }) => seed.unit));
        const open = own.filter((seed) => !offered.has(seed));
        const next = open.find(({ unit }) => !units.has(unit)) ?? open[0];
        if (!next) break;
        offered.add(next);
        yield next;
      }
    }
  }
}
