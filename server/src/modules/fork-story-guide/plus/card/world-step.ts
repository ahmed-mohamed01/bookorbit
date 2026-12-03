import { seriesIdentity } from '../series/series-identity';
import type { AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import { namesResults } from '../../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import { cardFocus } from './bench-focus';
import type { PlusReviewResult } from '../plus-review';
import type { CardEra } from './card-fields';
import { countDrop, guardCards, openingCheckDue, readCardRows, type CardRow, type DropCounts } from './card-state';
import {
  askCardJson,
  awaitCardAnswers,
  cardContext,
  cardRowPrompt,
  cardSkipReason,
  chunkRows,
  guardFingerprint,
  priorCards,
  runCardUnit,
} from './card-step';
import { ideaWorldEvidence, WORLD_NOTES_PER_ROW, WORLD_RECHECK_NOTES, worldEvidence } from './world-evidence';
import { WORLD_FAMILIES, WORLD_ROWS_PER_REQUEST, worldPrompt } from './world-prompts';

export function worldCardStep(
  benchFocus: readonly string[] = [],
  benchDumpDir?: string,
): Pick<AiStep<StoryGuideSubject>, 'units' | 'fingerprint' | 'run'> {
  const book = cardContext();
  const focus = cardFocus(benchFocus);
  const cache = new WeakMap<
    object,
    { units: Map<string, { rows: CardRow[]; unit: number }>; history: Map<number, { unit: number; note: string }[]> }
  >();
  function unitsWithRows(ctx: Parameters<AiStep<StoryGuideSubject>['units']>[0]) {
    const { text, index, merge, review, timeline } = book(ctx);
    const saved = cache.get(review);
    if (saved) return saved;
    const selection = focus(merge, review, index);
    const reviewedGroups = new Set((review as PlusReviewResult).groupIds);
    const passages = new Map(text.passages.map((passage) => [passage.id, passage]));
    const names = namesResults(ctx);
    const rows = index.units.map(() => new Map<number, CardRow>());
    const history = new Map<number, { unit: number; note: string }[]>();
    const addRow = (unit: number, id: number) => {
      const kind = index.kinds[id];
      const tier = kind === 'group' && index.tiers[id] === 'line' ? 'brief' : index.tiers[id];
      if (
        (index.invented.has(id) && unit >= (index.marks.get(id)?.from ?? Infinity)) ||
        kind === 'character' ||
        (tier === 'line' && kind !== 'place') ||
        (selection && !selection.world(id, unit) && !reviewedGroups.has(id))
      )
        return;
      let row = rows[unit].get(id);
      if (!row) {
        row = {
          id,
          name: merge.entities[id].name,
          kind,
          tier,
          notes: [],
          joined: index.joins[unit].get(id),
          ...(kind === 'place' && tier !== 'line' && { timelineRoleRequired: true }),
        };
        rows[unit].set(id, row);
      }
      return row;
    };
    for (const entity of merge.entities) {
      for (const { id, passage, evidence: labelled } of worldEvidence(entity, passages)) {
        const unit = index.unitOf.get(id)!;
        const target = index.route(entity.id, unit);
        const evidence =
          index.kinds[target] === 'idea'
            ? (names.get(id)?.entries ?? [])
                .filter((entry) => entry.kind === 'idea' && merge.placement[id]?.[nameKey(entry.name)] === entity.id)
                .map((entry) => ideaWorldEvidence(entry, passage))
            : [labelled];
        if (!evidence.length) continue;
        const row = addRow(unit, target);
        if (!row) continue;
        const notes = evidence.filter(Boolean);
        row.notes!.push(...notes.slice(0, WORLD_NOTES_PER_ROW - row.notes!.length));
        const mentions = history.get(target) ?? [];
        for (const note of notes) mentions.push({ unit, note });
        history.set(target, mentions);
      }
    }
    for (const mentions of history.values()) mentions.sort((a, b) => a.unit - b.unit);
    index.joins.forEach((joins, unit) => {
      for (const id of joins.keys()) {
        if (rows[unit].has(id)) continue;
        const row = addRow(unit, id);
        if (row) row.appeared = false;
      }
    });
    if (timeline) {
      const appearances = new Map<number, Map<string, Set<number>>>();
      const settings = new Map<number, Map<string, Set<number>>>();
      const placeKeys = new Map<string, number>();
      for (const entity of merge.entities) {
        if (index.kinds[entity.id] !== 'place') continue;
        for (const spelling of [entity.name, ...entity.names.map(({ text }) => text)])
          if (!placeKeys.has(nameKey(spelling))) placeKeys.set(nameKey(spelling), entity.id);
      }
      const roles = new Map<number, string>();
      for (const [unit, named] of index.named.entries()) {
        const chapter = timeline[unit];
        const settingId = chapter.setting === undefined ? undefined : placeKeys.get(nameKey(chapter.setting));
        if (settingId !== undefined) {
          const place = index.route(settingId, unit);
          const history = settings.get(place) ?? new Map<string, Set<number>>();
          history.set(chapter.strand, new Set([...(history.get(chapter.strand) ?? []), index.units[unit].through.chapter]));
          settings.set(place, history);
        }
        for (const [into, joined] of index.joins[unit]) {
          for (const tallies of [appearances, settings]) {
            const history = tallies.get(into) ?? new Map<string, Set<number>>();
            for (const { id } of joined) {
              for (const [strand, chapters] of tallies.get(id) ?? []) {
                history.set(strand, new Set([...(history.get(strand) ?? []), ...chapters]));
              }
              tallies.delete(id);
            }
            if (history.size) tallies.set(into, history);
          }
          for (const { id } of joined) roles.delete(id);
        }
        for (const id of named) {
          if (index.kinds[id] !== 'place' && index.kinds[id] !== 'group') continue;
          const history = appearances.get(id) ?? new Map<string, Set<number>>();
          const chapters = history.get(chapter.strand) ?? new Set<number>();
          chapters.add(index.units[unit].through.chapter);
          history.set(chapter.strand, chapters);
          appearances.set(id, history);
        }
        const candidates = chapter.rebase ? appearances.keys() : rows[unit].keys();
        for (const id of candidates) {
          if (index.kinds[id] !== 'place' && index.kinds[id] !== 'group') continue;
          const mentions = appearances.get(id);
          const setHere = settings.get(id);
          const counts = setHere?.size ? setHere : mentions;
          const ranked = [...(counts ?? [])].sort(
            ([a, first], [b, second]) => second.size - first.size || Number(b === chapter.main) - Number(a === chapter.main) || a.localeCompare(b),
          );
          const dominant = ranked[0]?.[0];
          const required = index.kinds[id] === 'place' ? index.tiers[id] !== 'line' : ranked.length === 1;
          const eraOf = (strand: string) =>
            strand === chapter.main ? 'main story' : chapter.earlier.includes(strand) ? 'earlier time' : 'later time';
          const role = JSON.stringify([required, dominant, ranked.map(([strand]) => [strand, eraOf(strand)]).sort()]);
          const changed = roles.has(id) && roles.get(id) !== role;
          roles.set(id, role);
          const existing = rows[unit].get(id);
          const row = existing ?? (changed ? addRow(unit, id) : undefined);
          if (!row) continue;
          if (!existing) row.appeared = false;
          row.timelineRoleRequired = required;
          row.timelineRoleKey = role;
          if (changed) row.reviseTimelineRole = true;
          const tally = (history: Map<string, Set<number>> | undefined) =>
            [
              `main story ${history?.get(chapter.main)?.size ?? 0} chapters`,
              ...[...(history ?? [])].flatMap(([strand, chapters]) =>
                strand === chapter.main ? [] : [`${eraOf(strand)} "${chapter.labels?.[strand] ?? strand}" ${chapters.size} chapters`],
              ),
            ].join('; ');
          const primary = dominant && (dominant === chapter.main ? 'main story' : `${eraOf(dominant)} "${chapter.labels?.[dominant] ?? dominant}"`);
          row.notes!.unshift(
            `Timeline: set here in ${setHere?.size ? tally(setHere) : 'no chapter'}; mentioned in ${tally(mentions)}${
              primary ? `; ${setHere?.size ? 'mostly set here in' : 'mostly mentioned in'}: ${primary}` : ''
            }`,
          );
        }
      }
    }
    const indexed = new Map<string, { rows: CardRow[]; unit: number }>(
      index.units.flatMap(({ id, index: unit }) =>
        rows[unit].size ? [[id, { rows: [...rows[unit].values()], unit }] as [string, { rows: CardRow[]; unit: number }]] : [],
      ),
    );
    const result = { units: indexed, history };
    cache.set(review, result);
    return result;
  }

  const prepared = new WeakMap<object, ReturnType<typeof build>>();
  function prepare(ctx: Parameters<AiStep<StoryGuideSubject>['units']>[0], id: string) {
    const { timeline, index } = book(ctx);
    const { unit } = unitsWithRows(ctx).units.get(id)!;
    const prior = priorCards(ctx, 'cards', unit, timeline, index);
    let value = prepared.get(prior);
    if (!value) prepared.set(prior, (value = build(ctx, id, prior.cards)));
    return value;
  }

  function build(ctx: Parameters<AiStep<StoryGuideSubject>['units']>[0], id: string, cards: ReturnType<typeof priorCards>['cards']) {
    const { timeline, namesAt, merge, review, index } = book(ctx);
    const { units, history } = unitsWithRows(ctx);
    const { rows: scheduled, unit } = units.get(id)!;
    const era: CardEra = timeline?.[unit].earlier.includes(timeline[unit].strand) ? 'earlier' : 'present';
    const rows = scheduled.map((row) => {
      const card = cards.get(row.id);
      const next =
        row.timelineRoleKey && card?.texts.role && card.timelineRoleKey !== row.timelineRoleKey ? { ...row, reviseTimelineRole: true } : row;
      if (row.appeared === false || !openingCheckDue(card, era)) return next;
      const earlier = (history.get(row.id) ?? [])
        .filter((item) => item.unit < unit)
        .slice(-WORLD_RECHECK_NOTES)
        .map(({ note }) => note);
      return { ...next, recheck: true as const, notes: [...next.notes!, ...(earlier.length ? ['Earlier mentions:', ...earlier] : [])] };
    });
    const narration = index.narration.unit(unit);
    const series = Boolean(ctx.subject.seed && seriesIdentity(ctx));
    const batches = WORLD_FAMILIES.flatMap((family) => {
      const eligible = rows.filter(
        (row) => (row.appeared !== false || (row.reviseTimelineRole && cards.has(row.id))) && family.some((kind) => row.kind === kind),
      );
      return chunkRows(eligible, WORLD_ROWS_PER_REQUEST).map((batch, part) => {
        const user = batch
          .map((row) =>
            cardRowPrompt(
              { ...row, notes: [`kind: ${row.kind}`, ...row.notes!] },
              cards,
              era === 'earlier',
              series ? timeline?.[unit].strand : undefined,
              series,
            ),
          )
          .join('\n\n');
        return {
          batch,
          key: `world:${family.join(',')}${part ? `:${part + 1}` : ''}`,
          request: worldPrompt(family, [narration, user].filter(Boolean).join('\n\n'), era === 'earlier', series),
        };
      });
    });
    return {
      namesAt,
      rows,
      unit,
      era,
      cards,
      batches,
      series,
      selection: focus(merge, review, index),
    };
  }

  return {
    units: (ctx) => [...unitsWithRows(ctx).units.keys()].map((id) => ({ id })),
    fingerprint(ctx, { id }) {
      const { rows, cards, batches, era, selection } = prepare(ctx, id);
      return hashOf(
        'cards',
        id,
        batches.map(({ request }) => request),
        guardFingerprint(rows, cards),
        era,
        ...(benchFocus.length ? [benchFocus, selection?.ids] : []),
      );
    },
    async run(ctx, { id }) {
      const { namesAt, rows, unit, era, cards, batches, series } = prepare(ctx, id);
      return runCardUnit(ctx, 'cards', id, batches.length, benchFocus, benchDumpDir, async (complete, raw, rawKeys) => {
        const dropped: DropCounts = {};
        const answers = await awaitCardAnswers(
          batches.map(async ({ batch, key, request }) => {
            const replies: string[] = [];
            try {
              const answer = await askCardJson(
                (prompt) => complete(key, prompt),
                request,
                replies,
                (object) => readCardRows(object, 'cards'),
              );
              return { batch, answer, replies };
            } catch (error) {
              const reason = cardSkipReason(error);
              if (!reason) throw error;
              countDrop(dropped, `world-${reason}`);
              return { batch, answer: [] as unknown[], replies };
            }
          }),
        );
        raw.push(...answers.map(({ replies }) => replies));
        rawKeys.push(...batches.map(({ key }) => key));
        const names = namesAt(unit, storyLexicon(ctx.subject.text.language));
        const changes = answers.flatMap(({ batch, answer }) =>
          guardCards(batch, answer, cards, era, names, new Set(), dropped, undefined, series ? {} : undefined),
        );
        changes.push(
          ...guardCards(
            rows.filter(({ appeared, reviseTimelineRole, id }) => appeared === false && !(reviseTimelineRole && cards.has(id))),
            [],
            cards,
            era,
            names,
            new Set(),
            dropped,
          ),
        );
        return { unit, era, changes, events: [], raw, dropped, timelineRoles: true };
      });
    },
  };
}
