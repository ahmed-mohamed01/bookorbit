import type { StoryGuideAnchor, StoryGuideChronicle, StoryGuideChronicleTimelineEntry } from '@bookorbit/types';
import type { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import { escapeRegExp, WORD_CHAR } from '../../../story-guides/pipeline/name-text';
import type { PassageSpan, StoryMergeResult } from '../../../story-guides/pipeline/story-guide.types';
import type { cardBookIndex } from './card-step';

type CardIndex = ReturnType<typeof cardBookIndex>;

/** `locateName` with each spelling's pattern compiled once per assembly instead of once per passage. */
export function nameLocator() {
  const patterns = new Map<string, RegExp>();
  return (text: string, name: string): { offset: number; text: string } | null => {
    const target = name.replace(/’/g, "'");
    if (!target) return null;
    let pattern = patterns.get(target);
    if (!pattern) patterns.set(target, (pattern = new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(target)}(?!${WORD_CHAR})`, 'u')));
    const folded = text.replace(/’/g, "'");
    const bounded = pattern.exec(folded);
    const offset = bounded ? bounded.index : folded.indexOf(target);
    return offset < 0 ? null : { offset, text: text.slice(offset, offset + target.length) };
  };
}

function firstMentions(
  index: CardIndex,
  merge: StoryMergeResult,
  unit: number,
  locateName: ReturnType<typeof nameLocator>,
): Map<number, PassageSpan> {
  const found = new Map<number, PassageSpan>();
  for (const passage of index.passages[unit]) {
    const here = new Map<number, PassageSpan>();
    for (const [key, placed] of Object.entries(merge.placement[passage.id] ?? {})) {
      const id = index.route(placed, unit);
      if (found.has(id)) continue;
      const name = merge.entities[placed]?.names.find((entry) => entry.key === key)?.text;
      const at = name ? locateName(passage.text, name) : null;
      if (at && (!here.has(id) || at.offset < here.get(id)!.offset)) here.set(id, { passage: passage.id, offset: at.offset, text: at.text });
    }
    for (const span of here.values()) {
      const lineEnd = passage.text.indexOf('\n', span.offset);
      span.text = passage.text.slice(span.offset, lineEnd < 0 ? undefined : lineEnd);
    }
    for (const [id, span] of here) found.set(id, span);
  }
  return found;
}

const anchorId = (anchor: StoryGuideAnchor) => ('q' in anchor ? `${anchor.s}:${anchor.o}:${anchor.q}` : undefined);

/**
 * One timeline entry per unit an entry is named in. A note's `at` is the quote that opens with the
 * entry's first mention in the unit, because the reader merges notes that share a quote anchor; a
 * mention it cannot place, or one another entry's note already uses, falls back to the chapter end.
 */
export function cardChronicle(
  index: CardIndex,
  merge: StoryMergeResult,
  notes: readonly ReadonlyMap<number, string>[],
  keys: ReadonlyMap<number, string>,
  through: readonly (StoryGuideAnchor | null)[],
  anchors: StoryAnchors,
  basis: string,
): StoryGuideChronicle {
  const entities: StoryGuideChronicle['entities'] = {};
  const used = new Set<string>();
  const locate = nameLocator();
  for (const { index: unit } of index.units) {
    const end = through[unit];
    if (!end) continue;
    const written = notes[unit] ?? new Map<number, string>();
    const ids = new Set([...index.named[unit], ...written.keys()]);
    if (!ids.size) continue;
    const mentions = firstMentions(index, merge, unit, locate);
    for (const id of ids) {
      const key = keys.get(id);
      if (!key) continue;
      const note = written.get(id) ?? null;
      const span = mentions.get(id);
      let at = (span && anchors.span(span)) || null;
      const atId = at && anchorId(at);
      if (note && atId) {
        if (used.has(atId)) at = null;
        else used.add(atId);
      }
      const entry: StoryGuideChronicleTimelineEntry = { through: end, chapter: null, note, at: at ?? { s: end.s, end: true } };
      (entities[key] ??= { about: [], timeline: [] }).timeline.push(entry);
    }
  }
  return { version: 1, basis, entities };
}
