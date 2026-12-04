import { Logger } from '@nestjs/common';
import { AiUnitSkipped, type AiRunContext, type AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { storyGuideKey } from '../../../story-guides/pipeline/assemble-step';
import { linesUnits } from '../../../story-guides/pipeline/lines-step';
import { entityKind } from '../../../story-guides/pipeline/merge-step';
import { parseJsonReply } from '../../../story-guides/pipeline/json-reply';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import { mergeResult, passageOrder, reviewResult, textResult } from '../../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { PassageSpan, StoryJoin, StoryReviewResult } from '../../../story-guides/pipeline/story-guide.types';
import { compareSpans } from '../member-dates';
import type { NarratorEntity, NarratorVerdict, PlusNarratorReview } from '../narrator-ledger';
import type { narratedView } from '../narrator-step';
import type { PlusMergeResult } from '../plus-merge';
import type { PlusJoin } from '../plus-review';
import { plusTextResult } from '../plus-mode';
import type { LedgerEntry } from './series-state';

export interface SeriesIdentity {
  keys: Record<number, string>;
  ledger: LedgerEntry[];
  joins: StoryJoin[];
  carryFrom: Record<number, number>;
  returningNarrator?: true;
}

const MAX_CANDIDATES = 200;
const BATCH_SIZE = 25;
const logger = new Logger('StoryGuidePlus');
type Context = AiRunContext<StoryGuideSubject>;
type Identity = Pick<LedgerEntry, 'name' | 'names' | 'kind' | 'guise' | 'standIn' | 'title'>;
type Match = { previous: LedgerEntry; names: readonly string[]; strict?: true };
type Candidate = { current: number; previous: LedgerEntry };

export function seriesIdentity(ctx: Context): SeriesIdentity | undefined {
  return ctx.results('series').get('book') as SeriesIdentity | undefined;
}

function identityOf(entity: NarratorEntity, kind: Identity['kind'], titles: Set<number>, guises: Set<number>): Identity {
  return {
    name: entity.name,
    names: [...new Set(entity.names.map(({ key }) => key))],
    kind,
    ...(titles.has(entity.id) && { title: true }),
    ...(guises.has(entity.id) && { guise: true }),
    ...(entity.narratorStandIn && { standIn: true }),
  };
}

function strictMatch(current: Identity, previous: LedgerEntry, shared: Set<string>): boolean {
  if (current.kind !== previous.kind || current.guise || previous.guise || current.standIn || previous.standIn || current.title || previous.title)
    return false;
  // A multiword label can also be a title. Require an independently attested spelling before joining it by code.
  return shared.size > 1 && [...shared].some((key) => key.includes(' '));
}

function reconcile(ctx: Context, matches: ReadonlyMap<number, Match>, current: ReadonlyMap<number, Identity>) {
  const merge = mergeResult(ctx);
  const review = reviewResult(ctx) as PlusNarratorReview;
  const narrator = review.narration?.identity;
  const opening = narrator?.backward ? narrator.opening : undefined;
  const narratorMembers = new Set(narrator?.members);
  const text = textResult(ctx);
  const order = passageOrder(text);
  const passageById = new Map(text.passages.map((passage) => [passage.id, passage]));
  const sightings = merge.entities.map(({ names }) =>
    names.reduce<PassageSpan | undefined>((first, { at }) => (!first || compareSpans(order, at, first) < 0 ? at : first), undefined),
  );
  const first = (id: number) => (id === narrator?.head && opening ? opening : sightings[id]);
  const byAppearance = (a: number, b: number) => {
    const left = first(a);
    const right = first(b);
    if (left && right) return compareSpans(order, left, right) || a - b;
    return Number(Boolean(right)) - Number(Boolean(left)) || a - b;
  };
  const allKeys = new Set(ctx.subject.seed?.ledger.flatMap(({ key, joins }) => [key, ...joins.map((item) => item.key)]));
  const suffixes = new Map<string, number>();
  const nextKey = (name: string) => {
    const base = storyGuideKey(name);
    let key = base;
    let suffix = suffixes.get(base) ?? 2;
    while (allKeys.has(key)) key = `${base}-${suffix++}`;
    suffixes.set(base, suffix);
    allKeys.add(key);
    return key;
  };
  const position = ctx.subject.volume!.position;
  const history = new Map(ctx.subject.seed?.ledger.map((entry) => [entry.key, entry]));
  const { units, unitOf } = linesUnits(text);
  const chapterEnd = new Map(units.map(({ index, through }) => [through.chapter, index]));
  const joinOf = new Map(review.joins.map((join: PlusJoin) => [join.member, join]));
  const root = (id: number) => {
    let join = joinOf.get(id);
    while (join) {
      id = join.into;
      join = joinOf.get(id);
    }
    return id;
  };
  const firstUnit = (id: number) => unitOf.get(first(id)?.passage ?? '') ?? 0;
  const headMatches = new Map<number, { entry: LedgerEntry; from: number }>();
  const strictHeads = new Set<number>();
  const conflicts = new Set<number>();
  for (const [id, { previous: entry, names: matchedNames, strict }] of matches) {
    const head = root(id);
    const names = new Set(matchedNames);
    const narratedAt =
      opening &&
      head === narrator?.head &&
      (id === head || narratorMembers.has(id)) &&
      !entry.guise &&
      !current.get(id)?.guise &&
      !current.get(head)?.guise
        ? unitOf.get(opening.passage)
        : undefined;
    const namedAt =
      narratedAt ??
      merge.entities[id].names.reduce((unit, { key, at }) => (names.has(key) ? Math.min(unit, unitOf.get(at.passage) ?? Infinity) : unit), Infinity);
    let from = Math.max(firstUnit(head), namedAt);
    for (let join = joinOf.get(id); join; join = joinOf.get(join.into)) {
      from = Math.max(from, (join.endOfChapter ? chapterEnd.get(join.chapter) : unitOf.get(join.at.passage)) ?? Infinity);
    }
    if (!Number.isFinite(from)) continue;
    if (strict) strictHeads.add(head);
    const existing = headMatches.get(head);
    if (existing && existing.entry.key !== entry.key) conflicts.add(head);
    if (!existing || from < existing.from) headMatches.set(head, { entry, from });
  }
  for (const id of conflicts) headMatches.delete(id);
  const joins: StoryJoin[] = [];
  const heads = new Map<string, number>();
  let modelOnlyJoins = 0;
  for (const [id, { entry, from }] of [...headMatches].sort(([a], [b]) => byAppearance(a, b))) {
    const head = heads.get(entry.key);
    if (head === undefined) {
      heads.set(entry.key, id);
      continue;
    }
    const at = first(head) ?? first(id);
    const chapter = at && passageById.get(at.passage)?.chapter;
    if (!at || chapter === undefined) continue;
    const join = { member: id, into: head, at, chapter, reveal: false };
    joins.push(join);
    if (!strictHeads.has(id) && !strictHeads.has(head)) modelOnlyJoins++;
    joinOf.set(id, join);
    const match = headMatches.get(head)!;
    match.from = Math.min(match.from, from);
    headMatches.delete(id);
  }
  const keys: Record<number, string> = {};
  const castMembers = new Map<number, number[]>();
  for (const { id, name } of [...merge.entities].sort((a, b) => byAppearance(a.id, b.id))) {
    const head = root(id);
    const previous = headMatches.get(head)?.entry;
    const match = previous?.joins.find((join) => join.name === nameKey(name));
    const used = castMembers.get(head) ?? [];
    if (id === head) keys[id] = previous?.key ?? nextKey(name);
    else keys[id] = match && !used.some((member) => keys[member] === match.key) ? match.key : nextKey(name);
    used.push(id);
    castMembers.set(head, used);
  }
  for (const [id, members] of castMembers) {
    const identity = current.get(id);
    if (!identity) continue;
    const key = keys[id];
    const previous = history.get(key);
    const historicalJoins = new Map(previous?.joins.map((join) => [join.key, join]));
    for (const member of members) {
      const key = keys[member];
      if (member !== id && !historicalJoins.has(key)) historicalJoins.set(key, { key, name: nameKey(merge.entities[member].name), first: position });
    }
    history.set(key, {
      ...identity,
      key,
      names: [...new Set([...(previous?.names ?? []), ...identity.names, ...members.flatMap((member) => current.get(member)?.names ?? [])])],
      first: previous?.first ?? position,
      last: position,
      joins: [...historicalJoins.values()],
      tier: previous?.tier ?? 'line',
    });
  }
  const carryFrom = Object.fromEntries([...headMatches].map(([id, { from }]) => [id, from]));
  const identity: SeriesIdentity = { keys, ledger: [...history.values()], joins, carryFrom };
  return { identity, modelOnlyJoins };
}

export function seriesIdentityStep(narrated: ReturnType<typeof narratedView>): AiStep<StoryGuideSubject> {
  return {
    id: 'series',
    version: 4,
    slot: 'careful',
    dependsOn: ['text', 'merge', 'review', 'pov-naming', 'identity'],
    units: (ctx) => (ctx.subject.volume?.role === 'main' && plusTextResult(ctx).mode !== 'nonfiction' ? [{ id: 'book' }] : []),
    fingerprint: (ctx) =>
      hashOf(
        ctx.subject.volume?.position,
        ctx.subject.seed?.ledger,
        ctx.subject.seed?.ledger.map(({ key }) => ctx.subject.seed?.cards[key]?.texts?.line?.text),
      ),
    async run(ctx) {
      const started = Date.now();
      const local = narrated(ctx);
      const review = reviewResult(local) as PlusNarratorReview;
      const merge = mergeResult(local);
      const titles = new Set(review.blocked.filter(({ reason }) => reason === 'honorific').map(({ id }) => id));
      const guises = new Set([
        ...(review.guiseLinks ?? []).map(({ guise }) => guise),
        ...((merge as PlusMergeResult).guises ?? []).map(({ entity }) => entity),
      ]);
      const castKinds = new Map(review.cast.map(({ id, kind }) => [id, kind]));
      const current = new Map(
        review.cast.flatMap(({ members }) =>
          members.map((id) => {
            const entity = merge.entities[id];
            return [id, identityOf(entity, castKinds.get(id) ?? entityKind(entity), titles, guises)] as const;
          }),
        ),
      );
      const currentNameCounts = new Map<string, number>();
      for (const { names } of current.values()) {
        for (const name of names) currentNameCounts.set(name, (currentNameCounts.get(name) ?? 0) + 1);
      }
      const byName = new Map<string, LedgerEntry[]>();
      for (const entry of ctx.subject.seed?.ledger ?? []) {
        for (const name of new Set(entry.names)) {
          const entries = byName.get(name) ?? [];
          entries.push(entry);
          byName.set(name, entries);
        }
      }
      const matches = new Map<number, Match>();
      const unresolved: Candidate[] = [];
      let capped = 0;
      const byPassageCount = [...current].sort(([a], [b]) => merge.entities[b].passages.length - merge.entities[a].passages.length);
      for (const [id, identity] of byPassageCount) {
        const candidates = new Map<string, { previous: LedgerEntry; shared: Set<string> }>();
        for (const name of identity.names) {
          for (const previous of byName.get(name) ?? []) {
            const match = candidates.get(previous.key) ?? { previous, shared: new Set<string>() };
            match.shared.add(name);
            candidates.set(previous.key, match);
          }
        }
        if (candidates.size === 1) {
          const [{ previous, shared }] = candidates.values();
          const names = [...shared].filter((name) => currentNameCounts.get(name) === 1 && byName.get(name)?.length === 1);
          if (names.length && strictMatch(identity, previous, shared)) {
            matches.set(id, { previous, names, strict: true });
            continue;
          }
        }
        for (const { previous } of candidates.values()) {
          if (previous.kind !== identity.kind) continue;
          if (unresolved.length < MAX_CANDIDATES) unresolved.push({ current: id, previous });
          else capped++;
        }
      }
      const strict = matches.size;
      const start = new Map<number, LedgerEntry[]>();
      let same = 0;
      for (let offset = 0; offset < unresolved.length; offset += BATCH_SIZE) {
        const batch = unresolved.slice(offset, offset + BATCH_SIZE);
        const data = batch.map(({ current: id, previous }, i) => ({
          id: i + 1,
          current: {
            ...current.get(id),
            names: current.get(id)!.names.slice(0, 8),
            notes: merge.entities[id].what.slice(0, 2).map(({ text }) => text.slice(0, 180)),
          },
          previous: {
            name: previous.name,
            names: previous.names.slice(0, 8),
            kind: previous.kind,
            guise: previous.guise,
            standIn: previous.standIn,
            line: ctx.subject.seed?.cards[previous.key]?.texts?.line?.text,
          },
        }));
        let accepted: unknown;
        try {
          const reply = await ctx.complete({
            system:
              'Decide which pairs are clearly the same story entry across books. Shared titles, surnames, disguises or similar roles alone are insufficient. When unsure, leave the pair out. Return JSON only as {"same":[1,2]} with the IDs of the pairs that match.',
            user: JSON.stringify(data),
            maxOutputTokens: 512,
          });
          if (reply.finish === 'stop') accepted = parseJsonReply(reply.text)?.same;
        } catch (error) {
          if (!(error instanceof AiUnitSkipped)) throw error;
        }
        if (!Array.isArray(accepted) || !accepted.every((id) => Number.isInteger(id) && id > 0 && id <= batch.length)) continue;
        for (const i of new Set(accepted as number[])) {
          const candidate = batch[i - 1];
          same++;
          const entries = start.get(candidate.current) ?? [];
          entries.push(candidate.previous);
          start.set(candidate.current, entries);
        }
      }
      for (const [id, [previous, ...others]] of start) {
        if (previous && !others.length) matches.set(id, { previous, names: previous.names });
      }
      const narrator = review.narration?.identity;
      const verdict = ctx.results('pov-naming').get('book') as NarratorVerdict | undefined;
      let returningNarrator = false;
      if (
        narrator &&
        !narrator.backward &&
        narrator.firstNarrated.passage !== narrator.naming.passage &&
        !current.get(narrator.head)?.guise &&
        verdict?.discovery === false
      ) {
        const cast = review.cast.find(({ id }) => id === narrator.head);
        const key = new Set(
          cast?.members.flatMap((id) => {
            const match = matches.get(id);
            return match ? [match.previous.key] : [];
          }),
        );
        const named = [narrator.head, ...narrator.members].some((id) => {
          const match = matches.get(id);
          return match && !match.previous.guise && !current.get(id)?.guise;
        });
        returningNarrator = key.size === 1 && named;
      }
      const { identity, modelOnlyJoins } = reconcile(returningNarrator ? narrated(ctx, true) : local, matches, current);
      logger.log(
        `[story_guide.series_identity] [end] jobId=${ctx.job.id} heads=${review.cast.length} strict=${strict} asked=${unresolved.length} capped=${capped} same=${same} joins=${identity.joins.length} modelOnlyJoins=${modelOnlyJoins} durationMs=${Date.now() - started} - series identities resolved`,
      );
      if (returningNarrator) identity.returningNarrator = true;
      return identity;
    },
  };
}

export function seriesView() {
  const cache = new WeakMap<SeriesIdentity, ReadonlyMap<string, unknown>>();
  return <T extends Context>(ctx: T): T => {
    const series = seriesIdentity(ctx);
    if (!series?.joins.length) return ctx;
    let view = cache.get(series);
    if (!view) {
      const review = reviewResult(ctx);
      const merge = new Map(series.joins.map(({ member, into }) => [member, into]));
      const cast = new Map(review.cast.filter(({ id }) => !merge.has(id)).map((entry) => [entry.id, { ...entry, members: [...entry.members] }]));
      for (const entry of review.cast) {
        const into = merge.get(entry.id);
        if (into !== undefined) cast.get(into)!.members.push(...entry.members);
      }
      const joins = review.joins.map((join) => ({ ...join, into: merge.get(join.into) ?? join.into }));
      const next: StoryReviewResult = { ...review, joins: [...joins, ...series.joins], cast: [...cast.values()] };
      view = new Map([['cast', next]]);
      cache.set(series, view);
    }
    return { ...ctx, results: (id) => (id === 'review' ? view! : ctx.results(id)) };
  };
}
