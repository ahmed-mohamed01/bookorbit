import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiJobPause, type AiRunContext, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { AiOutsideHours } from '../../ai-jobs/ai-job-runner.service';
import { parseJsonReply } from '../../story-guides/pipeline/json-reply';
import { nameKey, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { mergeResult, passageById, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { applyNarration, narratorVotes, resolveNarration, returningNarration, type NarrationLedger, type NarratorVerdict } from './narrator-ledger';
import type { PlusMergeResult } from './plus-merge';
import type { PlusReviewResult } from './plus-review';

const SYSTEM = `Decide when a reader can use the names of one first-person character. The opening and naming sentences are evidence from one book. Use only this evidence.
Set knownFromStart to true when the opening character clearly already knows their identity and the book simply has not given their name. Set discovery to true when learning the name or revealing who the character is is a plot point. When unsure, use false for knownFromStart.
Set selfName to the name the character calls themself in their own narration when it differs from the name most other characters call them. Others may also use it. Use null when the character has only one name, or when the other name is just a short form, full form, title or nickname that the character does not use for themself. Set selfNameShared to true when any other character says the selfName, false when only the character uses it. List the remaining grounded names in otherNames, with the name most people in the story use first. Use only candidate spellings. A selfName never replaces the public name before it is introduced.
Return JSON only: {"knownFromStart":false,"discovery":false,"selfName":null,"selfNameShared":false,"otherNames":[]}`;

const SPLIT_SYSTEM = `Each name below was read as the first-person narrator ("I") of some passages in one book. Decide which names belong to the same person. Group names only when the excerpts show that one narrator is called by different names, for example by different peoples or after a change of name or title. A character who narrates only a few separate chapters, such as an interlude, a diary, a letter or a story within the story, is a different narrator. When unsure, keep the names apart.
Return JSON only: {"same":[["name","name"]]} with each group of two or more names that are one narrator, or {"same":[]}.`;

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const nameWords = new RegExp(`${WORD_CHAR}+`, 'gu');
type Context = AiRunContext<StoryGuideSubject>;

interface NarratorRequest {
  prompt: AiStepRequest;
  candidates: Map<string, string>;
  splitHeads?: Map<string, { head: number; count: number }>;
}

function readGroups(answer: Record<string, unknown> | null, heads: ReadonlyMap<string, { head: number; count: number }>): number[] | null {
  if (!Array.isArray(answer?.same)) return null;
  let best: { heads: number[]; count: number } | undefined;
  for (const group of answer.same) {
    if (!Array.isArray(group)) return null;
    const members = new Map<number, number>();
    for (const name of group) {
      const known = typeof name === 'string' ? heads.get(nameKey(name)) : undefined;
      if (known) members.set(known.head, known.count);
    }
    const count = [...members.values()].reduce((sum, value) => sum + value, 0);
    if (members.size > 1 && (!best || count > best.count)) best = { heads: [...members.keys()], count };
  }
  return best?.heads ?? [];
}

function spread<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  return Array.from({ length: limit }, (_, i) => items[Math.round((i * (items.length - 1)) / (limit - 1))]);
}

function readVerdict(answer: Record<string, unknown> | null, candidates: ReadonlyMap<string, string>): NarratorVerdict | null {
  if (typeof answer?.knownFromStart !== 'boolean' || typeof answer.discovery !== 'boolean') return null;
  const knownName = (value: unknown) => (typeof value === 'string' ? candidates.get(nameKey(value)) : undefined);
  const proposed = knownName(answer.selfName);
  const names = (Array.isArray(answer.otherNames) ? answer.otherNames : []).map(knownName);
  const otherNames = [...new Set(names.filter((name): name is string => name !== undefined && name !== proposed))];
  let selfName = proposed ?? null;
  if (selfName) {
    const own = nameKey(selfName);
    const publicName = nameKey(otherNames[0] ?? '');
    const publicWords: string[] = publicName.match(nameWords) ?? [];
    if (!publicName || own.startsWith(publicName) || publicName.startsWith(own) || own.match(nameWords)?.some((word) => publicWords.includes(word))) {
      selfName = null;
    }
  }
  return {
    knownFromStart: answer.knownFromStart,
    discovery: answer.discovery,
    selfName,
    selfNameShared: selfName !== null && answer.selfNameShared === true,
    otherNames,
  };
}

/** The run stops here and comes back later, so this must not be stored as an answer. */
function endsRun(error: unknown): boolean {
  return error instanceof AiJobPause || error instanceof AiOutsideHours;
}

export function narratorStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePlus');
  const requests = new WeakMap<PlusReviewResult, NarratorRequest | null>();
  function prepare(ctx: Context): NarratorRequest | null | undefined {
    const merge = mergeResult(ctx) as PlusMergeResult;
    const review = reviewResult(ctx) as PlusReviewResult;
    if (requests.has(review)) return requests.get(review);
    const raw = merge.rawNarration;
    if (!raw) return undefined;
    const { first, lead, split } = narratorVotes(raw, merge, review);
    if (!first || (!split.length && (lead === undefined || first.name))) {
      requests.set(review, null);
      return null;
    }
    const text = textResult(ctx);
    const opening = (passageById(text, first.passage).text.match(/\S+/gu) ?? []).slice(0, 300).join(' ').slice(0, 2000);
    const passageText = new Map(text.passages.map(({ id, text }) => [id, text]));
    const byPassage = new Map<string, Intl.Segments>();
    const candidates = new Map<string, string>();
    const excerptAt = (passage: string, offset: number) => {
      const prose = passageText.get(passage)!;
      let segments = byPassage.get(passage);
      if (!segments) byPassage.set(passage, (segments = sentences.segment(prose)));
      const sentence = segments.containing(offset);
      if (!sentence) return '';
      const start = Math.max(sentence.index, offset - 180);
      return prose.slice(start, Math.min(start + 420, sentence.index + sentence.segment.length)).trim();
    };
    if (split.length) {
      const splitHeads = new Map<string, { head: number; count: number }>();
      const names = split.map(({ head, count, name, readings }) => {
        const candidate = name.slice(0, 160);
        splitHeads.set(nameKey(candidate), { head, count });
        return {
          name: candidate,
          readings: count,
          excerpts: spread(readings, 3)
            .map(({ passage, offset }) => excerptAt(passage, offset))
            .filter(Boolean),
        };
      });
      const input = {
        candidates,
        splitHeads,
        prompt: { system: SPLIT_SYSTEM, user: JSON.stringify({ names }), effort: 'low', maxOutputTokens: 300 } satisfies AiStepRequest,
      };
      requests.set(review, input);
      return input;
    }
    const evidence: { name: string; sentence: string }[] = [];
    let budget = 4400;
    const ranked = [...raw.candidates].sort((a, b) => Number(Boolean(b.primary || b.privateAt)) - Number(Boolean(a.primary || a.privateAt)));
    for (const { name, at } of ranked) {
      const excerpt = excerptAt(at.passage, at.offset);
      if (!excerpt) continue;
      budget -= name.length + excerpt.length + 26;
      if (budget < 0) break;
      candidates.set(nameKey(name), name);
      evidence.push({ name, sentence: excerpt });
    }
    const result = {
      candidates,
      prompt: { system: SYSTEM, user: JSON.stringify({ opening, names: evidence }), effort: 'low', maxOutputTokens: 300 } satisfies AiStepRequest,
    };
    requests.set(review, result);
    return result;
  }

  return {
    id: 'pov-naming',
    version: 3,
    slot: 'careful',
    dependsOn: ['text', 'merge', 'review'],
    optional: true,
    units: (ctx) => (prepare(ctx) ? [{ id: 'book' }] : []),
    fingerprint: (ctx) => hashOf(prepare(ctx)?.prompt),
    async run(ctx) {
      const input = prepare(ctx);
      if (!input) return null;
      const start = Date.now();
      const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId}`;
      logger.log(
        `[story_guide.plus_narrator] [start] ${ids} candidates=${input.splitHeads?.size ?? input.candidates.size} - deciding narrator naming`,
      );
      try {
        let result: NarratorVerdict | null = null;
        const attempts = input.splitHeads ? 1 : 2;
        for (let attempt = 0; attempt < attempts && !result; attempt++) {
          try {
            const reply = await ctx.complete(input.prompt);
            const answer = parseJsonReply(reply.text);
            if (!input.splitHeads) result = readVerdict(answer, input.candidates);
            else {
              const sameHeads = reply.finish === 'stop' ? readGroups(answer, input.splitHeads) : null;
              if (sameHeads?.length) result = { knownFromStart: false, discovery: false, selfName: null, otherNames: [], sameHeads };
              else if (sameHeads) {
                logger.log(`[story_guide.plus_narrator] [end] ${ids} durationMs=${Date.now() - start} joined=0 - narrator names kept separate`);
                return null;
              }
            }
          } catch (error) {
            if (attempt === attempts - 1 || endsRun(error) || ctx.signal.aborted) throw error;
          }
        }
        if (!result) {
          logger.warn(
            `[story_guide.plus_narrator] [fail] ${ids} durationMs=${Date.now() - start} errorClass=InvalidAnswer error="invalid narrator decision" - narrator naming is unknown`,
          );
          return null;
        }
        logger.log(
          `[story_guide.plus_narrator] [end] ${ids} durationMs=${Date.now() - start} knownFromStart=${result.knownFromStart} discovery=${result.discovery} - narrator naming decided`,
        );
        return result;
      } catch (error) {
        const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        logger.warn(
          `[story_guide.plus_narrator] [fail] ${ids} durationMs=${Date.now() - start} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${message}" - narrator naming is unknown`,
        );
        if (endsRun(error) || ctx.signal.aborted) throw error;
        return null;
      }
    },
  };
}

export function identityStep(): AiStep<StoryGuideSubject> {
  return {
    id: 'identity',
    version: 7,
    slot: null,
    dependsOn: ['text', 'merge', 'review', 'pov-naming'],
    units: (ctx) => ((mergeResult(ctx) as PlusMergeResult).rawNarration?.passages.some(({ firstPerson }) => firstPerson) ? [{ id: 'book' }] : []),
    fingerprint: (ctx) => hashOf(ctx.subject.text.language),
    run: (ctx) =>
      Promise.resolve(
        resolveNarration(
          textResult(ctx),
          mergeResult(ctx) as PlusMergeResult,
          reviewResult(ctx) as PlusReviewResult,
          ctx.results('pov-naming').get('book') as NarratorVerdict | undefined,
          ctx.subject.text.language,
        ),
      ),
  };
}

export function narratedView() {
  type View = { merge: ReadonlyMap<string, unknown>; review: ReadonlyMap<string, unknown> };
  const local = new WeakMap<NarrationLedger, View>();
  const carried = new WeakMap<NarrationLedger, View>();
  return <T extends Context>(ctx: T, returning = false): T => {
    const cache = returning ? carried : local;
    const ledger = ctx.results('identity').get('book') as NarrationLedger | undefined;
    if (!ledger) return ctx;
    let view = cache.get(ledger);
    if (!view) {
      const { merge, review } = applyNarration(
        mergeResult(ctx) as PlusMergeResult,
        reviewResult(ctx) as PlusReviewResult,
        returning ? returningNarration(ledger) : ledger,
        textResult(ctx),
      );
      view = { merge: new Map([['book', merge]]), review: new Map([['cast', review]]) };
      cache.set(ledger, view);
    }
    const { merge, review } = view;
    return { ...ctx, results: (id) => (id === 'merge' ? merge : id === 'review' ? review : ctx.results(id)) };
  };
}
