import type { StoryGuideEntityKind } from '@bookorbit/types';
import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import type { cardFocus } from './bench-focus';
import type { CardEvent } from './card-events';
import { hasPortrait, type CardEra } from './card-fields';
import {
  applyCardChange,
  contentWords,
  countDrop,
  type CardChange,
  type CardNames,
  type CardPoint,
  type CardRow,
  type CardState,
  type CardUnitResult,
  type DropCounts,
} from './card-state';
import { askCardJson, awaitCardAnswers, cardSkipReason, chunkRows, type cardContext, type cardTimeline, type runCardUnit } from './card-step';
import {
  guardPortrait,
  guardPortraitPoints,
  portraitCheckRequest,
  portraitRequest,
  portraitScenes,
  PORTRAIT_CHECK_BATCH,
  readPortrait,
  readPortraitCheck,
  shownPoints,
  type PortraitDraft,
  type PortraitEvidence,
} from './portrait';
import { portraitDeeds, portraitEvents } from './portrait-evidence';

interface OpeningUnit {
  unit: { index: number };
  era: CardEra;
  timeline: ReturnType<typeof cardTimeline>;
  rebased: ReadonlySet<number>;
  cards: ReadonlyMap<number, CardState>;
  events: readonly CardEvent[];
  series: boolean;
  passages: ReturnType<ReturnType<typeof cardContext>>['index']['passages'][number];
  kinds: readonly StoryGuideEntityKind[];
  rows: readonly CardRow[];
  joining: readonly CardRow[];
  joinedIds: ReadonlyMap<number, readonly number[]>;
  otherIds: readonly number[];
  route: (id: number, unit: number) => number;
  selection: ReturnType<ReturnType<typeof cardFocus>>;
  index: ReturnType<ReturnType<typeof cardContext>>['index'];
  rowName: (id: number) => Pick<CardRow, 'name' | 'aliases' | 'selfName'>;
}

interface Opening {
  row: CardRow;
  change: CardChange;
  line: string;
  persona: boolean;
  carried?: string;
  request: AiStepRequest;
  evidence: readonly PortraitEvidence[];
}

/**
 * The openings a chapter calls for, from its facts alone. The people step runs it to mark who is due,
 * and the openings step runs it again on the stored result, so both must see the same cards.
 */
export function unitOpenings(book: OpeningUnit, { changes, events: added }: Pick<CardUnitResult, 'changes' | 'events'>, names: CardNames) {
  const { era, timeline, rebased, cards, series, kinds, joinedIds, otherIds, selection, index, rowName } = book;
  const at = book.unit.index;
  const routeAt = (id: number) => book.route(id, at);
  const rows = new Map([...book.rows, ...book.joining].map((row) => [row.id, row]));
  const changeById = new Map(changes.map((change) => [change.id, change]));
  const retold: CardChange[] = [];
  for (const id of rebased) {
    const card = cards.get(id)!;
    if (rows.has(id) || !card.seenPresent) continue;
    const row = { id, ...rowName(id), kind: kinds[id], tier: card.tier, appeared: false as const, ...index.row(id, at) };
    if (!hasPortrait(row)) continue;
    rows.set(id, row);
    if (changeById.has(id)) continue;
    const change = { id, tier: card.tier };
    retold.push(change);
    changeById.set(id, change);
  }
  const compare = new Set(otherIds);
  const current = new Map(
    [...changeById.values()]
      .filter(({ id }) => compare.has(id) || routeAt(id) !== id || hasPortrait(rows.get(id)!))
      .map((change) => {
        const before = cards.get(change.id);
        const scratch = new Map(before ? [[change.id, structuredClone(before)]] : []);
        const facts = { ...change, opening: undefined, clear: change.clear?.filter((field) => field !== 'intro') };
        return [change.id, applyCardChange(scratch, facts, at, era, timeline?.[at])] as const;
      }),
  );
  const cardAt = (id: number) => current.get(id) ?? cards.get(id);
  const history = [...book.events, ...added];
  let eventsByPerson: ReturnType<typeof portraitEvents> | undefined;
  const others = otherIds.map((id) => ({
    id,
    name: rowName(id).name,
    nature:
      cardAt(id)
        ?.lists.nature?.filter(({ era, until }) => era === 'present' && until === undefined)
        .slice(-3)
        .map(({ text }) => text) ?? [],
  }));
  const cleared: CardChange[] = [];
  const openings = [...rows.values()].flatMap((row): Opening[] => {
    const change = changeById.get(row.id);
    if (!change || !hasPortrait(row) || (selection && !selection.portrait(row.id, at))) return [];
    const before = cards.get(row.id);
    const card = current.get(row.id)!;
    const standing = card.opened ?? card.texts.intro;
    const openedStrand = card.opened && timeline?.[card.opened.unit].strand;
    const firstPresent = openedStrand
      ? timeline![at].earlier.includes(openedStrand)
      : row.identityFromEarlier || Boolean(change.appeared && before?.appearances && !before.seenPresent);
    const strandRebased = rebased.has(row.id) && !index.seedOpenings?.get(at)?.has(row.id);
    const outdated = Boolean(row.guise?.revealed || change.died || row.reframeEarlier);
    const reset = outdated || (era === 'present' && card.seenPresent && (strandRebased || firstPresent));
    // Only an opening that no longer holds goes before its replacement is written.
    if (outdated && standing) cleared.push(change);
    const portrait = portraitRequest(
      row,
      card,
      reset || Boolean(change.confirmed) || (series && Boolean(row.recheck)),
      index.bondKey(at),
      series,
      () => {
        eventsByPerson ??= portraitEvents(history, at, routeAt);
        const personEvents = eventsByPerson.get(row.id) ?? [];
        const members = (joinedIds.get(row.id) ?? []).flatMap((id) => cardAt(id) ?? []);
        const since = card.opened?.unit ?? card.texts.intro?.from ?? at;
        return {
          unit: at,
          deeds: portraitDeeds(card, members, personEvents, at, timeline),
          others: others
            .filter(({ id }) => id !== row.id)
            .slice(0, 8)
            .map(({ name, nature }) => ({ name, nature })),
          scenes: () =>
            era === 'present' || !card.seenPresent
              ? portraitScenes(book.passages, [row.name, ...(row.aliases ?? [])], names.lexicon?.honorifics)
              : [],
          newMajorEvent: personEvents.some(({ weight, unit, origin }) => !origin && weight === 3 && unit > since),
        };
      },
    );
    if (!portrait) return [];
    const { evidence = [], ...request } = portrait;
    const persona = row.guise?.type === 'persona';
    // Points cannot rest on past deeds, so with nothing else the standing opening says more than its replacement could.
    if (!persona && standing && !outdated && evidence.every((item) => 'past' in item && item.past)) return [];
    return [
      {
        row,
        change,
        line: card.texts.line!.text,
        persona,
        ...(!reset && !card.opened && card.texts.intro && { carried: card.texts.intro.text }),
        request,
        evidence,
      },
    ];
  });
  return { openings, cleared, retold };
}

type RunCardUnit = Parameters<Parameters<typeof runCardUnit>[6]>;

export async function writeOpenings(
  book: OpeningUnit,
  stored: Pick<CardUnitResult, 'events'>,
  openings: readonly Opening[],
  cardNames: CardNames,
  [complete, raw, rawKeys]: RunCardUnit,
): Promise<CardUnitResult> {
  const dropped: DropCounts = {};
  const rawSkips: NonNullable<CardUnitResult['rawSkips']> = {};
  const names = { ...cardNames, narratorStandIn: [...book.rows, ...book.joining].some((row) => row.narratorStandIn) || undefined };
  const narration = openings.some(({ persona }) => persona) ? [...book.events, ...stored.events].map(({ text }) => contentWords(text)) : [];
  const written = await awaitCardAnswers(
    openings.map(async ({ row, line, persona, carried, request, evidence }) => {
      const replies: string[] = [];
      const ask = (prompt: AiStepRequest) => complete(`portrait:${row.id}`, prompt);
      let intro: string | undefined;
      let draft: PortraitDraft = { points: [] };
      try {
        if (persona) {
          const answer = await askCardJson(ask, request, replies, ({ summary }) => (typeof summary === 'string' ? summary : null));
          intro = guardPortrait(answer, carried, narration, names, dropped);
        } else {
          const answer = await askCardJson(ask, request, replies, readPortrait);
          draft = guardPortraitPoints(answer, evidence, names, dropped, contentWords([row.name, ...(row.aliases ?? [])].join(' ')), line);
        }
      } catch (error) {
        const reason = cardSkipReason(error);
        if (!reason) throw error;
        countDrop(dropped, `portrait-${reason}`);
      }
      return { row, replies, intro, draft };
    }),
  );
  raw.push(...written.map(({ replies }) => replies));
  rawKeys.push(...written.map(({ row }) => `portrait:${row.id}`));
  const checks = written
    .flatMap(({ row, draft: { defining, points } }) => [...(defining ? [defining] : []), ...points].map((source) => ({ source, person: row.name })))
    .map(({ source, person }, index) => ({
      source,
      item: { id: index + 1, person, point: source.text, evidence: source.evidence.map(({ text }) => text) },
    }));
  const checked = await awaitCardAnswers(
    chunkRows(checks, PORTRAIT_CHECK_BATCH).map(async (batch, index) => {
      const key = index === 0 ? 'portrait:check' : `portrait:check:${index}`;
      const replies: string[] = [];
      const unsupported: CardPoint[] = [];
      const unchecked: CardPoint[] = [];
      try {
        const asked = new Set(batch.map(({ item }) => item.id));
        const ids = await askCardJson(
          (prompt) => complete(key, prompt),
          portraitCheckRequest(batch.map(({ item }) => item)),
          replies,
          (answer) => readPortraitCheck(answer, asked),
        );
        unsupported.push(...batch.filter(({ item }) => ids.has(item.id)).map(({ source }) => source));
      } catch (error) {
        const reason = cardSkipReason(error);
        if (!reason) throw error;
        countDrop(dropped, `point-check-${reason}`);
        unchecked.push(...batch.map(({ source }) => source));
        if (!replies.length) rawSkips[key] = reason;
      }
      return { key, replies, unsupported, unchecked };
    }),
  );
  raw.push(...checked.map(({ replies }) => replies));
  rawKeys.push(...checked.map(({ key }) => key));
  const unsupported = new Set(checked.flatMap((batch) => batch.unsupported));
  if (unsupported.size) dropped['point-unsupported'] = unsupported.size;
  // A sentence is shown with its evidence, so one nobody checked is left out like one that failed.
  const rejected = new Set([...unsupported, ...checked.flatMap(({ unchecked }) => unchecked)]);
  const changes = written.flatMap(({ row: { id, tier }, intro, draft }): CardChange[] => {
    const kept = shownPoints(draft, rejected);
    const text = intro ?? kept.map(({ text }) => text).join(' ');
    const thin = kept.length === 1 && kept[0] === draft.defining;
    return text ? [{ id, tier, texts: { intro: text }, ...(kept.length && { points: kept }), ...(thin && { thinOpening: true }) }] : [];
  });
  return { unit: book.unit.index, era: book.era, changes, events: [], raw, dropped, ...(Object.keys(rawSkips).length && { rawSkips }) };
}
