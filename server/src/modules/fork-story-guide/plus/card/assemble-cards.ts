import type { ForkStoryGuideEventReference, ForkStoryGuideOrigin } from '@bookorbit/types';
import { seriesOrigin, seriesSeen } from '../series/series-marks';
import type {
  ForkStoryGuideCard,
  ForkStoryGuideCardSection,
  ForkStoryGuideEvent,
  ForkStoryGuideGuise,
  ForkStoryGuideStrand,
  StoryGuideAnchor,
  StoryGuideLine,
} from '@bookorbit/types';
import { compareAnchors } from '../../../story-guides/fixes/apply-fixes';
import { firstSighting } from '../../../story-guides/pipeline/review-step';
import { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import { narratorSelfNames, type NarratorEntity, type PlusNarratorReview } from '../narrator-ledger';
import { laterNames } from '../../../story-guides/pipeline/lines-step';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import type { StoryLinesResult, StoryMergeResult, StoryProfilesResult, StoryReviewResult } from '../../../story-guides/pipeline/story-guide.types';
import type { TextStepResult } from '../../../story-guides/pipeline/text-step';
import type { PlusStoryGuidePayload } from '../passage-count';
import { cardFields, hasPortrait, LATELY_STALE_UNITS, LINE_WORDS, PLACE_LINE_WORDS } from './card-fields';
import {
  applyCardChange,
  composeCard,
  guardedText,
  openCardUnit,
  shownCardFacts,
  type CardFact,
  type CardPoint,
  type CardReplayBook,
  type CardState,
  type CardUnitResult,
} from './card-state';
import { timeLabel, type strandTimeline } from '../strands';
import { cardFocus } from './bench-focus';
import { cardBookIndex, cardTimeline } from './card-step';
import { dateTies } from './tie-time';
import { addWorldTieSections } from './world-ties';
import { cardChronicle } from './card-timeline';

type ShownFact = CardFact & { field: string };

export function composeFictionCards(
  text: TextStepResult,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  results: Iterable<CardUnitResult>,
  worldEnabled: boolean,
  language: string | null | undefined,
  strands?: ReturnType<ReturnType<typeof strandTimeline>>,
  benchFocus: readonly string[] = [],
  seed?: Pick<CardReplayBook, 'seedEvents' | 'seedOpenings'> & { position: number },
) {
  const index = cardBookIndex(text, merge, review);
  const focus = cardFocus(benchFocus)(merge, review, index);
  const { units, kinds, tiers, unitOf, route } = index;
  const timeline = cardTimeline(index, strands);
  const cards = new Map<number, CardState>();
  const seedOpenings = seed?.seedOpenings;
  const replayBook = { ...index, seedOpenings };
  const openingUnits = new Map<number, number>();
  for (const [unit, states] of seedOpenings ?? []) for (const id of states.keys()) openingUnits.set(id, unit);
  const versions = new Map<
    number,
    Record<string, { unit: number; text: string; until?: number; origin?: ForkStoryGuideOrigin; points?: CardPoint[] }[]>
  >();
  const stages = new Map<number, { strand: string; unit: number; text: string }[]>();
  const factVersions = new Map<number, ShownFact[]>();
  const liveShown = new Map<number, Map<CardFact, ShownFact>>();
  const recent = new Map<number, number>();
  const events: CardUnitResult['events'] = [...(seed?.seedEvents ?? [])];
  const timelineNotes = units.map(() => new Map<number, string>());
  const lines = units.map(({ through }): StoryLinesResult => ({ through, lines: [], dropped: [], rewritten: 0 }));
  const profiles = units.map(({ through }): StoryProfilesResult => ({ through, profiles: [], dropped: [], rewritten: 0 }));
  const previousProfiles = new Map<number, string>();
  const byUnit = new Map<number, CardUnitResult[]>();
  for (const result of results) {
    const batch = byUnit.get(result.unit) ?? [];
    batch.push(result);
    byUnit.set(result.unit, batch);
  }
  const writeText = (id: number, field: string, unit: number, value: string, points?: CardPoint[]) => {
    if (!value.trim()) return;
    const history = versions.get(id) ?? {};
    const list = (history[field] ??= []);
    if (list.at(-1)?.unit === unit) list.pop();
    list.push({ unit, text: value, ...(points && { points }) });
    versions.set(id, history);
  };
  const closeText = (id: number, field: string, unit: number) => {
    const list = versions.get(id)?.[field];
    const last = list?.at(-1);
    if (!last || last.until !== undefined) return;
    if (last.unit === unit) list!.pop();
    else last.until = unit;
  };
  for (const { index: unit } of units) {
    const chapter = timeline?.[unit];
    const opened = openCardUnit(cards, timeline, unit, replayBook);
    const changed = opened.changed;
    for (const { id, field } of opened.closed) {
      closeText(id, field, unit);
      if (field === 'lately') recent.delete(id);
      changed.add(id);
    }
    for (const id of opened.marked) changed.add(id);
    for (const [id, source] of seedOpenings?.get(unit) ?? []) {
      const card = cards.get(id)!;
      const history = versions.get(id) ?? {};
      for (const [field, { text, from, origin }] of Object.entries(card.texts)) {
        if (from === -1) (history[field] ??= []).push({ unit: -1, text, origin });
      }
      const line = source.texts.line;
      if (line) {
        lines[unit].lines.push({ entity: id, name: merge.entities[id].name, text: line.text });
        history.line = [{ unit: -1, text: line.text, origin: line.origin }];
      }
      versions.set(id, history);
      const visible = liveShown.get(id) ?? new Map<CardFact, ShownFact>();
      const facts = factVersions.get(id) ?? [];
      for (const [field, list] of Object.entries(card.lists)) {
        for (const fact of list) {
          if (fact.from !== -1) continue;
          const version = { ...fact, field };
          facts.push(version);
          visible.set(fact, version);
        }
      }
      liveShown.set(id, visible);
      factVersions.set(id, facts);
    }
    if (index.links.some((link) => link.unit === unit) || index.joins[unit].size) {
      for (const [id, card] of cards) if (card.lists.bonds?.length) changed.add(id);
    }
    for (const link of index.links) if (link.unit === unit && cards.has(link.of)) changed.add(link.of);
    const bondKey = index.bondKey(unit);
    for (const { era, changes, events: added } of byUnit.get(unit) ?? []) {
      events.push(...added);
      for (const change of changes) {
        const { id } = change;
        applyCardChange(cards, change, unit, era, chapter);
        if (change.note) timelineNotes[unit].set(id, change.note);
        const stage = timeLabel(change.then);
        if (stage && chapter && era === 'earlier') {
          const history = stages.get(id) ?? [];
          if (history.findLast(({ strand }) => strand === chapter.strand)?.text !== stage) {
            history.push({ strand: chapter.strand, unit, text: stage });
            stages.set(id, history);
          }
        }
        for (const field of change.clear ?? []) {
          closeText(id, field, unit);
          if (field === 'lately') recent.delete(id);
        }
        if (change.texts?.line?.trim()) {
          const list = lines[unit].lines;
          const carried = openingUnits.get(id) === unit ? list.findIndex(({ entity }) => entity === id) : -1;
          if (carried >= 0) list.splice(carried, 1);
          list.push({ entity: id, name: merge.entities[id].name, text: change.texts.line });
          if (openingUnits.has(id)) writeText(id, 'line', unit, change.texts.line);
        }
        if (change.texts?.lately?.trim()) recent.set(id, unit);
        for (const [field, value] of Object.entries(change.texts ?? {})) {
          if (field === 'intro' && cards.get(id)!.texts.intro?.from !== unit) continue;
          if (field !== 'line') writeText(id, field, unit, value, field === 'intro' ? change.points : undefined);
        }
        if (
          change.texts ||
          change.clear ||
          change.add ||
          change.retire ||
          change.reinforces ||
          (chapter && (change.appeared || change.joinedStrands))
        )
          changed.add(id);
      }
    }
    if (!chapter || chapter.strand === chapter.main) {
      for (const id of index.named[unit]) if (recent.has(id)) recent.set(id, unit);
    }
    for (const [id, last] of recent) {
      if (unit - last < LATELY_STALE_UNITS) continue;
      delete cards.get(id)!.texts.lately;
      closeText(id, 'lately', unit);
      recent.delete(id);
      changed.add(id);
    }
    for (const id of changed) {
      const card = cards.get(id)!;
      const { guise, identities } = index.row(id, unit);
      const shown = shownCardFacts(kinds[id], card, Boolean(timeline), guise?.type, bondKey);
      const visible = liveShown.get(id) ?? new Map<CardFact, ShownFact>();
      for (const [fact, version] of visible) {
        version.seen = fact.seen;
        if (shown.has(fact) || (fact.origin && fact.until === undefined)) continue;
        version.until = unit;
        visible.delete(fact);
      }
      for (const [fact, field] of shown) {
        if (visible.has(fact)) continue;
        const version = { ...fact, field, from: unit, era: fact.birthEra ?? fact.era };
        const history = factVersions.get(id) ?? [];
        history.push(version);
        factVersions.set(id, history);
        visible.set(fact, version);
      }
      liveShown.set(id, visible);
      const profile = composeCard(
        kinds[id],
        card,
        timeline ? shownCardFacts(kinds[id], card, false, guise?.type, bondKey) : shown,
        guise?.type,
        identities?.map(({ name }) => name),
        chapter,
      );
      if (profile.trim() && profile !== previousProfiles.get(id)) {
        profiles[unit].profiles.push({ entity: id, name: merge.entities[id].name, text: profile });
        previousProfiles.set(id, profile);
      }
    }
  }

  const order = new Map(text.passages.map(({ id }, position) => [id, position]));
  const notes = merge.entities
    .flatMap(({ id, what }) => what.map(({ passage, text }) => ({ id, passage, text })))
    .sort((a, b) => (order.get(a.passage) ?? Infinity) - (order.get(b.passage) ?? Infinity));
  const firstWrittenLine = new Map<number, number>();
  for (const [unit, result] of lines.entries()) {
    for (const { entity, text } of result.lines) if (text && !firstWrittenLine.has(entity)) firstWrittenLine.set(entity, unit);
  }
  const fallback = new Set<number>();
  const lexicon = storyLexicon(language);
  const nameChecks = new Map<number, ReturnType<typeof laterNames>>();
  for (const { id, passage, text: note } of notes) {
    const unit = unitOf.get(passage);
    if (unit === undefined || !note.trim()) continue;
    const target = route(id, unit);
    const person = kinds[target] === 'character';
    const eligible = person ? focus?.people(target, unit) : focus?.world(target, unit);
    if (
      (firstWrittenLine.get(target) ?? Infinity) <= unit ||
      fallback.has(target) ||
      (eligible !== false && tiers[target] !== 'line' && (worldEnabled || person))
    )
      continue;
    let names = nameChecks.get(unit);
    if (!names) nameChecks.set(unit, (names = index.narration.names(unit, lexicon)));
    const line = guardedText(note, kinds[target] === 'place' ? PLACE_LINE_WORDS : LINE_WORDS, names, {});
    if (!line) continue;
    fallback.add(target);
    lines[unit].lines.push({ entity: target, name: merge.entities[target].name, text: line });
  }
  return {
    index,
    chapters: new Map(text.chapters.map((chapter) => [chapter.number, chapter])),
    openingUnits,
    position: seed?.position,
    narration: (review as PlusNarratorReview).narration,
    order,
    stages,
    timeline,
    strands,
    cards,
    versions,
    factVersions,
    events,
    timelineNotes,
    lines: new Map(units.flatMap(({ id, index }) => (lines[index].lines.length ? [[id, lines[index]] as const] : []))),
    profiles: new Map(units.flatMap(({ id, index }) => (profiles[index].profiles.length ? [[id, profiles[index]] as const] : []))),
  };
}

export function addFictionCards(
  payload: PlusStoryGuidePayload,
  book: ReturnType<typeof composeFictionCards>,
  merge: StoryMergeResult,
  anchors: StoryAnchors,
  evidence?: Parameters<typeof dateTies>[1],
): PlusStoryGuidePayload {
  const { index, cards, versions, factVersions, timeline } = book;
  const through = index.units.map((unit) => anchors.through(unit.through));
  const throughUnit = (unit: number, id?: number) => through[unit === -1 && id !== undefined ? (book.openingUnits.get(id) ?? -1) : unit];
  const originAt = (unit: number) => {
    const anchor = throughUnit(unit);
    const chapter = book.chapters.get(index.units[unit]?.through.chapter);
    if (!anchor || !chapter || book.position === undefined) return undefined;
    return seriesOrigin(book.position, chapter, anchor);
  };
  const currentEvents = new Map(book.events.filter(({ n }) => n > 0).map((event) => [event.n, event]));
  const currentCause = (cause: ForkStoryGuideEventReference): ForkStoryGuideEventReference => {
    const event = currentEvents.get(cause.id);
    const origin = event && originAt(event.unit);
    const open = origin && event.quote && anchors.span(event.quote);
    return { ...cause, book: book.position, ...(origin && { origin: { ...origin, ...(open && { open }) } }) };
  };
  const appearances = new Map<number, StoryGuideAnchor[]>();
  const strandAppearances = new Map<number, NonNullable<ForkStoryGuideCard['strandAppearances']>>();
  for (const [unit, named] of index.named.entries()) {
    const anchor = throughUnit(unit);
    if (!anchor) continue;
    for (const id of named) {
      const state = cards.get(id);
      if (!state || index.kinds[id] !== 'character') continue;
      const strand = timeline?.[unit].strand;
      if (strand) {
        const history = strandAppearances.get(id) ?? [];
        history.push({ through: anchor, strand });
        strandAppearances.set(id, history);
      }
      if (!hasPortrait({ kind: index.kinds[id], tier: state.tier })) continue;
      const history = appearances.get(id) ?? [];
      history.push(anchor);
      appearances.set(id, history);
    }
  }
  const standIn = merge.entities.find((entity: NarratorEntity) => entity.narratorStandIn) as NarratorEntity | undefined;
  const standInAt = standIn?.narratorOpening && anchors.span(standIn.narratorOpening);
  const ids = new Map(merge.entities.filter(({ id }) => id !== standIn?.id).map(({ name, id }) => [name, id]));
  const privateNames = new Map<number, ReturnType<typeof narratorSelfNames>>();
  for (const selfName of narratorSelfNames(book.narration, book.order)) {
    const head = index.joinOf.get(selfName.entity)?.into ?? selfName.entity;
    const names = privateNames.get(head) ?? [];
    if (!names.some(({ name }) => nameKey(name) === nameKey(selfName.name))) names.push(selfName);
    privateNames.set(head, names);
  }
  const keys = new Map<number, string>();
  const makeCard = (id: number): ForkStoryGuideCard | undefined => {
    const state = cards.get(id);
    const hasDeathHistory = Boolean(state?.lists.deathHistory?.length);
    if (!state || (state.tier === 'line' && !hasDeathHistory)) return undefined;
    const { texts, lists } = cardFields(index.kinds[id], state.tier, index.marks.get(id)?.type === 'persona' ? 'persona' : undefined);
    const sections: ForkStoryGuideCardSection[] = [];
    const addText = (field: (typeof texts)[number]) => {
      if (field.id === 'line') return;
      const normalPortrait = field.id === 'intro' && state.tier === 'full' && index.kinds[id] === 'character';
      const history = (versions.get(id)?.[field.id] ?? []).flatMap(({ unit, text, until, origin, points }) => {
        const at = throughUnit(unit, id);
        if (!at) return [];
        const end = until === undefined ? null : throughUnit(until);
        const anchored =
          normalPortrait &&
          !origin &&
          points?.map(({ text, evidence }) => ({
            text,
            evidence: evidence.flatMap(({ unit, text, origin }) => {
              const through = throughUnit(unit, id);
              return through && compareAnchors(through, at) <= 0 ? [{ through, text, ...(origin && { origin }) }] : [];
            }),
          }));
        return [
          {
            through: at,
            text,
            ...(end && { until: end }),
            ...(origin && { origin }),
            ...(anchored && anchored.every(({ evidence }) => evidence.length > 0) && { points: anchored }),
          },
        ];
      });
      if (history.length) sections.push({ id: field.id, label: field.label, type: 'text', versions: history });
    };
    for (const field of texts.filter(({ id }) => id === 'intro')) addText(field);
    const sectionsWithFacts =
      hasDeathHistory && !lists.some(({ id }) => id === 'identity') ? [{ id: 'identity' as const, label: 'Identity' }, ...lists] : lists;
    for (const { id: field, label } of sectionsWithFacts) {
      const facts = (factVersions.get(id) ?? [])
        .filter((fact) => fact.field === field || (field === 'identity' && fact.field === 'deathHistory'))
        .flatMap((fact) => {
          const from = throughUnit(fact.from, id);
          const until = fact.until === undefined ? null : throughUnit(fact.until);
          const seen = seriesSeen(fact, fact.origin, originAt);
          const cause = fact.cause && (fact.cause.book === undefined ? currentCause(fact.cause) : fact.cause);
          return from
            ? [
                {
                  from,
                  text: fact.text,
                  ...(until && { until }),
                  ...(fact.era === 'earlier' && { earlier: true as const }),
                  ...(fact.strand && { strand: fact.strand }),
                  ...(fact.eraLabel && { eraLabel: fact.eraLabel }),
                  ...(fact.origin && { origin: fact.origin }),
                  ...(cause && { cause }),
                  ...(seen && { seen }),
                },
              ]
            : [];
        });
      if (facts.length) sections.push({ id: field, label, type: 'facts', facts });
    }
    for (const field of texts.filter(({ id }) => id === 'lately')) addText(field);
    for (const field of texts.filter(({ id }) => id !== 'intro' && id !== 'lately')) addText(field);
    const appearanceUnits = appearances.get(id);
    const datedAppearances = strandAppearances.get(id);
    const stages = book.stages.get(id)?.flatMap(({ strand, unit, text }) => {
      const from = throughUnit(unit);
      return from ? [{ strand, from, text }] : [];
    });
    const narratorStandIn = (merge.entities[id] as NarratorEntity).narratorStandIn;
    return narratorStandIn || sections.length || appearanceUnits?.length || datedAppearances?.length || stages?.length
      ? {
          v: 1,
          tier: state.tier === 'line' ? 'brief' : state.tier,
          ...(narratorStandIn && { narratorStandIn }),
          sections,
          ...(stages?.length && { stages }),
          ...(appearanceUnits && { appearanceUnits }),
          ...(datedAppearances && { strandAppearances: datedAppearances }),
        }
      : undefined;
  };
  const attach = <T extends { name: string; key: string; lines: StoryGuideLine[] }>(
    entry: T,
    id = ids.get(entry.name),
  ): T & { card?: ForkStoryGuideCard; narratorStandIn?: true } => {
    if (id === undefined) return entry;
    keys.set(id, entry.key);
    const card = makeCard(id);
    const standIn = (merge.entities[id] as NarratorEntity).narratorStandIn;
    const carriedLine = versions.get(id)?.line?.find(({ unit }) => unit === -1);
    const firstAppearance = book.openingUnits.get(id);
    const replacedAtOpening = versions.get(id)?.line?.some(({ unit }) => unit === firstAppearance);
    const at = throughUnit(-1, id);
    const lines =
      carriedLine?.origin && at && !replacedAtOpening
        ? entry.lines.map((line) =>
            compareAnchors(line.through, at) === 0 && line.text === carriedLine.text ? { ...line, origin: carriedLine.origin } : line,
          )
        : entry.lines;
    return { ...entry, lines, ...(card && { card }), ...(standIn && { narratorStandIn: standIn }) };
  };
  const attached = payload.entities.map((entity) => ({
    ...attach(entity),
    joins: entity.joins.map((join) => {
      const id =
        standIn && standInAt && join.name === standIn.name && join.names.some(({ at }) => compareAnchors(at, standInAt) === 0)
          ? standIn.id
          : ids.get(join.name);
      return attach(join, id);
    }),
  }));
  const guises = new Map<number, ForkStoryGuideGuise>();
  const guiseTies: PlusStoryGuidePayload['ties'] = [];
  const linkedPairs = new Map<string, Set<string>>();
  const tieTypes = { persona: ['guise_of', 'identity of'], role: ['part_in', 'played by'], invented: ['invented_for', 'part of the cover story of'] };
  for (const [id, mark] of index.marks) {
    const a = keys.get(id);
    if (!a) continue;
    const of = mark.links
      .flatMap((link) => {
        const key = keys.get(link.of);
        const from = link.endOfChapter ? throughUnit(link.unit) : anchors.span(link.at);
        if (!key || !from) return [];
        const [type, label] = tieTypes[mark.type];
        const strand = evidence ? timeline?.[link.unit].strand : undefined;
        guiseTies.push({
          a,
          b: key,
          key: `${a}|${type}|${key}`,
          at: from,
          quotes: [from],
          type,
          label,
          count: 1,
          fixed: false,
          ...(strand && timeline?.at(-1)?.earlier.includes(strand) && { earlier: true }),
          ...(strand && { strands: [strand] }),
        });
        return [{ key, from, ...(strand && { strand }) }];
      })
      .sort((a, b) => compareAnchors(a.from, b.from));
    const own = mark.from === mark.firstUnit ? anchors.span(firstSighting(merge.entities[id], book.order)) : throughUnit(mark.from, id);
    const from = mark.type === 'invented' ? own : (of[0]?.from ?? (mark.type === 'role' && !mark.links.length ? own : undefined));
    if (!from) continue;
    guises.set(id, { type: mark.type, from, of });
    for (const link of mark.links) {
      const groupKeys = (id: number) =>
        [id, ...[...index.joinOf.values()].filter(({ into }) => into === id).map(({ member }) => member)]
          .map((id) => keys.get(id))
          .filter((key): key is string => key !== undefined);
      for (const left of groupKeys(id)) {
        const right = linkedPairs.get(left) ?? new Set<string>();
        for (const target of groupKeys(link.of)) right.add(target);
        linkedPairs.set(left, right);
      }
    }
  }
  const entities = attached.map((entity) => {
    const id = ids.get(entity.name)!;
    const guise = guises.get(id);
    const selfNames = privateNames.get(id);
    if (!selfNames?.length) return guise ? { ...entity, guise } : entity;
    const hidden = new Set(selfNames.map(({ name }) => nameKey(name)));
    const publicNames = (names: typeof entity.names) => names.filter(({ text }) => !hidden.has(nameKey(text)));
    const names = publicNames(entity.names);
    const joins = entity.joins.map((join) => ({ ...join, names: publicNames(join.names) }));
    let title: string | undefined;
    for (const { entity: member, name, at } of selfNames) {
      const anchor = anchors.span(at);
      if (!anchor) continue;
      const link = index.joinOf.get(member);
      const target = link && link.reveal !== false ? joins.find(({ key }) => key === keys.get(member))?.names : names;
      if (!target) continue;
      target.push({ text: name, at: anchor });
      title ??= name;
    }
    for (const list of [names, ...joins.map(({ names }) => names)]) list.sort((a, b) => compareAnchors(a.at, b.at));
    return { ...entity, name: title ?? entity.name, names, joins, ...(guise && { guise }) };
  });
  const baseTies = guiseTies.length
    ? [...payload.ties.filter(({ a, b }) => !linkedPairs.get(a)?.has(b) && !linkedPairs.get(b)?.has(a)), ...guiseTies]
    : payload.ties;
  const ties = evidence ? dateTies(baseTies, evidence, book, keys, anchors) : baseTies;
  const events: ForkStoryGuideEvent[] = [];
  const shipped = new Set<number>();
  for (const event of book.events) {
    if (event.n < 0) continue;
    const visible = throughUnit(event.unit);
    if (!visible) continue;
    const key = (id: number) => (keys.has(id) ? keys.get(index.route(id, event.unit)) : undefined);
    const who = event.who.filter((id) => !index.invented.has(index.route(id, event.unit))).map(key);
    if (!who.length && event.who.length) continue;
    if (!who.every((id): id is string => id !== undefined)) continue;
    const where = event.where === null ? undefined : key(event.where);
    const at = event.quote && anchors.span(event.quote);
    events.push({
      id: event.n,
      through: visible,
      ...(at && { at }),
      text: event.text,
      who: [...new Set(who)],
      ...(where && { where }),
      weight: event.weight,
      ...(event.claim && { claim: event.claim }),
      ...(event.era === 'earlier' && { earlier: true }),
      ...(timeline && { strand: timeline[event.unit].strand }),
      ...(event.replaces !== undefined && shipped.has(event.replaces) && { replaces: event.replaces }),
      ...(event.followed && { follows: event.followed }),
    });
    shipped.add(event.n);
  }
  const strands = book.strands?.strands.map(({ id, label, labelChapter }): ForkStoryGuideStrand => {
    const earlier: ForkStoryGuideStrand['earlier'] = [];
    for (const [unit, chapter] of (timeline ?? []).entries()) {
      const anchor = throughUnit(unit);
      if (!anchor) continue;
      const open = earlier.at(-1);
      if (chapter.earlier.includes(id)) {
        if (!open || open.until) earlier.push({ from: anchor });
      } else if (open && !open.until) open.until = anchor;
    }
    const labelFrom = labelChapter === undefined ? null : anchors.through({ chapter: labelChapter, part: null });
    return { id, earlier, ...(label && labelFrom && { label: timeLabel(label), labelFrom }) };
  });
  return {
    ...payload,
    entities: evidence ? addWorldTieSections(entities, ties) : entities,
    ties,
    events,
    ...(strands && { strands }),
    chronicle: cardChronicle(index, merge, book.timelineNotes, keys, through, anchors, payload.builtAt),
  };
}

export function addNonfictionCards(payload: PlusStoryGuidePayload): PlusStoryGuidePayload {
  const attach = <T extends { profiles?: StoryGuideLine[] }>(entry: T, person: boolean): T & { card?: ForkStoryGuideCard } => {
    const versions: StoryGuideLine[] = [];
    for (const { text, through } of entry.profiles ?? []) {
      if (text.trim() && text !== versions.at(-1)?.text) versions.push({ through, text });
    }
    const sections: ForkStoryGuideCardSection[] = versions.length ? [{ id: 'intro', label: '', type: 'text', versions }] : [];
    return sections.length ? { ...entry, card: { v: 1, tier: person ? 'brief' : 'full', sections } } : entry;
  };
  return {
    ...payload,
    entities: payload.entities.map((entity) => {
      const person = entity.kind === 'character';
      return { ...attach(entity, person), joins: entity.joins.map((join) => attach(join, person)) };
    }),
  };
}
