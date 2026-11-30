import type { ForkStoryGuideTie, StoryGuideAnchor, StoryGuideEntityKind } from '@bookorbit/types';
import { compareAnchors } from '../../story-guides/fixes/apply-fixes';
import type { StoryAnchors } from '../../story-guides/pipeline/anchors';
import { TIE_QUOTES } from '../../story-guides/pipeline/assemble-step';
import { passageOrder } from '../../story-guides/pipeline/step-context';
import type { PassageSpan, StoryMergeResult, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import type { TextStepResult } from '../../story-guides/pipeline/text-step';
import type { PlusStoryGuidePayload } from './passage-count';
import { CONCEPT_LINK_TYPES, TWO_PASSAGE_TYPES, type PlusTieType } from './fork-tie-types';

export type PlusTieEvidence = 'quote' | 'paragraph' | 'nearby' | 'passage';

/** A checked tie on merged entities, from one passage. */
export interface PlusEntityTie {
  type: string;
  aEntity: number;
  bEntity: number;
  quote: PassageSpan;
  evidence?: PlusTieEvidence;
}

interface PlacedTie {
  a: string;
  type: string;
  b: string;
  quote: PassageSpan;
  order: number;
  evidence?: PlusTieEvidence;
}

/**
 * Puts Plus-typed ties on the payload's keys the way upstream's assemble does: a side is its member's
 * own entry before the member joins and its cast entity from then on, and a tie inside one cast entity
 * is left out.
 */
export function placePlusTies(
  ties: Iterable<PlusEntityTie>,
  {
    text,
    merge,
    review,
    payload,
  }: { text: Pick<TextStepResult, 'passages'>; merge: StoryMergeResult; review: StoryReviewResult; payload: PlusStoryGuidePayload },
): PlacedTie[] {
  const order = passageOrder(text);
  const keyOfName = new Map<string, string>();
  for (const entity of payload.entities) {
    for (const entry of [entity, ...entity.joins]) if (!keyOfName.has(entry.name)) keyOfName.set(entry.name, entry.key);
  }
  const castOf = new Map<number, StoryReviewResult['cast'][number]>();
  for (const cast of review.cast) for (const id of cast.members) castOf.set(id, cast);
  const joinOf = new Map(review.joins.map((join) => [join.member, join]));
  const before = (a: PassageSpan, b: PassageSpan) => {
    const x = order.get(a.passage) ?? Number.MAX_SAFE_INTEGER;
    const y = order.get(b.passage) ?? Number.MAX_SAFE_INTEGER;
    return x < y || (x === y && a.offset < b.offset);
  };
  const sideKey = (id: number, quote: PassageSpan) => {
    const cast = castOf.get(id);
    if (!cast) return undefined;
    const join = joinOf.get(id);
    const own = id !== cast.id && join && before(quote, join.at) ? id : cast.id;
    return keyOfName.get(merge.entities[own]?.name);
  };
  const placed: PlacedTie[] = [];
  for (const tie of ties) {
    if (castOf.get(tie.aEntity) === castOf.get(tie.bEntity)) continue;
    const a = sideKey(tie.aEntity, tie.quote);
    const b = sideKey(tie.bEntity, tie.quote);
    if (a && b && a !== b)
      placed.push({ a, type: tie.type, b, quote: tie.quote, order: order.get(tie.quote.passage) ?? Number.MAX_SAFE_INTEGER, evidence: tie.evidence });
  }
  return placed;
}

function shipKey({ a, type, b }: PlacedTie, info: PlusTieType): [string, string, string] {
  if (info.symmetric && a > b) [a, b] = [b, a];
  return [a, `${a}|${type}|${b}`, b];
}

/**
 * One tie per (a, type, b), the sides of a symmetric type in key order, counting supporting passages.
 * Sides of kinds the type does not allow are dropped.
 */
export function shipPlusTies(
  placed: readonly PlacedTie[],
  typeOf: (type: string) => PlusTieType | undefined,
  payload: PlusStoryGuidePayload,
  anchors: StoryAnchors,
): ForkStoryGuideTie[] {
  const kindOf = new Map<string, StoryGuideEntityKind>();
  for (const entity of payload.entities) for (const entry of [entity, ...entity.joins]) kindOf.set(entry.key, entity.kind);
  const byKey = new Map<string, { a: string; type: string; b: string; info: PlusTieType; quotes: PassageSpan[]; passages: Set<string> }>();
  for (const tie of [...placed].sort((x, y) => x.order - y.order || x.quote.offset - y.quote.offset)) {
    const info = typeOf(tie.type);
    if (!info) continue;
    const [a, key, b] = shipKey(tie, info);
    const kindA = kindOf.get(a);
    const kindB = kindOf.get(b);
    if (!kindA || !kindB || !info.from.includes(kindA) || !info.to.includes(kindB)) continue;
    const found = byKey.get(key) ?? { a, type: tie.type, b, info, quotes: [], passages: new Set<string>() };
    found.quotes.push(tie.quote);
    found.passages.add(tie.quote.passage);
    byKey.set(key, found);
  }
  const ties: ForkStoryGuideTie[] = [];
  for (const [key, { a, type, b, info, quotes: spans, passages }] of byKey) {
    const quotes: StoryGuideAnchor[] = [];
    for (const span of spans) {
      if (quotes.length === TIE_QUOTES) break;
      const at = anchors.span(span);
      if (at) quotes.push(at);
    }
    if (!quotes.length) continue;
    ties.push({
      key,
      a,
      type,
      b,
      label: info.label,
      ...(info.reverseLabel && { reverseLabel: info.reverseLabel }),
      at: quotes[0],
      quotes,
      count: passages.size,
      fixed: false,
    });
  }
  return ties;
}

const better = (x: ForkStoryGuideTie, y: ForkStoryGuideTie) => x.count - y.count || compareAnchors(y.at, x.at);
const pairKey = ({ a, b }: ForkStoryGuideTie) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function byPair(ties: readonly ForkStoryGuideTie[]): Map<string, ForkStoryGuideTie[]> {
  const pairs = new Map<string, ForkStoryGuideTie[]>();
  for (const tie of ties) {
    const list = pairs.get(pairKey(tie)) ?? [];
    list.push(tie);
    pairs.set(pairKey(tie), list);
  }
  return pairs;
}

const PART_OR_KIND = new Set(['kind_of', 'part_of']);
const SAME_WAY_EXCLUSIVE = [new Set(['kind_of', 'example_of']), new Set(['proposed_by', 'criticized_by'])];

function linksConflict(x: ForkStoryGuideTie, y: ForkStoryGuideTie): boolean {
  if (PART_OR_KIND.has(x.type) && PART_OR_KIND.has(y.type)) return true;
  const sameWay = x.a === y.a;
  if (sameWay && SAME_WAY_EXCLUSIVE.some((set) => set.has(x.type) && set.has(y.type))) return true;
  return !sameWay && x.type === 'leads_to' && y.type === 'leads_to';
}

/**
 * Between two entries, the better supported of two contradicting links survives (more passages, then
 * the earlier anchor), and at most two links do.
 */
export function resolveNonfictionLinks(ties: readonly ForkStoryGuideTie[]): ForkStoryGuideTie[] {
  const kept = new Set<ForkStoryGuideTie>();
  for (const list of byPair(ties).values()) {
    const accepted: ForkStoryGuideTie[] = [];
    for (const tie of [...list].sort((x, y) => better(y, x))) {
      if (accepted.length === 2) break;
      if (accepted.some((other) => linksConflict(tie, other))) continue;
      accepted.push(tie);
    }
    for (const tie of accepted) kept.add(tie);
  }
  return ties.filter((tie) => kept.has(tie));
}

const EVIDENCE_RANK: Record<PlusTieEvidence, number> = { quote: 3, paragraph: 2, nearby: 1, passage: 0 };

/** The best evidence among each shipped tie's placed passages, as a rank (quote highest); -1 when none was recorded. */
export function plusTieEvidence(placed: readonly PlacedTie[], typeOf: (type: string) => PlusTieType | undefined): (tie: ForkStoryGuideTie) => number {
  const best = new Map<string, number>();
  for (const tie of placed) {
    const info = typeOf(tie.type);
    if (!info || !tie.evidence) continue;
    const [, key] = shipKey(tie, info);
    best.set(key, Math.max(best.get(key) ?? -1, EVIDENCE_RANK[tie.evidence]));
  }
  return (tie) => best.get(tie.key) ?? -1;
}

export const CONCEPT_LINKS_PER_ENTRY = 6;

/**
 * Each entry ranks its concept-to-concept links (the a and b sides together) and keeps the top
 * `CONCEPT_LINKS_PER_ENTRY`: supporting passages, then the other end's passage count, then evidence,
 * then the earlier anchor. A link survives only when both ends keep it, and an entry seen in two or
 * more passages that is left with none gets its best one back. People and creation links are not capped.
 */
export function capConceptLinks(
  ties: readonly ForkStoryGuideTie[],
  evidenceOf: (tie: ForkStoryGuideTie) => number,
  payload: Pick<PlusStoryGuidePayload, 'entities'>,
): ForkStoryGuideTie[] {
  const passagesOf = new Map<string, number>();
  for (const entity of payload.entities) for (const entry of [entity, ...entity.joins]) passagesOf.set(entry.key, entity.passageCount ?? 0);
  const lists = new Map<string, ForkStoryGuideTie[]>();
  for (const tie of ties) {
    if (!CONCEPT_LINK_TYPES.has(tie.type)) continue;
    for (const end of [tie.a, tie.b]) {
      const list = lists.get(end) ?? [];
      list.push(tie);
      lists.set(end, list);
    }
  }
  const ranked = new Map<string, ForkStoryGuideTie[]>();
  for (const [entry, list] of lists) {
    const other = (tie: ForkStoryGuideTie) => passagesOf.get(tie.a === entry ? tie.b : tie.a) ?? 0;
    const rank = (x: ForkStoryGuideTie, y: ForkStoryGuideTie) =>
      y.count - x.count ||
      other(y) - other(x) ||
      evidenceOf(y) - evidenceOf(x) ||
      compareAnchors(x.at, y.at) ||
      (x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
    ranked.set(entry, list.sort(rank));
  }
  const top = new Map([...ranked].map(([entry, list]) => [entry, new Set(list.slice(0, CONCEPT_LINKS_PER_ENTRY))]));
  const kept = new Set(ties.filter((tie) => CONCEPT_LINK_TYPES.has(tie.type) && top.get(tie.a)!.has(tie) && top.get(tie.b)!.has(tie)));
  const rescued = [...ranked]
    .filter(([entry, list]) => (passagesOf.get(entry) ?? 0) >= 2 && !list.some((tie) => kept.has(tie)))
    .map(([, list]) => list[0]);
  for (const tie of rescued) kept.add(tie);
  return ties.filter((tie) => !CONCEPT_LINK_TYPES.has(tie.type) || kept.has(tie));
}

const HOSTILE = new Set(['opposes', 'enemy_of']);
const FRIENDLY = new Set(['friend_of', 'loves']);

/**
 * Fiction ties after Plus types are added: the two-passage floor for the softer Plus types, opposes
 * left out beside enemy_of, and hostile against friendly ties or likes against dislikes resolved to
 * the better supported side.
 */
export function resolveFictionTies(ties: readonly ForkStoryGuideTie[]): ForkStoryGuideTie[] {
  const floor = ties.filter((tie) => !TWO_PASSAGE_TYPES.has(tie.type) || tie.count >= 2);
  const kept = new Set(floor);
  for (const list of byPair(floor).values()) {
    if (list.some(({ type }) => type === 'enemy_of')) for (const tie of list) if (tie.type === 'opposes') kept.delete(tie);
    const live = list.filter((tie) => kept.has(tie));
    const strongest = (set: ReadonlySet<string>) =>
      live
        .filter(({ type }) => set.has(type))
        .reduce<ForkStoryGuideTie | undefined>((best, tie) => (!best || better(tie, best) > 0 ? tie : best), undefined);
    const hostile = strongest(HOSTILE);
    const friendly = strongest(FRIENDLY);
    if (hostile && friendly) {
      const losing = better(hostile, friendly) > 0 ? FRIENDLY : HOSTILE;
      for (const tie of live) if (losing.has(tie.type)) kept.delete(tie);
    }
    for (const a of new Set(live.map((tie) => tie.a))) {
      const likes = live.find((tie) => tie.a === a && tie.type === 'likes');
      const dislikes = live.find((tie) => tie.a === a && tie.type === 'dislikes');
      if (likes && dislikes) kept.delete(better(likes, dislikes) > 0 ? dislikes : likes);
    }
  }
  return ties.filter((tie) => kept.has(tie));
}
