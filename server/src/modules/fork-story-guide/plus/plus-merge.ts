import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { guiseVerdicts, splitGuises, type GuiseVerdict, type PlusGuise } from './guises';
import { mergeAiStep, mergeNames } from '../../story-guides/pipeline/merge-step';
import { nameKey } from '../../story-guides/pipeline/name-text';
import { namesResults } from '../../story-guides/pipeline/step-context';
import { storyLexicon, type StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryMergedName, StoryMergeResult, StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';
import { pruneAliases } from './alias-support';
import { filterJunkNames } from './junk-names';
import { variantPairs } from './name-variants';
import { findAbbreviations, separateAbbreviationAliases, type AbbreviationJoin } from './abbreviation-joins';
import { plusTextResult } from './plus-mode';

export interface PlusMergeResult extends StoryMergeResult {
  aliasEvidence: (StoryMergedName[] | null)[];
  variants: [number, number][];
  guises?: PlusGuise[];
  abbreviations?: AbbreviationJoin[];
}

export function mergePlusNames(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  lexicon: StoryLexicon = storyLexicon(undefined),
  nonfiction = false,
  verdicts: readonly GuiseVerdict[] = [],
): PlusMergeResult {
  const clean = filterJunkNames(names, nonfiction);
  const matches = findAbbreviations(passages, clean);
  const filtered = separateAbbreviationAliases(clean, matches);
  const merge = mergeNames(passages, filtered, lexicon);
  const entities = pruneAliases(merge, filtered);
  const ids = new Map(entities.map(({ id, name }) => [nameKey(name), id]));
  const abbreviations = [...matches.values()].flatMap(({ abbreviation, expansion, at }) => {
    const member = ids.get(abbreviation);
    const head = ids.get(expansion);
    return member !== undefined && head !== undefined && member !== head ? [{ abbreviation: member, expansion: head, at }] : [];
  });
  const result = {
    ...merge,
    entities,
    aliasEvidence: merge.entities.map((entity) => (entity.names.length === entities[entity.id].names.length ? null : entity.names)),
    variants: variantPairs(merge),
    ...(abbreviations.length > 0 && { abbreviations }),
  };
  return nonfiction ? result : splitGuises(result, verdicts, filtered, passages, lexicon);
}

export function plusMergeStep() {
  const step = mergeAiStep();
  return {
    ...step,
    version: step.version + 3,
    dependsOn: [...step.dependsOn, 'guises'],
    fingerprint: (ctx: Parameters<typeof step.fingerprint>[0]) => hashOf('merge', guiseVerdicts(ctx.results('guises'))),
    run(ctx: Parameters<typeof step.run>[0]) {
      const text = plusTextResult(ctx);
      return Promise.resolve(
        mergePlusNames(
          text.passages,
          namesResults(ctx),
          storyLexicon(ctx.subject.text.language),
          text.mode === 'nonfiction',
          guiseVerdicts(ctx.results('guises')),
        ),
      );
    },
  };
}
