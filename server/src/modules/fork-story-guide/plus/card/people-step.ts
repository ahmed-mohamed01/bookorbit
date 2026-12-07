import { seriesIdentity } from '../series/series-identity';
import { causeGuard, recordedEventText, seriesEventWindow } from '../series/series-prompts';
import type { AiJobSkipReason } from '@bookorbit/types';
import type { AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import { profilesRows, unitText } from '../../../story-guides/pipeline/profiles-step';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import { cardFocus } from './bench-focus';
import { guardEvents, recordedEvents, shownEvent, type CardEvent } from './card-events';
import { hasPortrait, LATELY_STALE_UNITS, PEOPLE_ROWS_PER_REQUEST, type CardEra } from './card-fields';
import { applyCardChange, contentWords, countDrop, guardCards, openingCheckDue, readCardRows, type CardRow, type DropCounts } from './card-state';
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
import { dropOtherSubjects } from './other-subject';
import type { NarratorEntity } from '../narrator-ledger';
import { peoplePrompt } from './people-prompt';
import { CARRIED_PORTRAIT_RULE, guardPortrait, portraitRequest, portraitScenes, PORTRAIT_SYSTEM, PERSONA_PORTRAIT_SYSTEM } from './portrait';

// Bump when the people guard changes what it keeps, so cached answers are checked again.
const PEOPLE_GUARD_VERSION = 18;

export function peopleCardStep(benchFocus: readonly string[] = [], benchDumpDir?: string): Pick<AiStep<StoryGuideSubject>, 'fingerprint' | 'run'> {
  const book = cardContext();
  const focus = cardFocus(benchFocus);
  type Context = Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0];
  const prepared = new WeakMap<object, ReturnType<typeof build>>();
  const prepare = (ctx: Context, id: string) => {
    const { index, timeline } = book(ctx);
    const prior = priorCards(ctx, 'profiles', index.units.find((item) => item.id === id)!.index, timeline, index);
    let value = prepared.get(prior);
    if (!value) prepared.set(prior, (value = build(ctx, id, prior)));
    return value;
  };
  const build = (ctx: Context, id: string, prior: ReturnType<typeof priorCards>) => {
    const { text, merge, review, index, timeline, namesAt } = book(ctx);
    const { units, passages, kinds, tiers, named, joins, joinOf, route } = index;
    const unit = units.find((item) => item.id === id)!;
    const at = unit.index;
    const selection = focus(merge, review, index);
    const { events, rebased } = prior;
    const cards = new Map(prior.cards);
    const era: CardEra = timeline?.[at].earlier.includes(timeline[at].strand) ? 'earlier' : 'present';
    for (const [id, card] of cards) {
      const lately = card.texts.lately;
      if (!lately) continue;
      let last = lately.from;
      for (let unit = last + 1; unit < at; unit++) {
        const chapter = timeline?.[unit];
        if (named[unit].has(id) && (!chapter || chapter.strand === chapter.main)) last = unit;
        if (unit - last < LATELY_STALE_UNITS) continue;
        const texts = { ...card.texts };
        delete texts.lately;
        cards.set(id, { ...card, texts });
        break;
      }
    }
    const strings = new Map(
      [...cards].map(([entity, card]) => [
        entity,
        (hasPortrait({ kind: kinds[entity], tier: card.tier }) ? undefined : card.texts.intro?.text) ?? card.texts.line?.text ?? '',
      ]),
    );
    const datedReview = {
      ...review,
      joins: review.joins.map((join) => {
        const dates = joinOf.get(join.member)!;
        const passage = dates.endOfChapter && passages[dates.unit].at(-1);
        return passage ? { ...join, at: { ...join.at, passage: passage.id } } : join;
      }),
    };
    const rowName = (id: number, name = merge.entities[id].name, aliases: string[] = []) => {
      const publicName = index.narration.title(id) ?? name;
      const selfName = index.narration.selfName(id, at);
      const title = selfName ?? publicName;
      const seen = new Set([nameKey(title)]);
      return {
        name: title,
        aliases: [publicName, name, ...aliases].filter((alias) => {
          const key = nameKey(alias);
          if (seen.has(key) || index.narration.hidden(alias, at)) return false;
          seen.add(key);
          return true;
        }),
        ...(selfName && { selfName: true as const }),
      };
    };
    const rows: CardRow[] = profilesRows(at, text, merge, datedReview, strings)
      .filter(({ entity }) => tiers[entity] !== 'line' && (selection?.people(entity, at) ?? true))
      .map(({ entity, name, aliases }) => {
        const { narratorStandIn } = merge.entities[entity] as NarratorEntity;
        return {
          id: entity,
          ...rowName(entity, name, aliases),
          ...(narratorStandIn && { narratorStandIn }),
          kind: 'character',
          tier: tiers[entity],
          joined: joins[at].get(entity),
          ...index.row(entity, at),
        };
      });
    for (const id of index.narration.entities(at)) {
      const entity = merge.entities[id] as NarratorEntity;
      if (!entity.narratorStandIn || rows.some((row) => row.id === id) || selection?.people(id, at) === false) continue;
      rows.push({ id, name: entity.name, tier: tiers[id], kind: 'character', narratorStandIn: true });
    }
    const selected = new Set(rows.map(({ id }) => id));
    for (const [id, mark] of index.marks) {
      if (mark.type === 'role' || mark.from > at || selected.has(id) || tiers[id] === 'line' || selection?.people(id, at) === false) continue;
      if (mark.from !== at && !named[at].has(id)) continue;
      rows.push({
        id,
        ...rowName(id),
        kind: kinds[id],
        tier: tiers[id],
        joined: joins[at].get(id),
        ...(!named[at].has(id) && { appeared: false }),
        ...index.row(id, at),
      });
    }
    for (const id of rebased) {
      const card = cards.get(id)!;
      if (card.seenPresent || named[at].has(id) || rows.some((row) => row.id === id) || selection?.people(id, at) === false) continue;
      rows.push({ id, ...rowName(id), kind: kinds[id], tier: card.tier, appeared: false, reframeEarlier: true, ...index.row(id, at) });
    }
    if (era === 'present' && timeline) {
      for (const row of rows) {
        const card = cards.get(row.id);
        if (!row.reframeEarlier && card?.lineStrand && timeline[at].earlier.includes(card.lineStrand)) row.identityFromEarlier = true;
      }
    }
    for (const row of rows) {
      const card = cards.get(row.id);
      if (era === 'present' && row.kind === 'character' && row.tier === 'full' && !row.reframeEarlier && !card?.texts.line?.text.trim())
        row.lineRequired = true;
      if (row.appeared !== false && !row.reframeEarlier && !row.identityFromEarlier && !row.guise && openingCheckDue(card, era)) row.recheck = true;
    }
    if (selection && index.links.length) rows.sort((a, b) => Number(Boolean(b.guise || b.identities)) - Number(Boolean(a.guise || a.identities)));
    const rowIds = new Set(rows.map(({ id }) => id));
    const joining = [...joins[at]].flatMap(([id, joined]): CardRow[] =>
      !rowIds.has(id) && kinds[id] === 'character' && tiers[id] !== 'line' && (selection?.people(id, at) ?? true)
        ? [{ id, ...rowName(id), kind: 'character', tier: tiers[id], joined, appeared: false, ...index.row(id, at) }]
        : [],
    );

    const other = [...named[at]].filter(
      (id) =>
        !rowIds.has(id) &&
        (kinds[id] !== 'character' ||
          ((index.marks.get(id)?.type === 'persona' || index.marks.get(id)?.type === 'invented') && (!selection || selection.people(id, at)))),
    );
    const otherRows = other.map((id) => ({ id, ...rowName(id), kind: kinds[id], tier: 'line' as const, ...index.row(id, at) }));
    const eventRows = rows.filter(({ reframeEarlier }) => !reframeEarlier);
    const allowed = new Map([...eventRows.map(({ id }) => id), ...other].map((id) => [id, kinds[id]]));
    const series = Boolean(ctx.subject.seed && seriesIdentity(ctx));
    const routeAt = (id: number) => route(id, at);
    const standaloneRecorded = series
      ? []
      : recordedEvents(
          events,
          new Set([
            ...allowed.keys(),
            ...events.flatMap(({ who, where }) => [...who, ...(where === null ? [] : [where])].filter((id) => allowed.has(routeAt(id)))),
          ]),
        );
    const chapter = rows.some(({ appeared }) => appeared !== false) ? unitText(at, text) : '';
    const batches = chunkRows(rows, PEOPLE_ROWS_PER_REQUEST);
    const otherText = otherRows.map((row) => (row.guise ? cardRowPrompt(row, cards, false) : `${row.id} ${row.name} (${row.kind})`));
    const narration = index.narration.unit(at);
    const ask = (batch: readonly CardRow[], withEvents: boolean) => {
      // Events are asked once per unit, so that request must be able to name people from the other requests.
      const elsewhere = withEvents ? eventRows.filter((row) => !batch.includes(row)) : [];
      const ids = new Set([...batch.map(({ id }) => id), ...other, ...elsewhere.map(({ id }) => id)]);
      const recorded = series ? seriesEventWindow(events, ids, batch, cards, era === 'earlier', routeAt) : standaloneRecorded;
      const eventBlock = withEvents || series ? [recordedEventText(recorded)] : [];
      const user = [
        `<chapter>\n${chapter}\n</chapter>`,
        ...(narration ? [narration] : []),
        ...(timeline?.[at].labels?.[timeline[at].strand] ? [`Strand: ${timeline[at].labels![timeline[at].strand]}`] : []),
        `People:\n${batch.map((row) => cardRowPrompt(row, cards, era === 'earlier', timeline?.[at].strand, series)).join('\n')}`,
        `Also named: ${[...otherText, ...elsewhere.map(({ id, name, kind }) => `${id} ${name} (${kind})`)].join('; ') || 'none'}`,
        ...eventBlock,
      ].join('\n\n');
      const request = peoplePrompt(user, era, withEvents, batch.some(({ guise }) => guise) || otherRows.some(({ guise }) => guise), series);
      return { request, recorded };
    };
    const requests = batches.map((batch, batchIndex) => ask(batch, batchIndex === 0));
    return {
      unit,
      era,
      timeline,
      rebased,
      namesAt,
      cards,
      events,
      series,
      allowed,
      passages: passages[at],
      merge,
      kinds,
      rows,
      joining,
      batches,
      ask,
      requests,
      route,
      selection,
      index,
      rowName,
    };
  };
  return {
    fingerprint(ctx, { id }) {
      const { unit, requests, rows, joining, cards, events, era, timeline, rebased, selection, index, series } = prepare(ctx, id);
      return hashOf(
        'profiles',
        PEOPLE_GUARD_VERSION,
        id,
        requests.map(({ request }) => request),
        joining,
        guardFingerprint([...rows, ...joining], cards),
        events,
        era,
        timeline?.[unit.index],
        [...rebased].map((id) => [id, cards.get(id)]),
        PORTRAIT_SYSTEM,
        PERSONA_PORTRAIT_SYSTEM,
        ...(series ? [CARRIED_PORTRAIT_RULE] : []),
        [...index.invented],
        ...(benchFocus.length ? [benchFocus, selection?.ids] : []),
      );
    },
    async run(ctx, { id }) {
      const prepared = prepare(ctx, id);
      const {
        unit,
        era,
        timeline,
        rebased,
        namesAt,
        cards,
        events,
        series,
        allowed,
        passages,
        merge,
        kinds,
        joining,
        batches,
        ask,
        requests,
        route,
        selection,
        index,
        rowName,
      } = prepared;
      return runCardUnit(ctx, 'profiles', id, requests.length, benchFocus, benchDumpDir, async (complete, raw, rawKeys) => {
        const dropped: DropCounts = {};
        const rawSkips: Record<string, AiJobSkipReason> = {};
        const askPeople = async (rows: CardRow[], { request, recorded }: ReturnType<typeof ask>, key: string, withEvents: boolean) => {
          const replies: string[] = [];
          const value = await askCardJson(
            (prompt) => complete(key, prompt),
            request,
            replies,
            (answer) => {
              const people = readCardRows(answer, 'people');
              if (!people || (withEvents && answer.events !== undefined && !Array.isArray(answer.events))) return null;
              return { people, events: withEvents && Array.isArray(answer.events) ? (answer.events as unknown[]) : [] };
            },
          );
          return { rows, key, replies, withEvents, recorded, ...value };
        };
        const emptyAnswer = (rows: CardRow[], key: string) => ({ rows, key, replies: [], withEvents: false, recorded: [], people: [], events: [] });
        const dropBatch = (rows: CardRow[], key: string, reason: AiJobSkipReason) => {
          countDrop(dropped, `people-${reason}`);
          if (reason !== 'too-long') rawSkips[key] = reason;
          return emptyAnswer(rows, key);
        };
        // A runaway reply is random, so the rows are asked again in two halves before they are given up.
        const answers = (
          await awaitCardAnswers(
            batches.map(async (batch, batchIndex) => {
              const key = `people:${batchIndex}`;
              try {
                return [await askPeople(batch, requests[batchIndex], key, batchIndex === 0)];
              } catch (error) {
                const reason = cardSkipReason(error);
                if (!reason) throw error;
                if (reason !== 'too-long' || batch.length === 1) return [dropBatch(batch, key, reason)];
                const middle = Math.ceil(batch.length / 2);
                const halves = [batch.slice(0, middle), batch.slice(middle)];
                const retried = await awaitCardAnswers(
                  halves.map(async (half, part) => {
                    const withEvents = batchIndex === 0 && part === 0;
                    const halfKey = `${key}:${part}`;
                    try {
                      return await askPeople(half, ask(half, withEvents), halfKey, withEvents);
                    } catch (retryError) {
                      const retryReason = cardSkipReason(retryError);
                      if (!retryReason) throw retryError;
                      return dropBatch(half, halfKey, retryReason);
                    }
                  }),
                );
                return [emptyAnswer([], key), ...retried];
              }
            }),
          )
        ).flat();
        raw.push(...answers.map(({ replies }) => replies));
        rawKeys.push(...answers.map(({ key }) => key));
        const at = unit.index;

        const names = namesAt(at, storyLexicon(ctx.subject.text.language));
        // The retention exemption depends on events that survive every event guard.
        const eventAnswer = answers.find(({ withEvents }) => withEvents);
        const newEvents = series ? new Map<string, CardEvent>() : undefined;
        const accepted = guardEvents(
          eventAnswer?.events ?? [],
          allowed,
          events,
          eventAnswer?.recorded ?? [],
          passages,
          at,
          era,
          names,
          dropped,
          (entity) => route(entity, at),
          index.invented,
          series,
          newEvents,
        );
        const turningPoints = new Set(accepted.flatMap((event) => (event.weight === 3 && !event.claim ? event.who : [])));
        const bondKey = index.bondKey(at);
        const changes = answers.flatMap((answer) => {
          const { people, rows: batchRows, recorded } = answer;
          const batchEvents = answer === eventAnswer ? newEvents : undefined;
          const guard = series ? causeGuard(recorded, (id) => route(id, at), batchEvents) : undefined;
          return guardCards(
            batchRows,
            dropOtherSubjects(
              people,
              batchRows,
              merge,
              (entity) => kinds[entity] === 'character',
              (entity) => route(entity, at),
              dropped,
            ),
            cards,
            era,
            names,
            turningPoints,
            dropped,
            bondKey,
            guard && {
              cause(value, id, aliases) {
                const cause = guard.cause(value, id, aliases);
                if (!cause && typeof value === 'string' && !shownEvent(value, recorded, batchEvents)) countDrop(dropped, 'unknown-cause');
                return cause;
              },
            },
          );
        });
        changes.push(...guardCards(joining, [], cards, era, names, turningPoints, dropped, bondKey));
        const portraitRows = new Map([...prepared.rows, ...joining].map((row) => [row.id, row]));
        const changeById = new Map(changes.map((change) => [change.id, change]));
        for (const id of rebased) {
          const card = cards.get(id)!;
          if (selection && !selection.portrait(id, at)) continue;
          if (portraitRows.has(id) || !card.seenPresent) continue;
          const row = { id, ...rowName(id), kind: kinds[id], tier: card.tier, appeared: false as const, ...index.row(id, at) };
          if (!hasPortrait(row)) continue;
          portraitRows.set(id, row);
          const change = { id, tier: card.tier };
          changes.push(change);
          changeById.set(id, change);
        }
        const portraitRequests = [...portraitRows.values()].flatMap((row) => {
          if (!hasPortrait(row) || (selection && !selection.portrait(row.id, at))) return [];
          const change = changeById.get(row.id)!;
          const before = cards.get(row.id);
          const firstPresent =
            row.identityFromEarlier || (era === 'present' && Boolean(change.appeared && before?.appearances && !before.seenPresent));
          const scratch = new Map(before ? [[row.id, structuredClone(before)]] : []);
          const card = applyCardChange(scratch, change, at, era, timeline?.[at]);
          const strandRebased = rebased.has(row.id) && !index.seedOpenings?.get(at)?.has(row.id);
          const reset = Boolean(row.guise?.revealed || change.died || row.reframeEarlier) || (card.seenPresent && (strandRebased || firstPresent));
          const request = portraitRequest(
            row,
            card,
            reset || Boolean(change.confirmed) || (series && Boolean(row.recheck)),
            timeline?.[at],
            bondKey,
            series,
            era === 'present' || !card.seenPresent ? portraitScenes(passages, [row.name, ...(row.aliases ?? [])]) : [],
          );
          const previous = card.texts.intro?.text;
          if (reset && previous) (change.clear ??= []).push('intro');
          if (!request) return [];
          // Chapter scenes change every unit, so they stay out of the fingerprint that holds back a rejected portrait.
          const fingerprint = series ? hashOf(request.system, JSON.stringify({ ...JSON.parse(request.user), scenes: undefined })) : undefined;
          if (fingerprint && fingerprint === before?.rejectedPortrait) return [];
          return [{ request, change, previous: reset ? undefined : previous, fingerprint }];
        });
        if (portraitRequests.length) {
          const eventWords = [...events, ...accepted].map(({ text }) => contentWords(text));
          const portraits = await awaitCardAnswers(
            portraitRequests.map(async ({ request, change, previous, fingerprint }) => {
              const replies: string[] = [];
              try {
                const answer = await askCardJson(
                  (request) => complete(`portrait:${change.id}`, request),
                  request,
                  replies,
                  ({ summary }) => (typeof summary === 'string' ? summary : null),
                );
                const intro = guardPortrait(
                  answer,
                  previous,
                  eventWords,
                  { ...names, narratorStandIn: [...portraitRows.values()].some((row) => row.narratorStandIn) || undefined },
                  dropped,
                );
                if (intro) (change.texts ??= {}).intro = intro;
                else if (fingerprint) change.rejectedPortrait = fingerprint;
              } catch (error) {
                const reason = cardSkipReason(error);
                if (!reason) throw error;
                countDrop(dropped, `portrait-${reason}`);
              }
              return replies;
            }),
          );
          raw.push(...portraits);
          rawKeys.push(...portraitRequests.map(({ change }) => `portrait:${change.id}`));
        }
        return { unit: at, era, changes, events: accepted, raw, dropped, ...(Object.keys(rawSkips).length && { rawSkips }) };
      });
    },
  };
}
