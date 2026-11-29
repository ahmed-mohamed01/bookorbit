import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { AiRunContext, AiStep, AiStepRequest } from '../../ai-jobs/ai-feature';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { laterNames, linesUnits } from '../../story-guides/pipeline/lines-step';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import { splitWords } from '../../story-guides/pipeline/name-text';
import { profileProblem } from '../../story-guides/pipeline/profiles-step';
import { mergeResult, passageOrder, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';
import type { PlusJoin } from './plus-review';
import { nonfictionDescribe } from './nonfiction-prompts';
import { plusTextResult } from './plus-mode';
import { trimProfile } from './profile-length';
import { worldCardStep } from './card/world-step';
import { WORLD_NOTES_PER_ROW, worldEvidence } from './card/world-evidence';

const CARD_WORDS = 60;
const ROWS_PER_REQUEST = 30;

const nonfictionCardSystem =
  nonfictionDescribe(CARD_WORDS) +
  'Write two parts, a definition of what this entry means as the book uses it and "inBook", the book’s claim or stance when stated. ' +
  'Set "defines" to true only if the evidence from this chapter itself defines or redefines the entry. ' +
  'Always write a definition for the first card. With a current card, preserve the definition unless "defines" is true, and update only "inBook" otherwise. ' +
  'Preserve relevant points from the current card and distinguish cited views from the book’s own stance. ' +
  'Use an empty string for an unstated stance or to carry forward an unchanged definition. ' +
  'The two parts together may use at most 60 words. Return JSON only as {"cards":[{"id":123,"definition":"...","inBook":"...","defines":false}]}.';

interface CardParts {
  definition: string;
  inBook: string;
}

type CardResult = Omit<StoryProfilesResult, 'dropped'> & {
  dropped: (StoryProfilesResult['dropped'][number] | (StoryProfilesResult['profiles'][number] & { reason: 'too-short' }))[];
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
      .map(([unit, rows]) => [units[unit].id, { through: units[unit].through, index: unit, rows: [...rows.values()] }]),
  );
}

function readNonfictionCards(answer: Record<string, unknown>): Map<number, CardParts & { defines: boolean }> | null {
  if (!Array.isArray(answer.cards)) return null;
  const cards = new Map<number, CardParts & { defines: boolean }>();
  for (const item of answer.cards as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { id, definition, inBook, defines } = item as Record<string, unknown>;
    if (
      typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      typeof definition === 'string' &&
      typeof inBook === 'string' &&
      typeof defines === 'boolean'
    ) {
      cards.set(id, { definition: splitWords(definition).join(' '), inBook: splitWords(inBook).join(' '), defines });
    }
  }
  return cards;
}

function cardParts(text: string): CardParts {
  const [definition, inBook = ''] = text.split('\n\n', 2);
  return { definition, inBook };
}

function nonfictionUpdate(previous: string | undefined, card: CardParts & { defines: boolean }) {
  const current = previous === undefined ? undefined : cardParts(previous);
  const definition = (card.defines || !current ? card.definition : '') || current?.definition;
  if (!definition) return null;
  const remaining = CARD_WORDS - splitWords(definition).length;
  const inBook = card.inBook || current?.inBook || '';
  const stance = remaining >= 0 ? trimProfile(inBook, remaining) : null;
  const text = [definition, stance ?? inBook].filter(Boolean).join('\n\n');
  if (stance === null) return { text, reason: 'too-long' as const };
  if (previous && splitWords(text).length < 0.6 * splitWords(previous).length) return { text, reason: 'too-short' as const };
  return { text };
}

function nonfictionCardsStep(): AiStep<StoryGuideSubject> {
  const cache = new WeakMap<object, ReturnType<typeof cardRows>>();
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
    version: 6,
    slot: 'fast',
    dependsOn: ['text', 'merge', 'review'],
    optional: true,
    sequential: true,
    units: (ctx) => [...chapters(ctx).keys()].map((id) => ({ id })),
    fingerprint: (ctx, { id }) => {
      const { rows, state } = prepare(ctx, id);
      return hashOf(
        id,
        rows.map(({ entity }) => state.get(entity) ?? null),
      );
    },
    async run(ctx, { id }): Promise<CardResult> {
      const { through, index, rows, state } = prepare(ctx, id);
      const result: CardResult = { through, profiles: [], dropped: [], rewritten: 0 };
      const later = laterNames(index, textResult(ctx), mergeResult(ctx), storyLexicon(ctx.subject.text.language));
      for (let offset = 0; offset < rows.length; offset += ROWS_PER_REQUEST) {
        const batch = rows.slice(offset, offset + ROWS_PER_REQUEST);
        const request: AiStepRequest = {
          system: nonfictionCardSystem,
          user: JSON.stringify(
            batch.map(({ entity, name, notes }) => {
              const previous = state.get(entity);
              const current = previous === undefined ? null : cardParts(previous);
              return { id: entity, name, current, notes };
            }),
          ),
          maxOutputTokens: 6000,
          effort: 'medium',
        };
        const answer = await askForJson(ctx, request, readNonfictionCards);
        for (const { entity, name } of batch) {
          const card = answer.get(entity);
          if (!card) continue;
          const previous = state.get(entity);
          const update = nonfictionUpdate(previous, card);
          if (!update || update.text === previous) continue;
          const change = { entity, name, text: update.text };
          const reason = update.reason ?? profileProblem(update.text, later)?.reason;
          if (reason) result.dropped.push({ ...change, reason });
          else result.profiles.push(change);
        }
      }
      return result;
    },
  };
}

export function nonCharacterCardsStep(benchFocus: readonly string[] = []): AiStep<StoryGuideSubject> {
  const nonfiction = nonfictionCardsStep();
  const world = worldCardStep(benchFocus);
  const select = (ctx: AiRunContext<StoryGuideSubject>) => (plusTextResult(ctx).mode === 'nonfiction' ? nonfiction : world);
  return {
    ...nonfiction,
    version: nonfiction.version + 8,
    dependsOn: [...nonfiction.dependsOn, 'names', 'profiles'],
    units: (ctx) => select(ctx).units(ctx),
    fingerprint: (ctx, unit) => select(ctx).fingerprint(ctx, unit),
    run: (ctx, unit) => select(ctx).run(ctx, unit),
  };
}
