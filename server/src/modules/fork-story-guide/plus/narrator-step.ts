import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiJobPause, type AiRunContext, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { parseJsonReply } from '../../story-guides/pipeline/json-reply';
import { nameKey, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { mergeResult, passageById, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { applyNarration, narratorVotes, resolveNarration, type NarrationLedger, type NarratorVerdict } from './narrator-ledger';
import type { PlusMergeResult } from './plus-merge';
import type { PlusReviewResult } from './plus-review';

const SYSTEM = `Decide when a reader can use the names of one first-person character. The opening and naming sentences are evidence from one book. Use only this evidence.
Set knownFromStart to true when the opening character clearly already knows their identity and the book simply has not given their name. Set discovery to true when learning the name or revealing who the character is is a plot point. When unsure, use false for knownFromStart.
Set selfName to the name the character calls themself in their own narration when it differs from the name most other characters call them. Others may also use it. Use null when the character has only one name, or when the other name is just a short form, full form, title or nickname that the character does not use for themself. Set selfNameShared to true when any other character says the selfName, false when only the character uses it. List the remaining grounded names in otherNames, with the name most people in the story use first. Use only candidate spellings. A selfName never replaces the public name before it is introduced.
Return JSON only: {"knownFromStart":false,"discovery":false,"selfName":null,"selfNameShared":false,"otherNames":[]}`;

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const nameWords = new RegExp(`${WORD_CHAR}+`, 'gu');
type Context = AiRunContext<StoryGuideSubject>;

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

export function narratorStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePlus');
  const requests = new WeakMap<PlusReviewResult, { prompt: AiStepRequest; candidates: Map<string, string> } | null>();
  function prepare(ctx: Context) {
    const merge = mergeResult(ctx) as PlusMergeResult;
    const review = reviewResult(ctx) as PlusReviewResult;
    if (requests.has(review)) return requests.get(review);
    const raw = merge.rawNarration;
    if (!raw) return undefined;
    const { first, single } = narratorVotes(raw, merge, review);
    if (single === undefined || !first || first.name) {
      requests.set(review, null);
      return null;
    }
    const text = textResult(ctx);
    const opening = (passageById(text, first.passage).text.match(/\S+/gu) ?? []).slice(0, 300).join(' ').slice(0, 2000);
    const passageText = new Map(text.passages.map(({ id, text }) => [id, text]));
    const byPassage = new Map<string, Intl.Segments>();
    const candidates = new Map<string, string>();
    const evidence: { name: string; sentence: string }[] = [];
    let budget = 4400;
    const ranked = [...raw.candidates].sort((a, b) => Number(Boolean(b.primary || b.privateAt)) - Number(Boolean(a.primary || a.privateAt)));
    for (const { name, at } of ranked) {
      const prose = passageText.get(at.passage)!;
      let segments = byPassage.get(at.passage);
      if (!segments) byPassage.set(at.passage, (segments = sentences.segment(prose)));
      const sentence = segments.containing(at.offset);
      if (!sentence) continue;
      const start = Math.max(sentence.index, at.offset - 180);
      const excerpt = prose.slice(start, Math.min(start + 420, sentence.index + sentence.segment.length)).trim();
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
    version: 2,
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
      logger.log(`[story_guide.plus_narrator] [start] ${ids} candidates=${input.candidates.size} - deciding narrator naming`);
      try {
        let result: NarratorVerdict | null = null;
        for (let attempt = 0; attempt < 2 && !result; attempt++) {
          try {
            const reply = await ctx.complete(input.prompt);
            result = readVerdict(parseJsonReply(reply.text), input.candidates);
          } catch (error) {
            if (attempt === 1 || error instanceof AiJobPause || ctx.signal.aborted) throw error;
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
        if (error instanceof AiJobPause || ctx.signal.aborted) throw error;
        return null;
      }
    },
  };
}

export function identityStep(): AiStep<StoryGuideSubject> {
  return {
    id: 'identity',
    version: 5,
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
  const cache = new WeakMap<NarrationLedger, { merge: ReadonlyMap<string, unknown>; review: ReadonlyMap<string, unknown> }>();
  return <T extends Context>(ctx: T): T => {
    const ledger = ctx.results('identity').get('book') as NarrationLedger | undefined;
    if (!ledger) return ctx;
    let view = cache.get(ledger);
    if (!view) {
      const { merge, review } = applyNarration(mergeResult(ctx) as PlusMergeResult, reviewResult(ctx) as PlusReviewResult, ledger, textResult(ctx));
      view = { merge: new Map([['book', merge]]), review: new Map([['cast', review]]) };
      cache.set(ledger, view);
    }
    const { merge, review } = view;
    return { ...ctx, results: (id) => (id === 'merge' ? merge : id === 'review' ? review : ctx.results(id)) };
  };
}
