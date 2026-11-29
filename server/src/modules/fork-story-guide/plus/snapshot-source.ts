import { STORY_TEXT_EXTRACTION_VERSION } from '../../story-guides/text/extraction-version';
import { storyTextKey } from '../../story-guides/text/story-sections';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';

export function snapshotStoryTextSource(source: StoryTextSource, throughSection: number, { preserveKey = false } = {}): StoryTextSource {
  return {
    async read(file) {
      const read = await source.read(file);
      const book = { ...read.book, sections: read.book.sections.filter(({ index }) => index <= throughSection) };
      const sections = read.sections.filter(({ s }) => s <= throughSection);
      return { book, sections, key: preserveKey ? read.key : storyTextKey(book, sections, STORY_TEXT_EXTRACTION_VERSION) };
    },
  };
}
