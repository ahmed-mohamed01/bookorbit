import type { StoryMergeResult, StoryNameEntry } from '../../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../../story-guides/pipeline/text-step';

export const WORLD_NOTES_PER_ROW = 3;
export const WORLD_RECHECK_NOTES = 4;
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

function labelledEvidence(what: string | undefined, excerpt: string): string {
  return [what && `note: ${what}`, excerpt && `text: ${excerpt}`].filter(Boolean).join('\n');
}

export function ideaWorldEvidence(entry: StoryNameEntry, passage: StoryPassage): string {
  const anchors = [entry.at[entry.name], ...Object.values(entry.at)];
  const anchor = anchors.find((at) => at?.passage === passage.id && at.text && passage.text.slice(at.offset, at.offset + at.text.length) === at.text);
  const sentence = anchor && sentences.segment(passage.text).containing(anchor.offset);
  const excerpt =
    sentence && anchor
      ? passage.text.slice(Math.max(sentence.index, anchor.offset - 180), Math.min(sentence.index + sentence.segment.length, anchor.offset + 260))
      : '';
  return labelledEvidence(entry.what, excerpt.trim());
}

export function* worldEvidence(entity: StoryMergeResult['entities'][number], passages: ReadonlyMap<string, StoryPassage>) {
  const names = new Map(entity.names.map(({ at }) => [at.passage, at.offset]));
  const notes = new Map(entity.what.map(({ passage, text }) => [passage, text]));
  for (const id of entity.passages) {
    const passage = passages.get(id);
    if (!passage) continue;
    const offset = names.get(id) ?? passage.text.indexOf(entity.name);
    const excerpt = offset >= 0 ? passage.text.slice(Math.max(0, offset - 180), offset + 260) : '';
    const what = notes.get(id);
    yield { id, passage, note: [what, excerpt].filter(Boolean).join('\n'), evidence: labelledEvidence(what, excerpt) };
  }
}
