import { AiUnitSkipped, type AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { profilesRows, unitText } from '../../../story-guides/pipeline/profiles-step';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import { cardFocus } from './bench-focus';
import { guardEvents, recordedEvents } from './card-events';
import { hasPortrait, LATELY_STALE_UNITS, PEOPLE_ROWS_PER_REQUEST, type CardEra } from './card-fields';
import { applyCardChange, contentWords, countDrop, guardCards, readCardRows, type CardRow, type DropCounts } from './card-state';
import { askCardJson, awaitCardAnswers, cardContext, cardRowPrompt, guardFingerprint, priorCards, runCardUnit } from './card-step';
import { dropOtherSubjects } from './other-subject';
import { peoplePrompt } from './people-prompt';
import { guardPortrait, portraitRequest, PORTRAIT_SYSTEM, PERSONA_PORTRAIT_SYSTEM } from './portrait';

export function peopleCardStep(benchFocus: readonly string[] = []): Pick<AiStep<StoryGuideSubject>, 'fingerprint' | 'run'> {
  const book = cardContext();
  const focus = cardFocus(benchFocus);
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const { text, merge, review, index, timeline, namesAt } = book(ctx);
    const { units, passages, kinds, tiers, named, joins, joinOf, route } = index;
    const unit = units.find((item) => item.id === id)!;
    const at = unit.index;
    const selection = focus(merge, review, index);
    const { cards, events, rebased } = priorCards(ctx, 'profiles', at, timeline);
    const era: CardEra = timeline?.[at].earlier.includes(timeline[at].strand) ? 'earlier' : 'present';
    for (const [id, card] of cards) {
      const lately = card.texts.lately;
      if (!lately) continue;
      let last = lately.from;
      for (let unit = last + 1; unit < at; unit++) {
        const chapter = timeline?.[unit];
        if (named[unit].has(id) && (!chapter || chapter.strand === chapter.main)) last = unit;
        if (unit - last < LATELY_STALE_UNITS) continue;
        delete card.texts.lately;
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
    const rows: CardRow[] = profilesRows(at, text, merge, datedReview, strings)
      .filter(({ entity }) => tiers[entity] !== 'line' && (selection?.people(entity, at) ?? true))
      .map(({ entity, name, aliases }) => ({
        id: entity,
        name,
        aliases,
        kind: 'character',
        tier: tiers[entity],
        joined: joins[at].get(entity),
        ...index.row(entity, at),
      }));
    const selected = new Set(rows.map(({ id }) => id));
    for (const [id, mark] of index.marks) {
      if (mark.type === 'role' || mark.from > at || selected.has(id) || tiers[id] === 'line' || selection?.people(id, at) === false) continue;
      if (mark.from !== at && !named[at].has(id)) continue;
      rows.push({
        id,
        name: merge.entities[id].name,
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
      rows.push({ id, name: merge.entities[id].name, kind: kinds[id], tier: card.tier, appeared: false, reframeEarlier: true, ...index.row(id, at) });
    }
    if (era === 'present' && timeline) {
      for (const row of rows) {
        const card = cards.get(row.id);
        if (!row.reframeEarlier && card?.lineStrand && timeline[at].earlier.includes(card.lineStrand)) row.identityFromEarlier = true;
      }
    }
    if (selection && index.links.length) rows.sort((a, b) => Number(Boolean(b.guise || b.identities)) - Number(Boolean(a.guise || a.identities)));
    const rowIds = new Set(rows.map(({ id }) => id));
    const joining = [...joins[at]].flatMap(([id, joined]): CardRow[] =>
      !rowIds.has(id) && kinds[id] === 'character' && tiers[id] !== 'line' && (selection?.people(id, at) ?? true)
        ? [{ id, name: merge.entities[id].name, kind: 'character', tier: tiers[id], joined, appeared: false, ...index.row(id, at) }]
        : [],
    );

    const other = [...named[at]].filter(
      (id) =>
        !rowIds.has(id) &&
        (kinds[id] !== 'character' ||
          ((index.marks.get(id)?.type === 'persona' || index.marks.get(id)?.type === 'invented') && (!selection || selection.people(id, at)))),
    );
    const otherRows = other.map((id) => ({ id, name: merge.entities[id].name, kind: kinds[id], tier: 'line' as const, ...index.row(id, at) }));
    const allowed = new Map(
      [
        ...rows
          .slice(0, PEOPLE_ROWS_PER_REQUEST)
          .filter(({ reframeEarlier }) => !reframeEarlier)
          .map(({ id }) => id),
        ...other,
      ].map((id) => [id, kinds[id]]),
    );
    const recorded = recordedEvents(
      events,
      new Set([
        ...allowed.keys(),
        ...events.flatMap(({ who, where }) => [...who, ...(where === null ? [] : [where])].filter((id) => allowed.has(route(id, at)))),
      ]),
    );
    const chapter = rows.some(({ appeared }) => appeared !== false) ? unitText(at, text) : '';
    const batches = [rows.slice(0, PEOPLE_ROWS_PER_REQUEST), rows.slice(PEOPLE_ROWS_PER_REQUEST)].filter((batch) => batch.length);
    const otherText = otherRows.map((row) => (row.guise ? cardRowPrompt(row, cards, false) : `${row.id} ${row.name} (${row.kind})`));
    const alsoNamed = `Also named: ${otherText.join('; ') || 'none'}`;
    const requests = batches.map((batch, batchIndex) => {
      const eventBlock =
        batchIndex === 0 ? [`Recorded events:\n${recorded.map(({ n, weight, text }) => `E${n} (${weight}) ${text}`).join('\n') || 'none'}`] : [];
      const user = [
        `<chapter>\n${chapter}\n</chapter>`,
        ...(timeline?.[at].labels?.[timeline[at].strand] ? [`Strand: ${timeline[at].labels![timeline[at].strand]}`] : []),
        `People:\n${batch.map((row) => cardRowPrompt(row, cards, era === 'earlier', timeline?.[at].strand)).join('\n')}`,
        alsoNamed,
        ...eventBlock,
      ].join('\n\n');
      return peoplePrompt(user, era, batchIndex === 0, batch.some(({ guise }) => guise) || otherRows.some(({ guise }) => guise));
    });
    return {
      unit,
      era,
      timeline,
      rebased,
      namesAt,
      cards,
      events,
      recorded,
      allowed,
      passages: passages[at],
      merge,
      kinds,
      rows,
      joining,
      requests,
      route,
      selection,
      index,
    };
  };
  return {
    fingerprint(ctx, { id }) {
      const { unit, requests, rows, joining, cards, events, era, timeline, rebased, selection, index } = prepare(ctx, id);
      return hashOf(
        'profiles',
        id,
        requests,
        joining,
        guardFingerprint([...rows, ...joining], cards),
        events,
        era,
        timeline?.[unit.index],
        [...rebased].map((id) => [id, cards.get(id)]),
        PORTRAIT_SYSTEM,
        PERSONA_PORTRAIT_SYSTEM,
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
        recorded,
        allowed,
        passages,
        merge,
        kinds,
        rows,
        joining,
        requests,
        route,
        selection,
        index,
      } = prepared;
      return runCardUnit(ctx, 'profiles', id, requests.length, benchFocus, async (complete, raw, rawKeys) => {
        const answers = await awaitCardAnswers(
          requests.map(async (request, batchIndex) => {
            const replies: string[] = [];
            const value = await askCardJson(
              (prompt) => complete(`people:${batchIndex}`, prompt),
              request,
              replies,
              (answer) => {
                const people = readCardRows(answer, 'people');
                if (!people || (batchIndex === 0 && answer.events !== undefined && !Array.isArray(answer.events))) return null;
                return {
                  people,
                  events: batchIndex === 0 && Array.isArray(answer.events) ? (answer.events as unknown[]) : [],
                };
              },
            );
            return { ...value, replies };
          }),
        );
        raw.push(...answers.map(({ replies }) => replies));
        rawKeys.push(...answers.map((_, index) => `people:${index}`));
        const at = unit.index;

        const names = namesAt(at, storyLexicon(ctx.subject.text.language));
        const dropped: DropCounts = {};
        // The retention exemption depends on events that survive every event guard.
        const accepted = guardEvents(
          answers[0]?.events ?? [],
          allowed,
          events,
          recorded,
          passages,
          at,
          era,
          names,
          dropped,
          (entity) => route(entity, at),
          index.invented,
        );
        const turningPoints = new Set(accepted.flatMap((event) => (event.weight === 3 && !event.claim ? event.who : [])));
        const bondKey = index.bondKey(at);
        const changes = answers.flatMap(({ people }, batch) => {
          const batchRows = batch === 0 ? rows.slice(0, PEOPLE_ROWS_PER_REQUEST) : rows.slice(PEOPLE_ROWS_PER_REQUEST);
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
          );
        });
        changes.push(...guardCards(joining, [], cards, era, names, turningPoints, dropped, bondKey));
        const portraitRows = new Map([...rows, ...joining].map((row) => [row.id, row]));
        const changeById = new Map(changes.map((change) => [change.id, change]));
        for (const id of rebased) {
          const card = cards.get(id)!;
          if (selection && !selection.portrait(id, at)) continue;
          if (portraitRows.has(id) || !card.seenPresent) continue;
          const row = { id, name: merge.entities[id].name, kind: kinds[id], tier: card.tier, appeared: false as const, ...index.row(id, at) };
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
          const card = applyCardChange(cards, change, at, era, timeline?.[at]);
          const reset =
            Boolean(row.guise?.revealed || change.died || row.reframeEarlier) || (card.seenPresent && (rebased.has(row.id) || firstPresent));
          const request = portraitRequest(row, card, reset || Boolean(change.confirmed), timeline?.[at], bondKey);
          const previous = card.texts.intro?.text;
          if (reset && previous) (change.clear ??= []).push('intro');
          return request ? [{ request, change, previous: reset ? undefined : previous }] : [];
        });
        if (portraitRequests.length) {
          const eventWords = [...events, ...accepted].map(({ text }) => contentWords(text));
          const portraits = await awaitCardAnswers(
            portraitRequests.map(async ({ request, change, previous }) => {
              const replies: string[] = [];
              try {
                const answer = await askCardJson(
                  (request) => complete(`portrait:${change.id}`, request),
                  request,
                  replies,
                  ({ summary }) => (typeof summary === 'string' ? summary : null),
                );
                const intro = guardPortrait(answer, previous, eventWords, names, dropped);
                if (intro) (change.texts ??= {}).intro = intro;
              } catch (error) {
                if (!(error instanceof AiUnitSkipped)) throw error;
                countDrop(dropped, `portrait-${error.reason}`);
              }
              return replies;
            }),
          );
          raw.push(...portraits);
          rawKeys.push(...portraitRequests.map(({ change }) => `portrait:${change.id}`));
        }
        return { unit: at, era, changes, events: accepted, raw, dropped };
      });
    },
  };
}
