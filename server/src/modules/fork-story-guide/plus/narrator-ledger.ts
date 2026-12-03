import { entityKind } from '../../story-guides/pipeline/merge-step';
import { laterNames, linesUnits } from '../../story-guides/pipeline/lines-step';
import { escapeRegExp, nameKey, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { toldInFirstPerson } from '../../story-guides/pipeline/names-step';
import { passageOrder } from '../../story-guides/pipeline/step-context';
import type { StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import type {
  PassageSpan,
  StoryMergedEntity,
  StoryMergeResult,
  StoryNamesResult,
  StoryReviewResult,
} from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage, TextStepResult } from '../../story-guides/pipeline/text-step';
import { compareSpans } from './member-dates';
import type { PlusMergeResult } from './plus-merge';
import type { PlusJoin, PlusReviewResult } from './plus-review';

export interface NarratorNames extends StoryNamesResult {
  narratorAt?: PassageSpan;
  narratorSelfName?: string;
}

interface Candidate {
  name: string;
  at: PassageSpan;
  primary?: true;
  privateAt?: PassageSpan;
}

interface RawPassage {
  passage: string;
  chapter: number;
  firstPerson: boolean;
  name?: string;
  at?: PassageSpan;
}

export interface RawNarration {
  passages: RawPassage[];
  candidates: Candidate[];
}

export function rawNarration(passages: readonly StoryPassage[], names: ReadonlyMap<string, NarratorNames>, lexicon: StoryLexicon): RawNarration {
  const candidates = new Map<string, Candidate>();
  const readings = passages.map(({ id, chapter, text }) => {
    const firstPerson = toldInFirstPerson(text, lexicon);
    const answer = names.get(id);
    const entry = firstPerson ? answer?.entries.find(({ name }) => name === answer.narrator) : undefined;
    const reading = { passage: id, chapter, firstPerson };
    if (!entry) return reading;
    const at = answer?.narratorAt ?? entry.at[entry.name];
    for (const name of [entry.name, ...entry.aliases]) {
      const key = nameKey(name);
      const candidate: Candidate = candidates.get(key) ?? { name, at: name === entry.name ? at : entry.at[name] };
      if (name === entry.name) candidate.primary = true;
      if (answer?.narratorSelfName && key === nameKey(answer.narratorSelfName)) candidate.privateAt ??= name === entry.name ? at : entry.at[name];
      candidates.set(key, candidate);
    }
    return { ...reading, name: entry.name, at };
  });
  return { passages: readings, candidates: [...candidates.values()] };
}

function narratorReadingCounts(raw: RawNarration) {
  const counts = new Map<string, number>();
  let total = 0;
  for (const { name } of raw.passages) {
    if (!name) continue;
    const key = nameKey(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    total++;
  }
  const dominant = total >= 5 ? [...counts].find(([, count]) => count * 5 >= total * 4)?.[0] : undefined;
  return { counts, dominant };
}

export function misreadNarratorPassages(raw: RawNarration, names: ReadonlyMap<string, StoryNamesResult>): string[] {
  const { counts, dominant } = narratorReadingCounts(raw);
  if (dominant === undefined) return [];
  const rivals = new Set([...counts].filter(([key, count]) => key !== dominant && count <= 2).map(([key]) => key));
  if (rivals.size === 0) return [];
  const plain = new Set<string>();
  for (const { narrator, entries } of names.values()) {
    const narratorKey = narrator && nameKey(narrator);
    for (const { name } of entries) {
      const key = nameKey(name);
      if (key !== narratorKey && rivals.has(key)) plain.add(key);
    }
  }
  return raw.passages.flatMap(({ name, passage }) => (name && plain.has(nameKey(name)) ? [passage] : []));
}

export interface NarratorVerdict {
  knownFromStart: boolean;
  discovery: boolean;
  selfName: string | null;
  selfNameShared?: boolean;
  otherNames: string[];
  sameHeads?: number[];
}

const MIN_NARRATOR_READINGS = 3;

export function narratorVotes(raw: RawNarration, merge: StoryMergeResult, review: Pick<StoryReviewResult, 'cast'>) {
  const heads = new Map(review.cast.flatMap(({ id, members }) => members.map((member) => [member, id])));
  const named = new Map<string, { member: number; head: number }>();
  const narrators = new Map<number, { head: number; count: number; name: string; readings: { passage: string; offset: number }[] }>();
  let first: RawPassage | undefined;
  let count = 0;
  let unresolved = 0;
  for (const reading of raw.passages) {
    if (!reading.firstPerson) continue;
    first ??= reading;
    count++;
    if (!reading.name) continue;
    const member = merge.placement[reading.passage]?.[nameKey(reading.name)];
    const head = member === undefined ? undefined : heads.get(member);
    if (head === undefined) {
      unresolved++;
      continue;
    }
    named.set(reading.passage, { member, head });
    const at = { passage: reading.passage, offset: reading.at?.offset ?? 0 };
    const candidate = narrators.get(head);
    if (candidate) {
      candidate.count++;
      candidate.readings.push(at);
    } else narrators.set(head, { head, count: 1, name: reading.name, readings: [at] });
  }
  const dominant = unresolved * 5 <= unresolved + named.size && count / raw.passages.length >= 0.6;
  const ranked = [...narrators.values()].sort((a, b) => b.count - a.count);
  const major = ranked.filter(({ count }) => count >= MIN_NARRATOR_READINGS);
  const voices = major.length ? major : ranked;
  return {
    first,
    named,
    single: dominant && narrators.size === 1 ? ranked[0].head : undefined,
    lead: dominant && voices.length === 1 ? voices[0].head : undefined,
    split: dominant && voices.length > 1 ? voices.slice(0, 4) : [],
  };
}

type Reason = 'named-here' | 'run-fill' | 'known-from-start' | 'forward-fill' | 'stand-in' | 'rival' | 'none';

interface Decision {
  passage: string;
  reason: Reason;
  entity?: number;
  run?: number;
}

export interface NarrationLedger {
  decisions: Decision[];
  identity?: {
    head: number;
    title: string;
    members: number[];
    backward: boolean;
    firstNarrated: PassageSpan;
    opening: PassageSpan;
    naming: PassageSpan;
    standIn?: { name: string; at: PassageSpan };
    sameHeads?: number[];
  };
  selfNames?: { entity: number; name: string; at: PassageSpan; shared?: true }[];
  discovery?: true;
}

export type PlusNarratorReview = PlusReviewResult & { narration?: NarrationLedger };
export type NarratorEntity = StoryMergedEntity & { narratorStandIn?: true; narratorOpening?: PassageSpan };

const standInNames: Readonly<Record<string, string>> = { en: 'Narrator', es: 'Narrador' };

function openingSpan(passage: StoryPassage): PassageSpan {
  const word = /\S+/u.exec(passage.text)!;
  return { passage: passage.id, offset: word.index, text: word[0] };
}

export function resolveNarration(
  text: TextStepResult,
  merge: PlusMergeResult,
  review: PlusReviewResult,
  verdict: NarratorVerdict | undefined,
  language?: string | null,
): NarrationLedger {
  const raw = merge.rawNarration;
  if (!raw) return { decisions: [] };
  const { first, named, lead: single, split } = narratorVotes(raw, merge, review);
  const splitHeads = new Set(split.map(({ head }) => head));
  const sameHeads = new Set(verdict?.sameHeads);
  const confirmedSplit = sameHeads.size > 1 && [...sameHeads].every((head) => splitHeads.has(head));
  const identityHeads = confirmedSplit ? sameHeads : new Set(single === undefined ? [] : [single]);
  const identityVotes = new Map([...named].filter(([, { head }]) => identityHeads.has(head)));
  const positions = passageOrder(text);
  const source = (id: string) => text.passages[positions.get(id)!];
  const firstNamed = raw.passages.find(({ passage }) => identityVotes.has(passage));
  const identityHead = single ?? (confirmedSplit && firstNamed ? identityVotes.get(firstNamed.passage)?.head : undefined);
  const backward = verdict?.knownFromStart === true && !verdict.discovery;
  const beforeNaming = firstNamed ? raw.passages.slice(0, positions.get(firstNamed.passage)) : [];
  const hasStandIn = identityHead !== undefined && !backward && beforeNaming.filter(({ firstPerson }) => firstPerson).length >= 2;
  const joins = new Map(review.joins.map((join) => [join.member, join]));
  const selfKeys = new Set(raw.candidates.filter(({ privateAt }) => privateAt).map(({ name }) => nameKey(name)));
  const verdictKey = verdict?.selfName ? nameKey(verdict.selfName) : undefined;
  if (verdictKey) selfKeys.add(verdictKey);
  const dominant = selfKeys.size ? narratorReadingCounts(raw).dominant : undefined;
  const opensNaming = dominant !== undefined && (backward || (firstNamed?.name !== undefined && nameKey(firstNamed.name) === dominant));
  const publicSelfName = opensNaming && selfKeys.delete(dominant) ? dominant : undefined;
  const privateKeys = new Set(selfKeys);
  if (verdictKey && verdict?.selfNameShared) privateKeys.delete(verdictKey);
  let identity: NarrationLedger['identity'];
  if (identityHead !== undefined && first && firstNamed?.at) {
    const votes = new Set([...identityVotes.values()].map(({ member }) => member));
    const worldNames = (verdict?.otherNames ?? []).map(nameKey);
    const candidates = raw.candidates.filter(({ name }) => !selfKeys.has(nameKey(name)));
    const namingIndex = positions.get(firstNamed.passage)!;
    const visible = candidates.filter(({ at }) => backward || positions.get(at.passage)! <= namingIndex);
    const readings = new Map<string, number>();
    for (const { passage, name } of raw.passages) {
      if (name && identityVotes.has(passage)) readings.set(nameKey(name), (readings.get(nameKey(name)) ?? 0) + 1);
    }
    const readCount = (name: string) => readings.get(nameKey(name)) ?? 0;
    const mostRead = visible.reduce<(typeof visible)[number] | undefined>(
      (best, item) => (!best || readCount(item.name) > readCount(best.name) ? item : best),
      undefined,
    );
    const preferred =
      visible.find(({ name }) => (publicSelfName ?? worldNames[0]) === nameKey(name)) ??
      (mostRead && firstNamed.name && readCount(mostRead.name) > readCount(firstNamed.name) ? mostRead : undefined);
    const publicHead = (id: number) => votes.has(id) && !selfKeys.has(nameKey(merge.entities[id].name));
    const preferredHead = preferred && [...votes].find((id) => nameKey(merge.entities[id].name) === nameKey(preferred.name));
    const fallbackTitle = standInNames[language?.split('-')[0] ?? 'en'] ?? standInNames.en;
    const firstMember = identityVotes.get(firstNamed.passage)!.member;
    const head =
      preferredHead ??
      (backward && publicHead(identityHead) ? identityHead : ((publicHead(firstMember) ? firstMember : [...votes].find(publicHead)) ?? firstMember));
    const title =
      preferred?.name ??
      (!backward && firstNamed.name && !selfKeys.has(nameKey(firstNamed.name)) ? firstNamed.name : undefined) ??
      (publicHead(head) ? merge.entities[head].name : candidates[0]?.name) ??
      fallbackTitle;
    const openingPassage = confirmedSplit && named.has(first.passage) && !identityVotes.has(first.passage) ? firstNamed.passage : first.passage;
    const firstNarrated = openingSpan(source(openingPassage));
    const standIn = hasStandIn ? { name: fallbackTitle, at: firstNarrated } : undefined;
    identity = {
      head,
      title,
      members: [...votes],
      backward,
      firstNarrated,
      opening: backward ? firstNarrated : firstNamed.at,
      naming: firstNamed.at,
      ...(standIn && { standIn }),
      ...(confirmedSplit && { sameHeads: [...sameHeads] }),
    };
  }
  const memberAt = (head: number, index: number) => {
    const vote = raw.passages[index];
    const local = named.get(vote.passage);
    if (local) {
      const join = joins.get(local.member);
      return join && (positions.get(join.at.passage)! > index || (join.endOfChapter && join.chapter >= vote.chapter)) ? local.member : head;
    }
    return head;
  };
  const decisions: Decision[] = [];
  for (let start = 0; start < raw.passages.length;) {
    const { chapter, firstPerson, passage } = raw.passages[start];
    if (!firstPerson) {
      decisions.push({ passage, reason: 'none' });
      start++;
      continue;
    }
    let end = start + 1;
    while (raw.passages[end]?.firstPerson && raw.passages[end].chapter === chapter) end++;
    const heads = new Set(
      raw.passages.slice(start, end).flatMap(({ passage }) => {
        const vote = named.get(passage);
        return vote ? [vote.head] : [];
      }),
    );
    const runHead = heads.size === 1 ? [...heads][0] : undefined;
    const rivalRun = [...heads].some((head) => !identityHeads.has(head));
    // A dated member remains the reader's name for the run until its join is visible.
    const runMember = raw.passages
      .slice(start, end)
      .map(({ passage }) => named.get(passage)?.member)
      .find((member) => member !== undefined);
    const runJoin = runMember === undefined ? undefined : joins.get(runMember);
    for (let at = start; at < end; at++) {
      const { passage } = raw.passages[at];
      const vote = named.get(passage);
      const record = (reason: Reason, entity?: number) => decisions.push({ passage, run: start, reason, ...(entity !== undefined && { entity }) });
      if (identity && (vote ? identityVotes.has(passage) : !rivalRun)) {
        if (vote) record('named-here', identity.head);
        else if (at >= positions.get(identity.naming.passage)!)
          record(runHead === single || (confirmedSplit && heads.size > 0) ? 'run-fill' : 'forward-fill', identity.head);
        else if (backward) record('known-from-start', identity.head);
        else if (identity.standIn) record('stand-in', merge.entities.length);
        else record('none');
      } else if (vote) record('named-here', memberAt(vote.head, at));
      else if (heads.size > 1) record('rival');
      else if (runHead !== undefined) {
        const beforeJoin = runJoin && (positions.get(runJoin.at.passage)! > at || (runJoin.endOfChapter && runJoin.chapter >= chapter));
        record('run-fill', beforeJoin ? runMember : runHead);
      } else record('none');
    }
    start = end;
  }
  const selfNames = raw.candidates.flatMap(({ name, at: first, privateAt }) => {
    const at = privateAt ?? first;
    const key = nameKey(name);
    if (!selfKeys.has(key)) return [];
    const local = named.get(at.passage);
    const entity = identity && (!local || identityHeads.has(local.head)) ? identity.head : local && memberAt(local.head, positions.get(at.passage)!);
    if (entity === undefined) return [];
    return [{ entity, name, at, ...(!privateKeys.has(key) && { shared: true as const }) }];
  });
  return {
    decisions,
    ...(identity && { identity }),
    ...(selfNames.length && { selfNames }),
    ...(verdict?.discovery && { discovery: true as const }),
  };
}

export function returningNarration(ledger: NarrationLedger): NarrationLedger {
  const identity = ledger.identity;
  if (!identity || identity.backward || ledger.discovery) return ledger;
  const naming = ledger.decisions.findIndex(({ passage }) => passage === identity.naming.passage);
  const first = ledger.decisions.findIndex(({ passage }) => passage === identity.firstNarrated.passage);
  return {
    ...ledger,
    identity: { ...identity, opening: identity.firstNarrated, backward: true, standIn: undefined },
    decisions: ledger.decisions.map((decision, index) =>
      index >= first && index < naming && decision.run !== undefined && (decision.reason === 'stand-in' || decision.reason === 'none')
        ? { ...decision, reason: 'known-from-start', entity: identity.head }
        : decision,
    ),
  };
}

export function applyNarration(merge: PlusMergeResult, review: PlusReviewResult, ledger: NarrationLedger, text: TextStepResult) {
  const entities: NarratorEntity[] = [...merge.entities];
  let cast = review.cast;
  let guiseLinks = review.guiseLinks;
  let joins: PlusJoin[] = review.joins;
  const identity = ledger.identity;
  if (identity) {
    const { head, title, members, backward, firstNarrated, opening, naming, standIn } = identity;
    const votes = new Set(members);
    const original = cast.find((entry) => entry.members.includes(head))!;
    const joinedHeads = new Set(identity.sameHeads ?? [original.id]);
    const oldJoins = new Map(joins.map((join) => [join.member, join]));
    const oldHeadLink = oldJoins.get(head);
    const order = passageOrder(text);
    const chapterOf = new Map(text.passages.map(({ id, chapter }) => [id, chapter]));
    const joined = new Set(cast.flatMap(({ id, members }) => (joinedHeads.has(id) ? members : [])));
    joins = joins.filter(({ member }) => !joined.has(member));
    const dated = { into: head, at: firstNarrated, chapter: chapterOf.get(firstNarrated.passage)!, reveal: false };
    for (const member of joined) {
      if (member === head) continue;
      const link = oldJoins.get(member);
      const inherited = link && (!oldHeadLink || compareSpans(order, link.at, oldHeadLink.at) >= 0) ? link : oldHeadLink;
      const atOpening = (backward || identity.sameHeads) && (votes.has(member) || joinedHeads.has(member));
      joins.push({ ...(atOpening ? dated : (inherited ?? dated)), member, into: head });
    }
    for (const id of votes) {
      const entity = entities[id];
      entities[id] = { ...entity, passages: entity.passages.filter((id) => order.get(id)! >= order.get(opening.passage)!) };
    }
    if (joinedHeads.size > 1 || head !== original.id)
      guiseLinks = guiseLinks?.map((link) => (joinedHeads.has(link.of) ? { ...link, of: head } : link));
    entities[head] = { ...entities[head], name: title, narratorOpening: opening };
    if (standIn) {
      const member = entities.length;
      entities.push({
        id: member,
        name: standIn.name,
        first: standIn.at.passage,
        narratorStandIn: true,
        narratorOpening: standIn.at,
        names: [],
        what: [],
        passages: [],
        kinds: [{ passage: standIn.at.passage, kind: 'character' }],
      });
      joined.add(member);
      joins.push({ member, into: head, chapter: chapterOf.get(naming.passage)!, at: naming, reveal: true });
    }
    cast = cast
      .filter((entry) => entry === original || !joinedHeads.has(entry.id))
      .map((entry) =>
        entry === original
          ? { ...entry, id: head, name: title, kind: 'character', members: [head, ...[...joined].filter((id) => id !== head)] }
          : entry,
      );
  }
  const appearances = new Map<number, string[]>();
  for (const { passage, entity } of ledger.decisions) {
    if (entity === undefined) continue;
    const seen = appearances.get(entity) ?? [];
    seen.push(passage);
    appearances.set(entity, seen);
  }
  for (const [id, passages] of appearances) {
    const entity = entities[id];
    entities[id] = {
      ...entity,
      passages: [...new Set([...entity.passages, ...passages])],
      ...(entityKind(entity) !== 'character' && { kinds: [{ passage: passages[0], kind: 'character' }] }),
    };
  }
  return { merge: { ...merge, entities }, review: { ...review, cast, joins, guiseLinks, narration: ledger } satisfies PlusNarratorReview };
}

// Format 1 needs a placeable name for visibility even where the prose uses only first person.
export function narratorAnchors(merge: StoryMergeResult, review: PlusNarratorReview, text: TextStepResult): StoryMergeResult {
  const identity = review.narration?.identity;
  if (!identity) return merge;
  const voteIds = new Set(identity.members);
  const order = passageOrder(text);
  return {
    ...merge,
    entities: merge.entities.map((entity: NarratorEntity) => {
      const at = entity.narratorOpening;
      const names = voteIds.has(entity.id) ? entity.names.filter((name) => compareSpans(order, name.at, identity.opening) >= 0) : entity.names;
      if (!at) return names === entity.names ? entity : { ...entity, names };
      const opening = { key: nameKey(entity.name), text: entity.name, at };
      return { ...entity, names: [opening, ...names.filter((name) => name.text !== opening.text || compareSpans(order, name.at, at) !== 0)] };
    }),
  };
}

export function narratorSelfNames(narration: NarrationLedger | undefined, order: ReturnType<typeof passageOrder>) {
  return [...(narration?.selfNames ?? [])].sort((a, b) => compareSpans(order, a.at, b.at));
}

export function narrationIndex(text: TextStepResult, merge: StoryMergeResult, review: PlusNarratorReview) {
  const { units: readingUnits, unitOf } = linesUnits(text);
  const chapters = new Map<number, Decision[]>();
  const units = new Map<number, Decision[]>();
  const passages = new Map(text.passages.map((passage) => [passage.id, passage]));
  const privateNames = new Map<string, { from: number; text: string; pattern: RegExp }>();
  const selfNames = new Map<number, { name: string; from: number }[]>();
  const joinOf = new Map(review.joins.map((join: PlusJoin) => [join.member, join]));
  const lastUnit = new Map(readingUnits.map(({ index, through }) => [through.chapter, index]));
  const joinUnit = (join: PlusJoin) => (join.endOfChapter ? lastUnit.get(join.chapter) : unitOf.get(join.at.passage))!;
  const recordName = (id: number, name: string, from: number) => {
    const names = selfNames.get(id) ?? [];
    names.push({ name, from });
    selfNames.set(id, names);
  };
  for (const { entity, name, at, shared } of narratorSelfNames(review.narration, passageOrder(text))) {
    const from = unitOf.get(at.passage)!;
    const key = nameKey(name);
    if (!shared && !privateNames.has(key)) {
      privateNames.set(key, {
        from,
        text: name,
        pattern: new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(name.replace(/’/g, "'"))}(?!${WORD_CHAR})`, 'giu'),
      });
    }
    recordName(entity, name, from);
    const join = joinOf.get(entity);
    if (join) recordName(join.into, name, Math.max(from, joinUnit(join)));
  }
  const identity = review.narration?.identity;
  const memberNames = identity
    ? identity.members
        .filter((id) => id !== identity.head)
        .map((id) => {
          const join = joinOf.get(id);
          const from = identity.backward ? 0 : join ? joinUnit(join) : Infinity;
          return { key: nameKey(merge.entities[id].name), from };
        })
    : [];
  for (const decision of review.narration?.decisions ?? []) {
    if (decision.entity === undefined) continue;
    const chapter = passages.get(decision.passage)!.chapter;
    const unit = unitOf.get(decision.passage)!;
    for (const [key, map] of [
      [chapter, chapters],
      [unit, units],
    ] as const) {
      const list = map.get(key) ?? [];
      list.push(decision);
      map.set(key, list);
    }
  }
  const byChapter = new Map<number, number>();
  const byUnit = new Map<number, number>();
  for (const { id, chapter } of text.passages) {
    byChapter.set(chapter, (byChapter.get(chapter) ?? 0) + 1);
    const unit = unitOf.get(id)!;
    byUnit.set(unit, (byUnit.get(unit) ?? 0) + 1);
  }
  const line = (decisions: Decision[] | undefined, scope: 'chapter' | 'part') => {
    if (!decisions?.length) return '';
    const groups: { run: number | undefined; entity: number; first: number; last: number }[] = [];
    for (const { passage, entity, run } of decisions) {
      const part = passages.get(passage)!.part;
      const last = groups.at(-1);
      if (last && last.run === run && last.entity === entity && last.last + 1 === part) last.last = part;
      else groups.push({ run, entity: entity!, first: part, last: part });
    }
    const brief =
      groups.length === 1 &&
      (scope === 'chapter'
        ? byChapter.get(passages.get(decisions[0].passage)!.chapter) === decisions.length
        : byUnit.get(unitOf.get(decisions[0].passage)!) === decisions.length);
    return groups
      .map(({ entity, first, last }) => {
        const narrator: NarratorEntity = merge.entities[entity];
        const subject = narrator.narratorStandIn ? "'I' is the narrator, who is not named yet" : `'I' is ${narrator.name}`;
        return brief ? `In this ${scope}, ${subject}.` : `Passage ${first}${first === last ? '' : ` to ${last}`}: ${subject}.`;
      })
      .join(' ');
  };
  return {
    unit: (unit: number) => line(units.get(unit), readingUnits[unit]?.through.part === null ? 'chapter' : 'part'),
    chapter: (chapter: number) => line(chapters.get(chapter), 'chapter'),
    entities: (unit: number) => new Set(units.get(unit)?.map(({ entity }) => entity!)),
    title: (entity: number) => {
      const identity = review.narration?.identity;
      return identity?.head === entity ? identity.title : undefined;
    },
    selfName: (entity: number, unit: number) => selfNames.get(entity)?.find(({ from }) => from <= unit)?.name,
    hidden: (name: string, unit: number) => (privateNames.get(nameKey(name))?.from ?? -1) > unit,
    names(unit: number, lexicon?: StoryLexicon) {
      const names = laterNames(unit, text, merge, lexicon);
      const allowed = new Set<string>();
      const speakers = new Set(units.get(unit)?.map(({ entity }) => entity!));
      for (const entity of speakers) allowed.add(nameKey(merge.entities[entity].name));
      if (identity && speakers.has(identity.head)) {
        for (const { key, from } of memberNames) {
          if (from <= unit) allowed.add(key);
        }
      }
      const hidden = new Set([...privateNames].filter(([, { from }]) => from > unit).map(([key]) => key));
      const later = names.later.filter(({ text }) => !allowed.has(nameKey(text)) && !hidden.has(nameKey(text)));
      for (const key of hidden) later.push(privateNames.get(key)!);
      return { ...names, later, visible: names.visible.filter(({ text }) => !hidden.has(nameKey(text))), hidden };
    },
  };
}
