import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiJobFailure, AiUnitSkipped, type AiStepContext, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { aiErrorCode, aiErrorSpent } from '../../ai-jobs/ai-jobs.ports';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import { mostCommon, nameKey, namesConflict, splitWords } from '../../story-guides/pipeline/name-text';
import {
  applyReview,
  firstSighting,
  readReviewAnswer,
  REVIEW_MAX_OUTPUT_TOKENS,
  REVIEW_SYSTEM,
  reviewAiStep,
  reviewGroups,
  reviewRequests,
} from '../../story-guides/pipeline/review-step';
import { mergeResult, passageOrder } from '../../story-guides/pipeline/step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { PassageSpan, StoryJoin, StoryMergedName, StoryReviewGroup, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import type { TextStepResult } from '../../story-guides/pipeline/text-step';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { sharedAlias } from './alias-date';
import { compareSpans, containedName, laterSighting } from './member-dates';
import type { PlusMergeResult } from './plus-merge';
import { narratorVotes } from './narrator-ledger';
import { nameMentions } from './narrator-mentions';
import { plusTextResult } from './plus-mode';
import { pairReveal } from './reveal-dates';

const PLUS_REVIEW_ANSWER_TOKENS = 8000;
/** A cut-short reply whose reasoning reached this share of its output never got to the answer. */
const THINKING_SHARE = 0.9;
/** Past any chapter, so `applyReview` treats every group as a reveal and leaves out its stricter checks; this step dates its own joins. */
const AFTER_LAST_CHAPTER = Number.MAX_SAFE_INTEGER;
const logger = new Logger('StoryGuidePlusReview');

interface DatedLink {
  a: number;
  b: number;
  at: PassageSpan;
  reveal: boolean;
  identity?: true;
  endOfChapter?: true;
}

export type PlusJoin = StoryJoin & { endOfChapter?: true };

export interface PlusGuiseLink {
  guise: number;
  of: number;
  at: PassageSpan;
  chapter: number;
  endOfChapter?: true;
}

export interface PlusReviewResult extends StoryReviewResult {
  joins: PlusJoin[];
  guiseLinks?: PlusGuiseLink[];
  groupIds?: number[];
  characterIds?: number[];
}

export function applyPlusReview(
  modelGroups: readonly StoryReviewGroup[],
  merge: PlusMergeResult,
  text: TextStepResult,
  lexicon = ENGLISH_STORY_LEXICON,
  groupsByKind: ReadonlySet<number> = new Set(),
  charactersByKind: ReadonlySet<number> = new Set(),
): PlusReviewResult {
  if (groupsByKind.size || charactersByKind.size) {
    const retyped = (id: number) => (groupsByKind.has(id) ? ('group' as const) : charactersByKind.has(id) ? ('character' as const) : undefined);
    merge = {
      ...merge,
      entities: merge.entities.map((entity) => {
        const kind = retyped(entity.id);
        return kind ? { ...entity, kinds: [{ passage: entity.first, kind }] } : entity;
      }),
    };
  }
  const { entities } = merge;
  const order = passageOrder(text);
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const guises = merge.guises ?? [];
  const sides = new Map(guises.map(({ entity }) => [entity, entity]));
  const wearers = new Set(guises.flatMap(({ type, of }) => (type === 'invented' ? [] : of)));
  for (const { entity } of guises) {
    const guise = entities[entity];
    const names = new Set(guise.names.map(({ key }) => key));
    for (const { id, name } of entities) {
      if (!entities[id].narrated && !sides.has(id) && !wearers.has(id) && (names.has(nameKey(name)) || containedName(guise.name, name, lexicon)))
        sides.set(id, entity);
    }
  }
  const groups = guises.length
    ? modelGroups.flatMap((group) => {
        const partitions = new Map<number | undefined, number[]>();
        for (const id of group.ids) {
          const side = sides.get(id);
          const ids = partitions.get(side) ?? [];
          ids.push(id);
          partitions.set(side, ids);
        }
        return [...partitions.values()].filter((ids) => ids.length > 1).map((ids) => ({ ...group, ids }));
      })
    : modelGroups;
  const baseline = applyReview(
    groups.map((group) => ({ ...group, modelFrom: AFTER_LAST_CHAPTER })),
    merge,
    text,
    lexicon,
  );
  const evidence = entities.map((entity) => merge.aliasEvidence[entity.id] ?? entity.names);
  const kinds = entities.map((entity) => (entity.narrated ? ('character' as const) : entityKind(entity)));
  const familyNames = familyCandidates(evidence, kinds, lexicon);
  const narratorLink = (a: number, b: number) => entities[a].narrated || entities[b].narrated;
  const blockers = new Map<number, Set<string>>();
  for (const { id, reason } of baseline.blocked) {
    if (reason === 'reveal-without-quote') continue;
    const reasons = blockers.get(id) ?? new Set<string>();
    reasons.add(reason);
    blockers.set(id, reasons);
  }
  const groupCounts = new Map<number, number>();
  for (const { ids } of groups) for (const id of ids) groupCounts.set(id, (groupCounts.get(id) ?? 0) + 1);
  const links: DatedLink[] = merge.variants
    .filter(([a, b]) => !narratorLink(a, b))
    .map(([a, b]) => ({ a, b, at: laterSighting(entities[a], entities[b], order), reveal: false }));
  const narratorLinks: DatedLink[] = [];
  const linked = new Set(links.map(({ a, b }) => pairKey(a, b)));
  const blocked = baseline.blocked.filter(({ reason }) => reason !== 'reveal-without-quote');
  for (const group of groups) {
    const eligible = group.ids.filter((id) => !blockers.get(id)?.has('honorific'));
    const mainKind = mostCommon(eligible.map((id) => kinds[id]));
    const candidates = eligible.filter((id) => !blockers.get(id)?.has('shared-surname'));
    const overlaps = candidates.some((id) => groupCounts.get(id)! > 1 && blockers.get(id)?.has('another-person'));
    const conflicts = overlaps
      ? new Set(
          applyReview([{ ...group, modelFrom: AFTER_LAST_CHAPTER }], merge, text, lexicon)
            .blocked.filter(({ reason }) => reason === 'another-person')
            .map(({ id }) => id),
        )
      : new Set(candidates.filter((id) => blockers.get(id)?.has('another-person')));
    const bySupport = (ids: number[]) =>
      ids.reduce<number | undefined>(
        (best, id) => (best === undefined || entities[id].passages.length > entities[best].passages.length ? id : best),
        undefined,
      );
    const approvedHead = bySupport(candidates.filter((id) => kinds[id] === mainKind && !conflicts.has(id)));
    const strongest = bySupport(candidates);
    if (strongest === undefined || approvedHead === undefined) continue;
    const carries = (head: number, id: number) => evidence[head].some((name) => name.key === nameKey(entities[id].name));
    const pairs = candidates.flatMap((id): [number, number][] => {
      if (id !== approvedHead && (carries(approvedHead, id) || (kinds[id] === mainKind && !conflicts.has(id)))) return [[approvedHead, id]];
      if (id !== strongest && strongest !== approvedHead && carries(strongest, id)) return [[strongest, id]];
      if (id !== approvedHead && kinds[id] === mainKind && conflicts.has(id)) return [[approvedHead, id]];
      return [];
    });
    for (const [head, id] of pairs) {
      const a = entities[head];
      const b = entities[id];
      const first = laterSighting(a, b, order);
      const alias = sharedAlias(a, b, evidence).sort((left, right) => compareSpans(order, left.at, right.at))[0];
      const plain = kinds[head] === 'character' && kinds[id] === 'character' && containedName(a.name, b.name, lexicon);
      const key = pairKey(head, id);
      const characters = kinds[head] === 'character' && kinds[id] === 'character';
      const family = familyConflicts(familyNames[head], familyNames[id]);
      const sameSurname = family || (conflicts.has(id) && [...familyNames[head].keys()].some((surname) => familyNames[id].has(surname)));
      const identityAlias =
        characters &&
        sameSurname &&
        alias &&
        !COLLECTIVE_NAME.test(alias.key) &&
        !familyNames[head].has(lexicon.nameFold(alias.key)) &&
        !familyNames[id].has(lexicon.nameFold(alias.key));
      if (characters && sameSurname && !identityAlias) {
        const reveal = identityReveal(text.passages, evidence[head], evidence[id], group.modelFrom ?? group.from);
        if (reveal) {
          const at = compareSpans(order, reveal, first) < 0 ? first : reveal;
          links.push({ a: head, b: id, at, reveal: true, identity: true });
          linked.add(key);
          continue;
        }
      }
      if (conflicts.has(id) && !carries(head, id) && !identityAlias) continue;
      if (plain || alias || group.modelFrom === null || group.modelFrom <= chapterOf.get(first.passage)!) {
        const at = plain || !alias || compareSpans(order, alias.at, first) < 0 ? first : alias.at;
        links.push({ a: head, b: id, at, reveal: !plain && alias !== undefined && at !== first, ...(identityAlias && { identity: true }) });
      } else if (!linked.has(key)) {
        const reveal = pairReveal(text.passages, evidence[head], evidence[id], group.modelFrom);
        if (!reveal) {
          if (a.narrated && b.narrated) narratorLinks.push({ a: head, b: id, at: first, reveal: false });
          blocked.push({ id, reason: 'reveal-without-quote' });
          continue;
        }
        links.push({ a: head, b: id, ...reveal, reveal: true });
      }
      linked.add(key);
    }
  }

  const abbreviations = (merge.abbreviations ?? []).filter(
    ({ abbreviation, expansion }) => !narratorLink(abbreviation, expansion) && sides.get(abbreviation) === sides.get(expansion),
  );
  const abbreviationIds = new Set(abbreviations.map(({ abbreviation }) => abbreviation));
  // Other links to the abbreviation could connect it before the explicit pair appears.
  const dated = links.filter(({ a, b }) => sides.get(a) === sides.get(b) && !abbreviationIds.has(a) && !abbreviationIds.has(b));
  for (const [b, a] of sides)
    if (a !== b && !narratorLink(a, b)) dated.push({ a, b, at: laterSighting(entities[a], entities[b], order), reveal: false });
  for (const { abbreviation, expansion, at } of abbreviations) {
    dated.push({ a: expansion, b: abbreviation, at, reveal: true, identity: true });
  }
  const baselineCast = castFromDatedLinks(merge, dated, order, chapterOf, kinds, familyNames);
  const candidateCast =
    merge.rawNarration && narratorLinks.length
      ? castFromDatedLinks(merge, [...dated, ...narratorLinks], order, chapterOf, kinds, familyNames)
      : undefined;
  const { cast, joins } =
    candidateCast && narratorVotes(merge.rawNarration!, merge, candidateCast).single !== undefined ? candidateCast : baselineCast;
  const joined = new Map(joins.map(({ member, into }) => [member, into]));
  const guiseLinks = guises.flatMap(({ entity, type, of, linkAt, wearerLinks }): PlusGuiseLink[] => {
    if (type === 'invented') return [];
    return of.flatMap((id) => {
      const wearer = joined.get(id) ?? id;
      let at = wearerLinks ? wearerLinks.find(({ of }) => of === id)?.at : linkAt;
      const first = firstSighting(entities[entity], order);
      for (const group of modelGroups) {
        if (!group.ids.some((member) => sides.get(member) === entity) || !group.ids.some((member) => (joined.get(member) ?? member) === wearer))
          continue;
        const reveal = pairReveal(text.passages, entities[entity].names, evidence[id], group.from);
        if (reveal && !reveal.endOfChapter && compareSpans(order, reveal.at, first) >= 0 && (!at || compareSpans(order, reveal.at, at) < 0))
          at = reveal.at;
      }
      return at ? [{ guise: entity, of: wearer, at, chapter: chapterOf.get(at.passage)! }] : [];
    });
  });
  const compareDates = (a: PlusGuiseLink, b: PlusGuiseLink) =>
    a.chapter - b.chapter || Number(Boolean(a.endOfChapter)) - Number(Boolean(b.endOfChapter)) || compareSpans(order, a.at, b.at);
  const firstLink = new Map<number, PlusGuiseLink>();
  for (const link of guiseLinks) {
    const before = firstLink.get(link.guise);
    if (!before || compareDates(link, before) < 0) firstLink.set(link.guise, link);
  }
  for (const { entity, type, of, fromChapter } of guises) {
    if (type !== 'invented' || !of.length) continue;
    const first = firstSighting(entities[entity], order);
    const firstChapter = chapterOf.get(first.passage)!;
    for (const id of of) {
      const target = joined.get(id) ?? id;
      const cover = firstLink.get(target);
      if (!cover) continue;
      const own = {
        guise: entity,
        of: target,
        at: first,
        chapter: Math.max(firstChapter, fromChapter),
        ...(fromChapter > firstChapter && { endOfChapter: true as const }),
      };
      // A cover-story link can also identify its owner as a persona.
      guiseLinks.push(compareDates(cover, own) > 0 ? { ...cover, guise: entity, of: target } : own);
    }
  }
  const unique = new Map<string, PlusGuiseLink>();
  for (const link of guiseLinks) {
    const key = `${link.guise}:${link.of}`;
    const prior = unique.get(key);
    if (!prior || compareDates(link, prior) < 0) unique.set(key, link);
  }
  return {
    groups: [...modelGroups],
    cast,
    joins,
    ...(groupsByKind.size && { groupIds: [...groupsByKind] }),
    ...(charactersByKind.size && { characterIds: [...charactersByKind] }),
    blocked: blocked.filter(({ id }) => !joined.has(id)),
    ...(guises.length && { guiseLinks: [...unique.values()] }),
  };
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

const IDENTITY_CONNECTOR =
  /^\s*,?\s*(?:(?:is|was)\s+(?:(?:really|actually|short for|(?:also )?known as)\s+)?|(?:also known as|alias|aka|otherwise known as)\s+|whose (?:real |true )?name (?:is|was)\s+|(?:goes|went) by\s+)$/iu;
const SAME_PERSON = /^\s+(?:are|were)\s+(?:the same (?:person|man|woman)|one (?:person|man|woman|and the same))\b/iu;
const COLLECTIVE_NAME = /\b(?:twins|siblings|brothers|sisters|family|gemelos|gemelas|hermanos|hermanas|familia)\b/u;

function identityReveal(
  passages: TextStepResult['passages'],
  a: readonly StoryMergedName[],
  b: readonly StoryMergedName[],
  from: number,
): PassageSpan | undefined {
  const aKeys = new Set(a.map(({ key }) => key));
  const bKeys = new Set(b.map(({ key }) => key));
  const aNames = a.filter(({ key }) => !bKeys.has(key) && !COLLECTIVE_NAME.test(key)).map(({ text }) => text);
  const bNames = b.filter(({ key }) => !aKeys.has(key) && !COLLECTIVE_NAME.test(key)).map(({ text }) => text);
  if (!aNames.length || !bNames.length) return undefined;
  for (const passage of passages) {
    if (passage.chapter < from) continue;
    const names = [
      ...nameMentions(passage.text, aNames).map((mention) => ({ ...mention, side: 'a' })),
      ...nameMentions(passage.text, bNames).map((mention) => ({ ...mention, side: 'b' })),
    ].sort((left, right) => left.index - right.index);
    for (let i = 1; i < names.length; i++) {
      const left = names[i - 1];
      const right = names[i];
      if (left.side === right.side || left.index + left.text.length > right.index) continue;
      const gap = passage.text.slice(left.index + left.text.length, right.index);
      const end = right.index + right.text.length;
      const tail = passage.text.slice(end);
      if (/^['’]\p{L}/u.test(tail)) continue;
      const suffix = /^\s+and\s+$/iu.test(gap) ? SAME_PERSON.exec(tail)?.[0] : undefined;
      if (!gap.includes('\n') && (IDENTITY_CONNECTOR.test(gap) || (suffix && !suffix.includes('\n'))))
        return { passage: passage.id, offset: left.index, text: passage.text.slice(left.index, end + (suffix?.length ?? 0)) };
    }
  }
}

interface FamilyName {
  words: string[];
  namedByFirst: boolean;
}

type FamilyNames = Map<string, FamilyName[]>;

function familyCandidates(
  evidence: readonly (readonly StoryMergedName[])[],
  kinds: readonly ReturnType<typeof entityKind>[],
  { titles, namePrefixWords, nameFold }: StoryLexicon,
): FamilyNames[] {
  return evidence.map((names, id) => {
    const bySurname: FamilyNames = new Map();
    if (kinds[id] !== 'character') return bySurname;
    const bare = names.map(({ key }) =>
      splitWords(key)
        .filter((word) => !titles.has(word) && !namePrefixWords.has(word))
        .map(nameFold),
    );
    const alone = new Set(bare.filter((words) => words.length === 1).map(([word]) => word));
    for (const words of bare) {
      if (words.length < 2) continue;
      const surname = words.at(-1)!;
      const candidates = bySurname.get(surname) ?? [];
      candidates.push({ words, namedByFirst: alone.has(words[0]) });
      bySurname.set(surname, candidates);
    }
    return bySurname;
  });
}

export function familyConflicts(a: FamilyNames, b: FamilyNames): boolean {
  const [fewer, more] = a.size <= b.size ? [a, b] : [b, a];
  for (const [surname, left] of fewer) {
    const right = more.get(surname);
    if (right && left.some((x) => right.some((y) => (x.namedByFirst || y.namedByFirst) && namesConflict(x.words, y.words)))) return true;
  }
  return false;
}

function joinFamilyNames(a: FamilyNames, b: FamilyNames): FamilyNames {
  const [more, fewer] = a.size >= b.size ? [a, b] : [b, a];
  for (const [surname, names] of fewer) {
    const current = more.get(surname);
    if (!current) more.set(surname, names);
    else {
      const [longer, shorter] = current.length >= names.length ? [current, names] : [names, current];
      for (const name of shorter) longer.push(name);
      more.set(surname, longer);
    }
  }
  return more;
}

function castFromDatedLinks(
  merge: PlusMergeResult,
  links: DatedLink[],
  order: ReadonlyMap<string, number>,
  chapterOf: ReadonlyMap<string, number>,
  kinds: ReturnType<typeof entityKind>[],
  familyNames: readonly FamilyNames[],
): Pick<StoryReviewResult, 'cast'> & { joins: PlusJoin[] } {
  const { entities } = merge;
  const parent = entities.map(({ id }) => id);
  const tree = entities.map((): DatedLink[] => []);
  const families = familyNames.map((names) => new Map([...names].map(([surname, candidates]) => [surname, [...candidates]])));
  function root(id: number): number {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  }

  // The earliest connecting edges form a tree. A reader can connect a member to the head only after the last edge on that path.
  // A family conflict requires direct identity evidence to join the cast entries.
  const compare = (a: DatedLink, b: DatedLink) =>
    compareSpans(order, a.at, b.at) || Number(Boolean(a.endOfChapter)) - Number(Boolean(b.endOfChapter));
  for (const link of links.sort(compare)) {
    const a = root(link.a);
    const b = root(link.b);
    if (a === b || (!link.identity && familyConflicts(families[a], families[b]))) continue;
    const [head, joined] = a < b ? [a, b] : [b, a];
    parent[joined] = head;
    families[head] = joinFamilyNames(families[head], families[joined]);
    families[joined] = new Map();
    tree[link.a].push(link);
    tree[link.b].push(link);
  }

  const components = new Map<number, number[]>();
  for (const { id } of entities) {
    const key = root(id);
    const members = components.get(key) ?? [];
    members.push(id);
    components.set(key, members);
  }
  const seenOrder = (a: number, b: number) => order.get(entities[a].first)! - order.get(entities[b].first)! || a - b;
  const expansionHeads = new Map<number, number>();
  for (const { abbreviation, expansion } of merge.abbreviations ?? []) {
    if (entities[abbreviation].narrated || entities[expansion].narrated) continue;
    const component = root(expansion);
    if (!expansionHeads.has(component)) expansionHeads.set(component, expansion);
  }
  const joins: PlusJoin[] = [];
  const cast = [...components.values()]
    .sort((a, b) => seenOrder(a[0], b[0]))
    .map((members) => {
      const id =
        members.find((id) => merge.guises?.some(({ entity }) => entity === id)) ??
        expansionHeads.get(root(members[0])) ??
        members.reduce((best, next) => (entities[next].passages.length > entities[best].passages.length ? next : best));
      const visit: { member: number; parent: number; latest?: DatedLink }[] = [{ member: id, parent: id }];
      while (visit.length > 0) {
        const { member, parent: previous, latest } = visit.pop()!;
        if (latest) {
          const { at, reveal, endOfChapter } = latest;
          joins.push({ member, into: id, chapter: chapterOf.get(at.passage)!, at, reveal, ...(endOfChapter && { endOfChapter }) });
        }
        for (const edge of tree[member]) {
          const other = edge.a === member ? edge.b : edge.a;
          if (other !== previous) visit.push({ member: other, parent: member, latest: latest && compare(latest, edge) >= 0 ? latest : edge });
        }
      }
      return { id, name: entities[id].name, kind: kinds[id], members: [id, ...members.filter((member) => member !== id).sort(seenOrder)] };
    });
  return { cast, joins: joins.sort((a, b) => compareSpans(order, a.at, b.at) || a.member - b.member) };
}

/** Upstream's closing rules speak of one array, which would cut off `groupIds` and `characterIds`. */
function threeArrayRules(system: string) {
  return system
    .replace('Use each id at most once in the entire answer.', 'Use each id at most once across the groups.')
    .replace(
      'return {"groups": []}. Close the JSON after the last group and stop.',
      'return an empty "groups" array. Close the JSON after the last array and stop.',
    );
}

function plusReviewRequests(merge: PlusMergeResult, text: ReturnType<typeof plusTextResult>, lexicon: StoryLexicon, contextTokens?: number) {
  const entities = merge.entities.map((entity) => {
    const first = entity.what.find(({ text }) => text.trim());
    const latest = entity.what.findLast(({ text }) => text.trim());
    if (!first || !latest) return entity;
    if (first.text === latest.text) return first === entity.what[0] ? entity : { ...entity, what: [first] };
    return { ...entity, what: [{ ...first, text: `${first.text} / Latest: ${latest.text}` }] };
  });
  return reviewRequests({ ...merge, entities }, text, contextTokens, lexicon).map((request) => ({
    ...request,
    system:
      (text.mode === 'nonfiction' ? request.system : threeArrayRules(request.system ?? ''))
        ?.replace('what it is where it first appears', 'first and latest descriptions')
        .replace('cast of one novel', text.mode === 'nonfiction' ? 'index of one nonfiction book' : 'cast of one novel') +
      (text.mode === 'nonfiction'
        ? ''
        : '\nAlso return groupIds and characterIds, two arrays of IDs currently typed idea that the descriptions show are really groups or characters. Idea in a novel is only for things no one could meet or join: a belief, law, custom, game, art, language with no people behind it, substance or saying.\n- groupIds: named sets of beings. A pantheon (the Seven Lanterns, individually named gods), an order (the Order of the Glass Reed), a crew (the Copper Wake), a people or nationality (the Hollin, even when their language shares the name), and a title or rank several people hold (Warden-General, its holders as a group).\n- characterIds: single beings. A god or goddess people pray to (Mother Brine), and a role someone plays on stage or as a false identity (Prince Corvin, a part an actor takes in a play).\nInclude qualifying IDs even when they have no aliases. An ID goes in at most one array.'),
  }));
}

async function askForReview(ctx: AiStepContext<StoryGuideSubject>, request: AiStepRequest) {
  try {
    // The original request budget remains part of the review fingerprint.
    return await askForJson(ctx, { ...request, maxOutputTokens: PLUS_REVIEW_ANSWER_TOKENS }, (value) => {
      const groups = readReviewAnswer(value);
      const ids = (key: string) => (Array.isArray(value[key]) ? (value[key] as unknown[]) : []);
      return groups && { groups, groupIds: ids('groupIds'), characterIds: ids('characterIds') };
    });
  } catch (error) {
    // Smaller batches leave a model thinking just as long, so this ends the job with what to change.
    if (cutShortThinking(error)) {
      throw new AiJobFailure(
        'thinking-limit',
        'The Careful model spent its whole reply thinking and never answered the cast review. Lower the Careful slot effort or choose another model, then dismiss the job and build again.',
      );
    }
    throw error;
  }
}

function cutShortThinking(error: unknown) {
  const spent = aiErrorSpent(error);
  return aiErrorCode(error) === 'too-long' && spent !== null && spent.output > 0 && (spent.reasoning ?? 0) >= spent.output * THINKING_SHARE;
}

function invalidJson(error: unknown) {
  return error instanceof AiUnitSkipped && error.reason === 'invalid-json';
}

function asReviewFailure(error: unknown) {
  return invalidJson(error) ? new AiJobFailure('error', 'Story Guide Plus review returned invalid JSON twice') : error;
}

export function plusReviewStep() {
  const step = reviewAiStep();
  return {
    ...step,
    version: step.version + 11,
    fingerprint(ctx: Parameters<typeof step.fingerprint>[0]) {
      return hashOf(
        'review',
        (mergeResult(ctx) as PlusMergeResult).guises,
        plusReviewRequests(mergeResult(ctx) as PlusMergeResult, plusTextResult(ctx), storyLexicon(ctx.subject.text.language)),
      );
    },
    async run(ctx: Parameters<typeof step.run>[0]) {
      const merge = mergeResult(ctx) as PlusMergeResult;
      const text = plusTextResult(ctx);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const started = Date.now();
      const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId} entities=${merge.entities.length}`;
      let requests = plusReviewRequests(merge, text, lexicon);
      let fallback = false;
      logger.log(`[story_guide.plus_review] [start] ${ids} batches=${requests.length} fallback=${fallback} - reviewing cast`);
      try {
        let answers: Awaited<ReturnType<typeof askForReview>>[] = [];
        try {
          for (const request of requests) answers.push(await askForReview(ctx, request));
        } catch (error) {
          // A long cast can also come back as unreadable JSON twice; smaller batches are the same fix.
          const splittable = aiErrorCode(error) === 'too-long' || invalidJson(error);
          if (!splittable || ctx.signal.aborted || requests.length !== 1) throw error;
          const contextTokens = REVIEW_MAX_OUTPUT_TOKENS + Math.ceil((0.6 * requests[0].user.length + REVIEW_SYSTEM.length) / 3);
          const batches = plusReviewRequests(merge, text, lexicon, contextTokens);
          if (batches.length < 2) throw error;
          requests = batches;
          fallback = true;
          const pending = requests.map((request) => askForReview(ctx, request));
          try {
            answers = await Promise.all(pending);
          } catch (error) {
            await Promise.allSettled(pending);
            throw error;
          }
        }

        const answered: unknown[] = [];
        const groupIds = new Set<number>();
        const characterIds = new Set<number>();
        for (const [index, answer] of answers.entries()) {
          answered.push(...answer.groups);
          if (text.mode === 'nonfiction') continue;
          const batch = new Set(requests[index].user.split('\n').map((line) => Number(line.split(' | ', 1)[0])));
          const idea = (id: unknown): id is number =>
            typeof id === 'number' && batch.has(id) && Boolean(merge.entities[id]) && entityKind(merge.entities[id]) === 'idea';
          for (const id of answer.groupIds) if (idea(id)) groupIds.add(id);
          for (const id of answer.characterIds) if (idea(id) && !groupIds.has(id)) characterIds.add(id);
        }
        const review = applyPlusReview(reviewGroups(answered, merge, text), merge, text, lexicon, groupIds, characterIds);
        logger.log(
          `[story_guide.plus_review] [end] ${ids} batches=${requests.length} fallback=${fallback} durationMs=${Date.now() - started} - cast reviewed`,
        );
        return review;
      } catch (cause) {
        const error = asReviewFailure(cause);
        const errorClass = error instanceof Error ? error.name : 'UnknownError';
        const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        logger.warn(
          `[story_guide.plus_review] [fail] ${ids} batches=${requests.length} fallback=${fallback} durationMs=${Date.now() - started} errorClass=${errorClass} error="${message}" - cast review failed`,
        );
        throw error;
      }
    },
  };
}
