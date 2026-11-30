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
import { misreadNarratorPassages, rawNarration, type NarratorNames, type RawNarration } from './narrator-ledger';
import { plusTextResult } from './plus-mode';

export interface PlusMergeResult extends StoryMergeResult {
  aliasEvidence: (StoryMergedName[] | null)[];
  variants: [number, number][];
  guises?: PlusGuise[];
  abbreviations?: AbbreviationJoin[];
  rawNarration?: RawNarration;
  misreadNarrators?: string[];
}

export function splitMisreadNarrator(read: NarratorNames): StoryNamesResult {
  const primary = new Set(read.entries.map(({ name }) => nameKey(name)));
  const entries = read.entries.flatMap((entry) => {
    if (entry.name !== read.narrator) return [entry];
    const names = [entry.name];
    for (const alias of entry.aliases) {
      const key = nameKey(alias);
      if (!entry.at[alias] || primary.has(key)) continue;
      primary.add(key);
      names.push(alias);
    }
    return names.map((name) => ({ name, kind: entry.kind, what: '', aliases: [], at: { [name]: entry.at[name] } }));
  });
  const corrected = { ...read, narrator: null, entries };
  delete corrected.narratorAt;
  delete corrected.narratorSelfName;
  return corrected;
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
  const initialNarration = nonfiction ? undefined : rawNarration(passages, filtered, lexicon);
  const misreads = initialNarration ? misreadNarratorPassages(initialNarration, clean) : [];
  for (const id of misreads) clean.set(id, splitMisreadNarrator(clean.get(id)!));
  const corrected = misreads.length > 0 ? separateAbbreviationAliases(clean, matches) : filtered;
  const merge = mergeNames(passages, corrected, lexicon);
  const entities = pruneAliases(merge, corrected);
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
  if (!initialNarration) return result;
  const raw = misreads.length > 0 ? rawNarration(passages, corrected, lexicon) : initialNarration;
  const privateNames = new Set(raw.candidates.filter(({ privateAt }) => privateAt).map(({ name }) => nameKey(name)));
  const split = splitGuises(
    result,
    verdicts.filter(({ names }) => !names.some((name) => privateNames.has(name))),
    corrected,
    passages,
    lexicon,
  );
  const votes = new Map<number, number>();
  for (const { passage, name } of raw.passages) {
    if (!name) continue;
    const id = split.placement[passage]?.[nameKey(name)];
    if (id !== undefined) votes.set(id, (votes.get(id) ?? 0) + 1);
  }
  return {
    ...split,
    rawNarration: raw,
    ...(misreads.length > 0 && { misreadNarrators: misreads }),
    entities: split.entities.map((entity) => {
      const narrated = votes.get(entity.id);
      return narrated === entity.narrated ? entity : { ...entity, narrated };
    }),
  };
}

export function plusMergeStep() {
  const step = mergeAiStep();
  return {
    ...step,
    version: step.version + 5,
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
