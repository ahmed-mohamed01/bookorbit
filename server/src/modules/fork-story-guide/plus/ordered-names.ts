import type { AiRunContext } from '../../ai-jobs/ai-feature';
import type { StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';
import { plusTextResult } from './plus-mode';

const orderedByResults = new WeakMap<ReadonlyMap<string, unknown>, Map<string, StoryNamesResult>>();

export function orderedNamesResults(ctx: Pick<AiRunContext, 'results'>): Map<string, StoryNamesResult> {
  const results = ctx.results('names') as ReadonlyMap<string, StoryNamesResult>;
  const cached = orderedByResults.get(results);
  if (cached?.size === results.size) return cached;

  const ordered = new Map<string, StoryNamesResult>();
  for (const { id } of plusTextResult(ctx).passages) {
    if (results.has(id)) ordered.set(id, results.get(id)!);
  }
  if (ordered.size < results.size) {
    for (const id of [...results.keys()].filter((id) => !ordered.has(id)).sort()) {
      ordered.set(id, results.get(id)!);
    }
  }
  orderedByResults.set(results, ordered);
  return ordered;
}
