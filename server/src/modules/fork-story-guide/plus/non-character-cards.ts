import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { AiRunContext, AiStep, AiStepRequest } from '../../ai-jobs/ai-feature';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { linesUnits, namedLater } from '../../story-guides/pipeline/lines-step';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import { splitWords } from '../../story-guides/pipeline/name-text';
import { profileProblem } from '../../story-guides/pipeline/profiles-step';
import { mergeResult, passageOrder, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';
import type { PlusJoin } from './plus-review';
import { NONFICTION_ENTRY } from './nonfiction-prompts';
import { plusTextResult } from './plus-mode';
import { trimProfile } from './profile-length';
import { cardRequestDump } from './card/card-request-dump';
import { worldCardStep } from './card/world-step';
import { WORLD_NOTES_PER_ROW, worldEvidence } from './card/world-evidence';
import { nonfictionLaterNames } from './text-later-names';
import { strandAnswersDigest, waitForStrands } from './strands-gate';

const CARD_WORDS = 100;
const ROWS_PER_REQUEST = 30;

type CardResult = Omit<StoryProfilesResult, 'dropped'> & {
  dropped: ((StoryProfilesResult['dropped'][number] | (StoryProfilesResult['profiles'][number] & { reason: 'too-short' })) & { names?: string[] })[];
};

interface CardRow {
  entity: number;
  name: string;
  notes: string[];
}

function cardRows(ctx: AiRunContext<StoryGuideSubject>) {
  const text = plusTextResult(ctx);
  const merge = mergeResult(ctx);
  const review = reviewResult(ctx);
  const order = passageOrder(text);
  const passages = new Map(text.passages.map((passage) => [passage.id, passage]));
  const joins = new Map<number, PlusJoin>(review.joins.map((join) => [join.member, join]));
  const kinds = merge.entities.map(entityKind);
  for (const { id, kind } of review.cast) kinds[id] = kind;
  const { units, unitOf } = linesUnits(text);
  const unitRows = new Map<number, Map<number, CardRow>>();
  const eligible = new Set(kinds.flatMap((kind, id) => (kind === 'character' ? [] : [id])));
  for (const entity of merge.entities) {
    const join = joins.get(entity.id);
    const joinOrder = join ? order.get(join.at.passage)! : Infinity;
    for (const { id, passage, note } of worldEvidence(entity, passages)) {
      const joined = join && (join.endOfChapter ? passage.chapter >= join.chapter : order.get(id)! >= joinOrder);
      const target = joined ? join.into : entity.id;
      if (!eligible.has(target)) continue;
      const unit = unitOf.get(id)!;
      let rows = unitRows.get(unit);
      if (!rows) unitRows.set(unit, (rows = new Map()));
      let row = rows.get(target);
      if (!row) rows.set(target, (row = { entity: target, name: merge.entities[target].name, notes: [] }));
      if (row.notes.length >= WORLD_NOTES_PER_ROW) continue;
      if (note) row.notes.push(note);
    }
  }
  return new Map(
    [...unitRows]
      .sort(([a], [b]) => a - b)
      .map(([unit, rows]) => {
        const { through } = units[unit];
        const title = text.chapters.find(({ number }) => number === through.chapter)?.title?.trim();
        return [units[unit].id, { through, index: unit, chapter: title || null, rows: [...rows.values()] }];
      }),
  );
}

function readNonfictionCards(answer: Record<string, unknown>): Map<number, string> | null {
  if (!Array.isArray(answer.cards)) return null;
  const cards = new Map<number, string>();
  for (const item of answer.cards as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { id, entry } = item as Record<string, unknown>;
    if (typeof id === 'number' && Number.isSafeInteger(id) && typeof entry === 'string') cards.set(id, splitWords(entry).join(' '));
  }
  return cards;
}

function nonfictionUpdate(previous: string | undefined, entry: string) {
  if (!entry) return null;
  const text = trimProfile(entry, CARD_WORDS);
  if (text === null) return { text: entry, reason: 'too-long' as const };
  if (previous && splitWords(text).length < 0.6 * splitWords(previous).length) return { text, reason: 'too-short' as const };
  return { text };
}

function nonfictionCardsStep(benchDumpDir?: string): AiStep<StoryGuideSubject> {
  const cache = new WeakMap<object, ReturnType<typeof cardRows>>();
  const laterNames = nonfictionLaterNames();
  function chapters(ctx: AiRunContext<StoryGuideSubject>) {
    const review = reviewResult(ctx);
    let indexed = cache.get(review);
    if (!indexed) cache.set(review, (indexed = cardRows(ctx)));
    return indexed;
  }
  function prepare(ctx: AiRunContext<StoryGuideSubject>, id: string) {
    const unit = chapters(ctx).get(id)!;
    const state = new Map<number, string>();
    const done = ctx.results('cards');
    for (const other of chapters(ctx).keys()) {
      if (other === id) break;
      const result = done.get(other) as CardResult | undefined;
      for (const card of result?.profiles ?? []) state.set(card.entity, card.text);
    }
    return { ...unit, state };
  }
  return {
    id: 'cards',
    version: 12,
    slot: 'fast',
    dependsOn: ['text', 'merge', 'review'],
    optional: true,
    sequential: true,
    units: (ctx) => [...chapters(ctx).keys()].map((id) => ({ id })),
    fingerprint: (ctx, { id }) => {
      const { rows, state } = prepare(ctx, id);
      return hashOf(
        id,
        NONFICTION_ENTRY,
        rows.map(({ entity }) => state.get(entity) ?? null),
      );
    },
    async run(ctx, { id }): Promise<CardResult> {
      const { through, index, chapter, rows, state } = prepare(ctx, id);
      const result: CardResult = { through, profiles: [], dropped: [], rewritten: 0 };
      const later = laterNames(index, textResult(ctx), mergeResult(ctx), storyLexicon(ctx.subject.text.language));
      const dump = benchDumpDir ? cardRequestDump(benchDumpDir, ctx, 'cards', id) : undefined;
      for (let offset = 0; offset < rows.length; offset += ROWS_PER_REQUEST) {
        const batch = rows.slice(offset, offset + ROWS_PER_REQUEST);
        const request: AiStepRequest = {
          system: NONFICTION_ENTRY,
          user: JSON.stringify({
            chapter,
            entries: batch.map(({ entity, name, notes }) => ({ id: entity, name, current: state.get(entity) ?? null, notes })),
          }),
          maxOutputTokens: 9000,
          effort: 'medium',
        };
        const answer = await askForJson(
          dump ? { complete: (prompt) => dump(`world:${offset / ROWS_PER_REQUEST}`, prompt, () => ctx.complete(prompt)) } : ctx,
          request,
          readNonfictionCards,
        );
        for (const { entity, name } of batch) {
          const entry = answer.get(entity);
          if (!entry) continue;
          const previous = state.get(entity);
          const update = nonfictionUpdate(previous, entry);
          if (!update || update.text === previous) continue;
          const change = { entity, name, text: update.text };
          const reason = update.reason ?? profileProblem(update.text, later)?.reason;
          const names = reason === 'names-later-entity' ? namedLater(update.text, later) : [];
          if (reason) result.dropped.push({ ...change, reason, ...(names.length > 0 && { names }) });
          else result.profiles.push(change);
        }
      }
      return result;
    },
  };
}

export function nonCharacterCardsStep(benchFocus: readonly string[] = [], benchDumpDir?: string): AiStep<StoryGuideSubject> {
  const nonfiction = nonfictionCardsStep(benchDumpDir);
  const world = worldCardStep(benchFocus, benchDumpDir);
  const select = (ctx: AiRunContext<StoryGuideSubject>) => (plusTextResult(ctx).mode === 'nonfiction' ? nonfiction : world);
  return {
    ...nonfiction,
    version: nonfiction.version + 17,
    dependsOn: [...nonfiction.dependsOn, 'names'],
    prepare: (ctx) => waitForStrands(ctx),
    units: (ctx) => select(ctx).units(ctx),
    fingerprint: (ctx, unit) => {
      const step = select(ctx);
      const own = step.fingerprint(ctx, unit);
      return step === nonfiction ? own : hashOf(own, strandAnswersDigest(ctx));
    },
    run: (ctx, unit) => select(ctx).run(ctx, unit),
  };
}
