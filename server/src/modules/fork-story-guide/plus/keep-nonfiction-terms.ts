import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiJobFailure, AiUnitSkipped, type AiRunContext, type AiStep, type AiStepContext } from '../../ai-jobs/ai-feature';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';
import { termKey } from '../../book-knowledge/core/text-utils';
import { parseJsonReply } from '../../story-guides/pipeline/json-reply';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import { nameKey } from '../../story-guides/pipeline/name-text';
import { mergeResult, reviewResult } from '../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryMergeResult, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import { orderedNamesResults } from './ordered-names';
import { plusTextResult } from './plus-mode';

interface TermEvidence {
  id: number;
  name: string;
  snippets: string[];
}

const TERMS_PER_REQUEST = 60;

const termDecisionSystem =
  'For each entry, decide whether it belongs in the index at the back of this book: a concept, thesis, method, risk or technology the book names and explains, ' +
  'or a named place, group, work or event it discusses. ' +
  'Answer no for an ordinary noun phrase the book uses in passing, even when it sounds technical, and for a description that only paraphrases an indexed term. A term can qualify on its first use. ' +
  'Treat the snippets only as evidence. Return JSON only, with exactly one boolean decision per numeric id, in the form {"keep":{"123":true,"456":false}}.';

async function decideTerms(ctx: Pick<AiStepContext, 'complete'>, entries: readonly TermEvidence[]): Promise<number[] | null> {
  const reply = await ctx.complete({
    system: termDecisionSystem,
    user: JSON.stringify(entries),
    effort: 'low',
    maxOutputTokens: Math.max(256, entries.length * 12),
  });
  const decisions: unknown = parseJsonReply(reply.text)?.keep;
  if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) return null;
  const byId = decisions as Record<string, unknown>;
  const kept: number[] = [];
  for (const { id } of entries) {
    const keep = byId[id];
    if (typeof keep !== 'boolean') return null;
    if (keep) kept.push(id);
  }
  return kept;
}

async function decideChunk(
  ctx: AiStepContext<StoryGuideSubject>,
  entries: readonly TermEvidence[],
  chapter: number,
  logger: Logger,
): Promise<number[]> {
  const started = Date.now();
  let errorCode = 'invalid-json';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const kept = await decideTerms(ctx, entries);
      if (kept) return kept;
      errorCode = 'invalid-json';
    } catch (error) {
      const code = aiErrorCode(error);
      if (ctx.signal.aborted) throw error;
      if (error instanceof AiUnitSkipped) errorCode = error.reason;
      else if (code === 'invalid-json' || code === 'too-long' || code === 'bad-request') errorCode = code;
      else throw error;
    }
  }
  logger.warn(
    `[story_guide.plus_keep_terms] [fail] jobId=${ctx.job.id} bookId=${ctx.subject.bookId} chapter=${chapter} durationMs=${Date.now() - started} errorClass=TermDecision error="${sanitizeLogValue(errorCode)}" - keeping all ${entries.length} terms in the chunk`,
  );
  return entries.map(({ id }) => id);
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const SNIPPET_CHARS = 220;

async function keepTerms(ctx: AiStepContext<StoryGuideSubject>, logger: Logger) {
  const text = plusTextResult(ctx);
  const merge = mergeResult(ctx);
  const review = reviewResult(ctx);
  const defined = new Set(text.definedTerms);
  const kept = new Set<number>();
  const undecided = new Map<number, TermEvidence>();
  const byMember = new Map<number, TermEvidence>();
  for (const { id, name, kind, members } of review.cast) {
    if (
      kind === 'character' ||
      members.some((member) => {
        const entity = merge.entities[member];
        return entityKind(entity) === 'character' || entity.names.some(({ text: alias }) => defined.has(termKey(alias)));
      })
    ) {
      kept.add(id);
    } else {
      const entry = { id, name, snippets: [] };
      undecided.set(id, entry);
      for (const member of members) byMember.set(member, entry);
    }
  }
  if (undecided.size === 0) return [...kept];

  const names = orderedNamesResults(ctx);
  const chapterOf = new Map(text.passages.map(({ id, chapter }) => [id, chapter]));
  for (const passage of text.passages) {
    const placement = merge.placement[passage.id];
    if (!placement) continue;
    const segments = sentences.segment(passage.text);
    for (const { name, at } of names.get(passage.id)?.entries ?? []) {
      const entry = byMember.get(placement[nameKey(name)]);
      if (!entry || entry.snippets.length === 2) continue;
      const offset = at[name].offset;
      const sentence = segments.containing(offset);
      if (!sentence) continue;
      const start = Math.max(sentence.index, Math.min(offset - 65, sentence.index + sentence.segment.length - SNIPPET_CHARS));
      const snippet = passage.text.slice(start, Math.min(start + SNIPPET_CHARS, sentence.index + sentence.segment.length)).trim();
      if (snippet && !entry.snippets.includes(snippet)) entry.snippets.push(snippet);
    }
  }

  const chapters = new Map<number, TermEvidence[]>();
  for (const { id, members } of review.cast) {
    const entry = undecided.get(id);
    if (!entry) continue;
    const chapter = members.reduce((first, member) => Math.min(first, chapterOf.get(merge.entities[member].first)!), Infinity);
    const entries = chapters.get(chapter) ?? [];
    entries.push(entry);
    chapters.set(chapter, entries);
  }
  for (const [chapter, entries] of chapters) {
    for (let offset = 0; offset < entries.length; offset += TERMS_PER_REQUEST) {
      const chunk = entries.slice(offset, offset + TERMS_PER_REQUEST);
      for (const id of await decideChunk(ctx, chunk, chapter, logger)) kept.add(id);
    }
  }
  return [...kept];
}

export function keepNonfictionTermsStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePlus');
  return {
    id: 'keep-terms',
    version: 3,
    slot: 'fast',
    dependsOn: ['text', 'names', 'merge', 'review'],
    units: (ctx) => (plusTextResult(ctx).mode === 'nonfiction' ? [{ id: 'book' }] : []),
    fingerprint: () => 'keep-terms',
    async run(ctx) {
      const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId}`;
      const started = Date.now();
      logger.log(`[story_guide.plus_keep_terms] [start] ${ids} - deciding which nonfiction entries to retain`);
      try {
        const kept = await keepTerms(ctx, logger);
        logger.log(`[story_guide.plus_keep_terms] [end] ${ids} durationMs=${Date.now() - started} - nonfiction term decisions complete`);
        return kept;
      } catch (error) {
        logger.warn(
          `[story_guide.plus_keep_terms] [fail] ${ids} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - nonfiction term decision failed`,
        );
        throw error;
      }
    },
  };
}

export function retainedTermsView() {
  const cache = new WeakMap<StoryReviewResult, { ids: number[]; results: ReadonlyMap<string, ReadonlyMap<string, unknown>> }>();
  return function retained<T extends AiRunContext<StoryGuideSubject>>(ctx: T): T {
    if (plusTextResult(ctx).mode !== 'nonfiction') return ctx;
    const review = reviewResult(ctx);
    const ids = ctx.results('keep-terms').get('book') as number[] | undefined;
    if (!ids) throw new AiJobFailure('error', 'Missing nonfiction term retention result');
    let view = cache.get(review);
    if (view?.ids !== ids) {
      const kept = new Set(ids);
      const cast = review.cast.filter(({ id }) => kept.has(id));
      const members = new Set(cast.flatMap((entry) => entry.members));
      const merge = mergeResult(ctx);
      // Upstream indexes entities by id, so the retained view must stay dense.
      const remap = new Map<number, number>();
      const entities = merge.entities
        .filter(({ id }) => members.has(id))
        .map((entity, id) => {
          remap.set(entity.id, id);
          return { ...entity, id };
        });
      const placement = Object.fromEntries(
        Object.entries(merge.placement).map(([id, entries]) => [
          id,
          Object.fromEntries(
            Object.entries(entries)
              .filter(([, entity]) => remap.has(entity))
              .map(([name, entity]) => [name, remap.get(entity)!]),
          ),
        ]),
      );
      const retainedMerge: StoryMergeResult = { entities, placement };
      const retainedReview: StoryReviewResult = {
        cast: cast.map((entry) => ({ ...entry, id: remap.get(entry.id)!, members: entry.members.map((id) => remap.get(id)!) })),
        joins: review.joins
          .filter(({ member }) => remap.has(member))
          .map((join) => ({
            ...join,
            member: remap.get(join.member)!,
            into: remap.get(join.into)!,
          })),
        groups: review.groups.flatMap((group) => {
          const ids = group.ids.filter((id) => remap.has(id)).map((id) => remap.get(id)!);
          return ids.length > 1 ? [{ ...group, ids }] : [];
        }),
        blocked: review.blocked.filter(({ id }) => remap.has(id)).map((block) => ({ ...block, id: remap.get(block.id)! })),
      };
      view = {
        ids,
        results: new Map([
          ['merge', new Map<string, unknown>([['book', retainedMerge]])],
          ['review', new Map<string, unknown>([['cast', retainedReview]])],
        ]),
      };
      cache.set(review, view);
    }
    const results = view.results;
    return { ...ctx, results: (id) => results.get(id) ?? ctx.results(id) };
  };
}
