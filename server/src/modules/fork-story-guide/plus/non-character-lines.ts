import { linesUnits } from '../../story-guides/pipeline/lines-step';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import { passageOrder } from '../../story-guides/pipeline/step-context';
import type { StoryLineChange, StoryLinesResult, StoryMergeResult, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import type { TextStepResult } from '../../story-guides/pipeline/text-step';
import type { PlusJoin } from './plus-review';

export function nonCharacterLines(text: TextStepResult, merge: StoryMergeResult, review: StoryReviewResult): [string, StoryLinesResult][] {
  const { units, unitOf } = linesUnits(text);
  const order = passageOrder(text);
  const notes = units.map(() => new Map<number, { order: number; change: StoryLineChange }>());
  const joins = new Map<number, PlusJoin>(review.joins.map((join) => [join.member, join]));
  const kinds = merge.entities.map(entityKind);
  for (const entity of merge.entities) {
    const join = joins.get(entity.id);
    const joinOrder = join ? order.get(join.at.passage)! : Infinity;
    for (const note of entity.what) {
      const index = unitOf.get(note.passage);
      const position = order.get(note.passage);
      if (index === undefined || position === undefined || !note.text.trim()) continue;
      const id = join && position >= joinOrder ? join.into : entity.id;
      if (kinds[id] === 'character' || (notes[index].get(id)?.order ?? -1) > position) continue;
      notes[index].set(id, { order: position, change: { entity: id, name: merge.entities[id].name, text: note.text } });
    }
  }
  const previous = new Map<number, string>();
  return units.flatMap(({ id, index, through }) => {
    const lines: StoryLineChange[] = [];
    for (const { change } of notes[index].values()) {
      if (previous.get(change.entity) === change.text) continue;
      previous.set(change.entity, change.text);
      lines.push(change);
    }
    return lines.length > 0 ? [[id, { through, lines, dropped: [], rewritten: 0 }]] : [];
  });
}
