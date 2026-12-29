import type { BuildResult } from '../modules/recommendations/discover-builder.service';

type ReadyResult = Extract<BuildResult, { state: 'ready' }>;

function signalText(item: ReadyResult['sections'][number]['items'][number]): string {
  const [signal] = item.signals ?? [];
  if (!signal) return item.reason.kind === 'seeds' ? `because ${item.reason.seedTitle}` : item.reason.kind;
  if (signal.kind === 'feel') return `feel ${signal.traits.join('+')} like ${signal.seedTitle}`;
  if (signal.kind === 'comparison') return `${signal.by} compares to ${signal.seedTitle}`;
  if (signal.kind === 'shared_lists') return `${signal.count} ${signal.from} with ${signal.seedTitle}`;
  return 'seedTitle' in signal ? `${signal.kind} ${String(signal.seedTitle)}` : signal.kind;
}

export function printSide(label: string, result: BuildResult, shown: number): string[] {
  console.log(`\n=== ${label} ===`);
  if (result.state !== 'ready') {
    console.log(`State: ${result.state}`);
    return [];
  }
  const keys: string[] = [];
  const picks = new Map(result.picks.map((pick) => [pick.title.asin, pick]));
  for (const section of result.sections) {
    console.log(`\n${section.title}`);
    for (const [index, item] of section.items.slice(0, shown).entries()) {
      keys.push(`${section.title}:${item.workKey}`);
      const pick = picks.get(item.audibleId ?? '');
      const match = pick?.feelMatch;
      const feel = match
        ? ` | score ${pick.score.toFixed(1)}, feel ${match.part.toFixed(2)}${match.anchor ? ` near ${match.anchor.title} (${(match.similarity ?? 0).toFixed(2)})` : ' unknown'}`
        : pick
          ? ` | score ${pick.score.toFixed(1)}`
          : '';
      const rated = pick?.tasteRating
        ? ` | hardcover ${pick.tasteRating.rating.toFixed(2)} (${pick.tasteRating.count}) -> your scale ${pick.parts.rating.toFixed(2)}`
        : '';
      console.log(`  ${index + 1}. ${item.title} by ${item.authors.join(', ')} | ${signalText(item)}${feel}${rated}`);
    }
  }
  return keys;
}
