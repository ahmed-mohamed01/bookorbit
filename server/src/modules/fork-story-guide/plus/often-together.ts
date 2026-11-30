import type { BookKnowledgeXrayLink, StoryGuideAnchor } from '@bookorbit/types';
import { windowLinks } from '../../book-knowledge/xray/dense/dense-links';
import type { PassCast } from '../../book-knowledge/xray/pass/pass-cast';
import type { PassUnit } from '../../book-knowledge/xray/pass/pass-units';
import type { XrayEntity } from '../../book-knowledge/xray/xray-entities';
import { ANCHOR_WORDS, type StoryAnchors } from '../../story-guides/pipeline/anchors';
import { escapeRegExp, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { ENGLISH_STORY_LEXICON, type StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { PassageSpan, StoryMergeResult, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage, TextStepResult } from '../../story-guides/pipeline/text-step';
import type { PlusStoryGuidePayload } from './passage-count';
import type { PlusNarratorReview } from './narrator-ledger';
import type { PlusJoin } from './plus-review';
import { insideRanges, mentionIsNarrator, speechRanges } from './narrator-mentions';

const SENTENCE_END = /[.!?…]+["'”’)\]]*\s+|\n+/gu;

export interface OftenTogether {
  links: BookKnowledgeXrayLink[];
  mentions: number;
  pairs: number;
}

const fold = (text: string) => text.replace(/’/g, "'");

function sentenceEnds(text: string): number[] {
  const ends = [...text.matchAll(SENTENCE_END)].map((match) => match.index + match[0].length);
  if (!ends.length || ends[ends.length - 1] < text.length) ends.push(text.length);
  return ends;
}

/** The last words of a passage's last line, so a link dated there uses none of the text after it. */
function tailSpan(passage: StoryPassage): PassageSpan {
  const lineStart = passage.text.lastIndexOf('\n') + 1;
  const line = passage.text.slice(lineStart);
  const starts = [...line.matchAll(/\S+/gu)].map((match) => match.index);
  const from = starts.length > ANCHOR_WORDS ? starts[starts.length - ANCHOR_WORDS] : (starts[0] ?? 0);
  return { passage: passage.id, offset: lineStart + from, text: line.slice(from).trimEnd() };
}

/**
 * Book Knowledge's untyped "often together" links for a Plus build: entries named within a few
 * sentences of each other across separate episodes, ranked and dated at the end of the passage where
 * the pair is first admitted. A joined name counts for its own entry until the join takes effect, and
 * a pair inside one cast entity is left out. A ledger narrator's name counts only where it names the
 * narrator rather than the class (`mentionIsNarrator`).
 */
export function oftenTogether({
  text,
  merge,
  review,
  payload,
  anchors,
  lexicon = ENGLISH_STORY_LEXICON,
}: {
  text: Pick<TextStepResult, 'passages'>;
  merge: StoryMergeResult;
  review: StoryReviewResult & Pick<PlusNarratorReview, 'narration'>;
  payload: PlusStoryGuidePayload;
  anchors: Pick<StoryAnchors, 'span'>;
  lexicon?: StoryLexicon;
}): OftenTogether {
  const keyOfName = new Map<string, string>();
  const entityOf = new Map<string, string>();
  for (const entity of payload.entities) {
    for (const entry of [entity, ...entity.joins]) {
      if (!keyOfName.has(entry.name)) keyOfName.set(entry.name, entry.key);
      entityOf.set(entry.key, entity.key);
    }
  }
  const castOf = new Map<number, StoryReviewResult['cast'][number]>();
  for (const cast of review.cast) for (const id of cast.members) castOf.set(id, cast);
  const joinOf = new Map((review.joins as PlusJoin[]).map((join) => [join.member, join]));
  const order = new Map(text.passages.map((passage, index) => [passage.id, index]));
  const narratorOf = new Map<string, number>();
  for (const { passage, entity } of review.narration?.decisions ?? []) if (entity !== undefined) narratorOf.set(passage, entity);
  const narratorKeys = new Map<number, Set<string>>();
  for (const entity of new Set(narratorOf.values())) {
    const cast = castOf.get(entity);
    if (cast && !narratorKeys.has(cast.id))
      narratorKeys.set(cast.id, new Set(cast.members.flatMap((member) => merge.entities[member].names.map(({ key }) => key))));
  }
  const firstPerson = lexicon.firstPersonWords.length
    ? new RegExp(`(?<!${WORD_CHAR})(?:${lexicon.firstPersonWords.map(escapeRegExp).join('|')})(?!${WORD_CHAR})`, 'giu')
    : undefined;
  const textOf = new Map<string, string>();
  for (const entity of merge.entities) for (const name of entity.names) textOf.set(`${entity.id}|${name.key}`, fold(name.text));

  const keyAt = (id: number, passage: StoryPassage, index: number, offset: number) => {
    const cast = castOf.get(id);
    if (!cast) return undefined;
    const join = joinOf.get(id);
    let own = false;
    if (id !== cast.id && join) {
      const joinIndex = order.get(join.at.passage) ?? Number.MAX_SAFE_INTEGER;
      own = join.endOfChapter ? passage.chapter <= join.chapter : index < joinIndex || (index === joinIndex && offset < join.at.offset);
    }
    return keyOfName.get(merge.entities[own ? id : cast.id]?.name);
  };

  const heads = new Map<string, XrayEntity>();
  const mentioned = new Map<XrayEntity, number[]>();
  const units: PassUnit[] = [];
  const unitEnds = new Map<number, StoryPassage>();
  let ordinal = 0;
  let mentions = 0;
  text.passages.forEach((passage, index) => {
    const ends = sentenceEnds(passage.text);
    const base = ordinal;
    ordinal += ends.length;
    units.push({
      id: passage.id,
      index,
      s: passage.s,
      ordinals: Array.from({ length: ends.length }, (_, i) => base + i + 1),
      sectionEnd: text.passages[index + 1]?.chapter !== passage.chapter,
    });
    unitEnds.set(ordinal, passage);

    const idOf = new Map<string, number>();
    for (const [key, id] of Object.entries(merge.placement[passage.id] ?? {})) {
      const name = textOf.get(`${id}|${key}`);
      if (name && !idOf.has(name)) idOf.set(name, id);
    }
    const narrator = narratorOf.get(passage.id);
    const found: { index: number; id: number }[] = [];
    if (idOf.size) {
      const names = [...idOf.keys()].sort((x, y) => y.length - x.length).map(escapeRegExp);
      const finder = new RegExp(`(?<!${WORD_CHAR})(?:${names.join('|')})(?!${WORD_CHAR})`, 'gu');
      const folded = fold(passage.text);
      for (const match of folded.matchAll(finder)) {
        const id = idOf.get(match[0])!;
        const keys = narratorKeys.get(castOf.get(id)?.id ?? -1);
        if (!keys || mentionIsNarrator(folded, match.index, match[0], keys, lexicon)) found.push({ index: match.index, id });
      }
    }
    if (narrator !== undefined && firstPerson) {
      const speech = speechRanges(passage.text);
      for (const match of fold(passage.text).matchAll(firstPerson)) {
        if (!insideRanges(speech, match.index)) found.push({ index: match.index, id: narrator });
      }
    }
    found.sort((x, y) => x.index - y.index);
    const lastOf = new Map<string, number>();
    let sentence = 0;
    for (const match of found) {
      while (match.index >= ends[sentence]) sentence++;
      const key = keyAt(match.id, passage, index, match.index);
      const at = base + sentence + 1;
      if (!key || lastOf.get(key) === at) continue;
      lastOf.set(key, at);
      let head = heads.get(key);
      if (!head) {
        head = { key } as XrayEntity;
        heads.set(key, head);
        mentioned.set(head, []);
      }
      mentioned.get(head)!.push(at);
      mentions++;
    }
  });

  const cast = { heads: [...heads.values()], headMentions: () => mentioned } as unknown as PassCast;
  const admitted = windowLinks(cast, units);
  const anchorOf = new Map<number, StoryGuideAnchor>();
  const links: BookKnowledgeXrayLink[] = [];
  for (const { a, b, score, count, from } of admitted) {
    const entityA = entityOf.get(a);
    if (!entityA || entityA === entityOf.get(b)) continue;
    let at = anchorOf.get(from);
    if (!at) {
      const passage = unitEnds.get(from)!;
      at = anchors.span(tailSpan(passage)) ?? { s: passage.s, end: true };
      anchorOf.set(from, at);
    }
    links.push({ a, b, score, count, at });
  }
  return { links, mentions, pairs: admitted.length };
}
