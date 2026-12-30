import { Logger } from '@nestjs/common';
import type { AiJobSkipReason, StoryGuideEntityKind } from '@bookorbit/types';
import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import { aiErrorCode, aiErrorSpent } from '../../../ai-jobs/ai-jobs.ports';
import { AiUnitSkipped, type AiRunContext, type AiStepContext, type AiStepRequest } from '../../../ai-jobs/ai-feature';
import { askForJson } from '../../../story-guides/pipeline/json-reply';
import { laterNames, linesUnits } from '../../../story-guides/pipeline/lines-step';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import { entityKind } from '../../../story-guides/pipeline/merge-step';
import { mergeResult, reviewResult } from '../../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { TextStepResult } from '../../../story-guides/pipeline/text-step';
import { strandTimeline } from '../strands';
import { narrationIndex, type PlusNarratorReview } from '../narrator-ledger';
import { plusTextResult } from '../plus-mode';
import { seriesIdentity } from '../series/series-identity';
import { seedReplay } from '../series/series-replay';
import type { PlusJoin } from '../plus-review';
import { guiseRows } from './guise-rows';
import { cardRequestDump } from './card-request-dump';
import { cardTier, hasPortrait } from './card-fields';
import { CardReplay, cardFactWindow, type CardNames, type CardReplayBook, type CardRow, type CardState, type CardUnitResult } from './card-state';

const logger = new Logger('StoryGuidePlus');

export function cardBookIndex(text: TextStepResult, merge: ReturnType<typeof mergeResult>, review: ReturnType<typeof reviewResult>) {
  const narration = narrationIndex(text, merge, review as PlusNarratorReview);
  const { units, unitOf } = linesUnits(text);
  const passages = units.map(() => [] as TextStepResult['passages']);
  const lastByChapter = new Map(units.map(({ index, through }) => [through.chapter, index]));
  for (const passage of text.passages) passages[unitOf.get(passage.id)!].push(passage);
  const joinOf = new Map(
    review.joins.map((join: PlusJoin) => [
      join.member,
      { ...join, unit: (join.endOfChapter ? lastByChapter.get(join.chapter) : unitOf.get(join.at.passage))! },
    ]),
  );
  const votes = new Set((review as PlusNarratorReview).narration?.identity?.members);
  const joins = units.map(() => new Map<number, NonNullable<CardRow['joined']>>());
  for (const join of joinOf.values()) {
    if (votes.has(join.member) && !merge.entities[join.member].passages.some((passage) => unitOf.get(passage)! < join.unit)) continue;
    const group = joins[join.unit].get(join.into) ?? [];
    group.push({ id: join.member, name: merge.entities[join.member].name });
    joins[join.unit].set(join.into, group);
  }
  const route = (id: number, unit: number) => {
    const join = joinOf.get(id);
    return join && join.unit <= unit ? join.into : id;
  };
  const kinds: StoryGuideEntityKind[] = merge.entities.map(entityKind);
  const counts = merge.entities.map((entity) => new Set(entity.passages).size);
  for (const { id, members, kind } of review.cast) {
    kinds[id] = kind;
    counts[id] = new Set(members.flatMap((member) => merge.entities[member].passages)).size;
  }
  // An entry whose notes disagree on what it is (a god and the landing named for her) needs a card
  // written from all its notes; its first note alone would describe only one of the two.
  const mixed = (id: number) => new Set(merge.entities[id].kinds.map(({ kind }) => kind)).size > 1;
  const narrated = new Set((review as PlusNarratorReview).narration?.decisions.flatMap(({ entity }) => (entity === undefined ? [] : [entity])));
  const tiers = kinds.map((kind, id) => {
    const tier = cardTier(kind, counts[id], text.passages.length);
    if (tier === 'line' && narrated.has(id)) return 'brief';
    return tier === 'line' && kind !== 'character' && mixed(id) ? 'brief' : tier;
  });
  const named = units.map(() => new Set<number>());
  for (const entity of merge.entities) {
    for (const passage of entity.passages) {
      const unit = unitOf.get(passage);
      if (unit !== undefined) named[unit].add(route(entity.id, unit));
    }
  }
  for (const { index } of units) for (const id of narration.entities(index)) named[index].add(id);
  const guises = guiseRows(text, merge, review, unitOf, lastByChapter);
  const spellings = new Map<string, { id: number; from: number }[]>();
  for (const entity of merge.entities) {
    for (const { key, at } of entity.names) {
      const from = unitOf.get(at.passage);
      if (from === undefined) continue;
      const entries = spellings.get(key) ?? [];
      entries.push({ id: entity.id, from });
      spellings.set(key, entries);
    }
  }
  const bondKey = (unit: number) => {
    const owners = new Map<number, Set<number>>();
    for (const link of guises.links) {
      if (link.unit > unit || guises.marks.get(link.guise)?.type !== 'persona') continue;
      const targets = owners.get(route(link.guise, unit)) ?? new Set<number>();
      targets.add(route(link.of, unit));
      owners.set(route(link.guise, unit), targets);
    }
    const resolved = new Map<string, string>();
    return (name: string) => {
      const key = nameKey(name);
      const cached = resolved.get(key);
      if (cached !== undefined) return cached;
      const ids = new Set(
        (spellings.get(key) ?? [])
          .filter(({ from }) => from <= unit)
          .map(({ id }) => {
            const target = route(id, unit);
            const wearers = owners.get(target);
            return wearers?.size === 1 ? [...wearers][0] : target;
          }),
      );
      const result = ids.size === 1 ? `#${[...ids][0]}` : key;
      resolved.set(key, result);
      return result;
    };
  };
  return { units, unitOf, passages, joins, joinOf, route, kinds, tiers, named, bondKey, narration, ...guises };
}

export function cardContext() {
  const indexes = new WeakMap<object, ReturnType<typeof cardBookIndex> & Pick<CardReplayBook, 'seedOpenings' | 'seedEvents'>>();
  const strands = strandTimeline();
  const nameCheckers = new WeakMap<object, ReturnType<typeof cardNameChecker>>();
  const timelines = new WeakMap<object, { index: object; timeline: ReturnType<typeof cardTimeline> }>();
  return (ctx: AiRunContext<StoryGuideSubject>) => {
    const text = plusTextResult(ctx);
    const merge = mergeResult(ctx);
    const review = reviewResult(ctx);
    let index = indexes.get(review);
    if (!index) {
      const base = cardBookIndex(text, merge, review);
      const seed = seedReplay(
        ctx.subject.seed,
        seriesIdentity(ctx),
        review.cast.map(({ id }) => id),
      );
      const priority = { line: 0, brief: 1, full: 2 };
      for (const opening of seed.seedOpenings?.values() ?? []) {
        for (const [id, card] of opening) {
          if (priority[card.tier] > priority[base.tiers[id]]) base.tiers[id] = card.tier;
          else card.tier = base.tiers[id];
        }
      }
      indexes.set(review, (index = { ...base, ...seed }));
    }
    let namesAt = nameCheckers.get(review);
    if (!namesAt) nameCheckers.set(review, (namesAt = cardNameChecker(index)));
    const chapters = strands(ctx);
    let saved = chapters && timelines.get(chapters);
    if (chapters && saved?.index !== index) timelines.set(chapters, (saved = { index, timeline: cardTimeline(index, chapters) }));
    return { text, merge, review, index, timeline: saved ? saved.timeline : undefined, namesAt };
  };
}

function cardNameChecker(index: ReturnType<typeof cardBookIndex>) {
  const source = index.passages.map((passages) => passages.map(({ text }) => text.replace(/’/g, "'").replace(/\s+/gu, ' ')));
  const firstSightings = new Map<string, number>();
  return (unit: number, lexicon: Parameters<typeof laterNames>[3]): CardNames => {
    const names = index.narration.names(unit, lexicon);
    const patterns = new Map(names.later.map(({ text, pattern }) => [text, pattern]));
    return {
      ...names,
      // The names pass can miss a spelling the reader has already seen in the prose.
      seenInText(name) {
        const pattern = patterns.get(name);
        if (!pattern || names.hidden.has(nameKey(name))) return false;
        let first = firstSightings.get(name);
        if (first === undefined) {
          const found = source.findIndex((passages) => passages.some((passage) => passage.search(pattern) !== -1));
          firstSightings.set(name, (first = found < 0 ? Infinity : found));
        }
        return first <= unit;
      },
    };
  };
}

export function cardTimeline(index: Pick<ReturnType<typeof cardBookIndex>, 'units'>, timeline: ReturnType<ReturnType<typeof strandTimeline>>) {
  if (!timeline) return undefined;
  return index.units.map(({ index: unit, through }) => {
    const chapter = timeline.chapters.get(through.chapter)!;
    return chapter.rebase && index.units[unit - 1]?.through.chapter === through.chapter ? { ...chapter, rebase: false } : chapter;
  });
}

const replays = new WeakMap<ReadonlyMap<string, unknown>, CardReplay>();

/** The cards before `unit`, replayed once per run and shared by the unit's fingerprint and run; read-only. */
export function priorCards(
  ctx: AiRunContext<StoryGuideSubject>,
  step: 'profiles' | 'cards',
  unit: number,
  timeline: ReturnType<typeof cardTimeline>,
  book: CardReplayBook,
) {
  const results = ctx.results(step);
  let replay = replays.get(results);
  if (!replay || replay.book !== book) replays.set(results, (replay = new CardReplay(timeline, book)));
  else replay.updateTimeline(timeline);
  return replay.before(unit, results.values() as Iterable<CardUnitResult>);
}

/** Why a card request was left out, for a failure that should cost only its own batch. */
export function cardSkipReason(error: unknown): AiJobSkipReason | null {
  if (error instanceof AiUnitSkipped) return error.reason;
  const code = aiErrorCode(error);
  return code === 'too-long' || code === 'invalid-json' ? code : null;
}

export function chunkRows<T>(rows: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < rows.length; start += size) chunks.push(rows.slice(start, start + size));
  return chunks;
}

export function cardRowPrompt(row: CardRow, state: ReadonlyMap<number, CardState>, earlier: boolean, strand?: string, series = false): string {
  const card = state.get(row.id);
  const of = row.guise?.of.map(({ id, name }) => `[${id}] ${name}`).join(', ');
  const guise =
    row.guise?.type === 'invented'
      ? ` | invented${of ? `, part of the cover story of ${of}` : ''}`
      : row.guise?.type === 'persona'
        ? ` | ${row.guise.revealed ? 'revealed now as an ' : ''}identity of ${of}`
        : '';
  const identities = row.identities?.length ? ` | identities: ${row.identities.map(({ id, name }) => `[${id}] ${name}`).join(', ')}` : '';
  const narrator = row.narratorStandIn ? ' | unnamed narrator' : row.selfName ? ' | narrator self-name' : '';
  const aliases = row.aliases?.length ? ` | also: ${row.aliases.join(', ')}` : '';
  const status = !card?.appearances
    ? ' | new'
    : !card.seenPresent || row.identityFromEarlier
      ? earlier === false
        ? ' | first present chapter'
        : ' | earlier strand only so far'
      : ' | seen in the present';
  const portrait = hasPortrait(row);
  const joined = (row.joined ?? []).map(({ id, name }) => {
    const member = state.get(id);
    const texts = (portrait ? ['line'] : ['line', 'intro']).flatMap((key) => (member?.texts[key] ? [`${key}: ${member.texts[key].text}`] : []));
    return ` | joins now, kept apart until now as "${name}"${texts.length ? `: ${texts.join('; ')}` : ''}`;
  });
  // jsonb reorders keys when a result is cached, so insertion order would change the request and its fingerprint.
  const texts = Object.entries(card?.texts ?? {})
    .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
    .filter(
      ([key, { text }]) =>
        text &&
        (!portrait || key !== 'intro') &&
        (row.guise?.type !== 'persona' || key !== 'lately') &&
        !(row.recheck && (key === 'line' || key === 'intro')),
    )
    .map(([key, { text, origin }]) =>
      series && origin && (key === 'line' || key === 'intro') ? `${key} [carried from Book ${origin.book}]: ${text}` : `${key}: ${text}`,
    );
  const fields = new Map<string, string[]>();
  for (const { field, tag, text, origin } of cardFactWindow(row, card, earlier, series)) {
    const facts = fields.get(field) ?? [];
    facts.push(`${tag} ${text}${origin ? ' [carried]' : ''}`);
    fields.set(field, facts);
  }
  const needs =
    !earlier && portrait && row.appeared !== false && !row.guise
      ? ['nature', 'bonds'].filter((field) => !card?.lists[field]?.some(({ era, until }) => era === 'present' && until === undefined))
      : [];
  const earlierDeath = card?.lists.deathHistory?.at(-1)?.text;
  const deceased = card?.death && (!card.death.strand || (earlier && card.death.strand === strand));
  return [
    `[${row.id}] ${row.name}${aliases} | ${row.tier}${status}${row.reframeEarlier ? ' | revise as earlier only' : ''}${row.recheck ? ' | check opening' : ''}${deceased ? ' | deceased' : ''}${needs.length ? ` | needs main-story ${needs.join(' and ')}` : ''}${joined.join('')}${guise}${identities}${narrator}`,
    ...texts,
    ...(earlierDeath ? [`Earlier-book history: ${earlierDeath}`] : []),
    ...(row.lineRequired ? ['Line required: return an identity sentence using the chapter and established card facts'] : []),
    ...(row.reviseTimelineRole ? ['Timeline role changed'] : []),
    ...(row.timelineRoleRequired && (row.reviseTimelineRole || !card?.texts.role) ? ['Role required: return a role clause'] : []),
    ...(row.reviseTimelineRole && !row.timelineRoleRequired && row.kind === 'group' ? ['Group spans several times: omit role'] : []),
    ...(earlier && strand && card?.stages?.[strand] ? [`then: ${card.stages[strand].text}`] : []),
    ...[...fields].map(([field, facts]) => `${field}: ${facts.join('; ')}`),
    ...(row.notes ?? []),
  ].join('\n');
}

export function guardFingerprint(rows: readonly CardRow[], state: ReadonlyMap<number, CardState>) {
  return rows.map(({ id, joined }) => [id, state.get(id), joined?.map((member) => [member.id, state.get(member.id)])]);
}

export interface CardStepContext extends AiStepContext<StoryGuideSubject> {
  completeCard?(key: string, request: AiStepRequest): ReturnType<AiStepContext['complete']>;
}

export async function runCardUnit(
  ctx: CardStepContext,
  step: 'profiles' | 'openings' | 'cards',
  unit: string,
  requests: number,
  focus: readonly string[],
  benchDumpDir: string | undefined,
  run: (
    complete: (key: string, request: AiStepRequest) => ReturnType<AiStepContext['complete']>,
    raw: string[][],
    rawKeys: string[],
  ) => Promise<CardUnitResult>,
): Promise<CardUnitResult> {
  const started = Date.now();
  const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId} step=${step} unit=${unit}`;
  const dump = benchDumpDir ? cardRequestDump(benchDumpDir, ctx, step, unit) : undefined;
  const complete = (key: string, request: AiStepRequest) => (ctx.completeCard ? ctx.completeCard(key, request) : ctx.complete(request));
  let inputTokens = 0;
  let outputTokens = 0;
  const raw: string[][] = [];
  const rawKeys: string[] = [];
  let calls = 0;
  let portraitCalls = 0;
  let portraitInputTokens = 0;
  let portraitOutputTokens = 0;
  const side = step === 'openings' ? 'portrait' : 'describe';
  const portraitUsage = () =>
    portraitCalls || step === 'openings'
      ? ` ${side}Calls=${portraitCalls} ${side}InputTokens=${portraitInputTokens} ${side}OutputTokens=${portraitOutputTokens}`
      : '';
  logger.log(
    `[story_guide.plus_cards] [start] ${ids} requests=${requests}${focus.length ? ` focus=${focus.length} - bench focus active` : ' - writing card changes'}`,
  );
  try {
    const result = await run(
      async (key, request) => {
        const portrait = key.startsWith(`${side}:`);
        calls++;
        if (portrait) portraitCalls++;
        const addUsage = (input: number, output: number) => {
          inputTokens += input;
          outputTokens += output;
          if (portrait) {
            portraitInputTokens += input;
            portraitOutputTokens += output;
          }
        };
        try {
          const reply = await (dump ? dump(key, request, () => complete(key, request)) : complete(key, request));
          addUsage(reply.usage.input, reply.usage.output);
          return reply;
        } catch (error) {
          const spent = aiErrorSpent(error);
          addUsage(spent?.input ?? 0, spent?.output ?? 0);
          throw error;
        }
      },
      raw,
      rawKeys,
    );
    const drops = Object.entries(result.dropped)
      .map(([reason, count]) => ` ${reason}=${count}`)
      .join('');
    logger.log(
      `[story_guide.plus_cards] [end] ${ids} durationMs=${Date.now() - started} inputTokens=${inputTokens} outputTokens=${outputTokens} calls=${calls}${portraitUsage()} events=${result.events.length}${drops} - card changes written`,
    );
    return { ...result, rawKeys, ...(focus.length ? { benchFocus: focus } : {}) };
  } catch (error) {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    logger.warn(
      `[story_guide.plus_cards] [fail] ${ids} durationMs=${Date.now() - started} inputTokens=${inputTokens} outputTokens=${outputTokens}${portraitUsage()} errorClass=${errorClass} error="${message}" - card writing failed`,
    );
    throw error;
  }
}

export async function awaitCardAnswers<T>(answers: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(answers);
  return settled.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

export function askCardJson<T>(
  complete: AiStepContext['complete'],
  request: AiStepRequest,
  raw: string[],
  read: (answer: Record<string, unknown>) => T | null,
): Promise<T> {
  return askForJson(
    {
      async complete(prompt) {
        const answer = await complete(prompt);
        raw.push(answer.text);
        return answer;
      },
    },
    request,
    read,
  );
}
