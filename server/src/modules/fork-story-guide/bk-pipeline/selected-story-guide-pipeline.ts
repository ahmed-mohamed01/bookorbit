import { storyGuidePipelineName } from '../../story-guides/pipeline/create-pipeline';
import type { StoryGuidePipeline } from '../../story-guides/pipeline/story-guide-pipeline';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { createPlusStoryGuidePipeline } from '../plus/create-plus-pipeline';
import type { ReadBookKnowledgeMode } from '../plus/plus-mode';
import type { StoryGuidePlusSettingsService } from '../plus/plus-settings.service';

export interface SelectedPipeline extends StoryGuidePipeline {
  name: string;
  bookKnowledge: boolean;
}

export class SelectedStoryGuidePipeline implements StoryGuidePipeline {
  private readonly bk: SelectedPipeline;
  private readonly plus: SelectedPipeline;
  private readonly plusWithoutCards: SelectedPipeline;

  constructor(
    bookKnowledge: StoryGuidePipeline,
    private readonly source: StoryTextSource,
    private readonly settings: Pick<StoryGuidePlusSettingsService, 'get'>,
    throughSection?: number,
    private readonly readSavedMode?: ReadBookKnowledgeMode,
    private readonly benchFocus?: readonly string[],
    private readonly benchDumpDir?: string,
  ) {
    this.bk = { ...bookKnowledge, name: storyGuidePipelineName(bookKnowledge.steps, bookKnowledge.assembleVersion), bookKnowledge: true };
    this.plus = this.createPlus(true, throughSection);
    this.plusWithoutCards = this.createPlus(false, throughSection);
  }

  select(name?: string): SelectedPipeline {
    if (name === undefined) {
      const { pipeline, cards } = this.settings.get();
      if (pipeline === 'book-knowledge') return this.bk;
      return cards ? this.plus : this.plusWithoutCards;
    }
    if (name === this.plus.name) return this.plus;
    if (name === this.plusWithoutCards.name) return this.plusWithoutCards;
    const cut = /^cut([0-9a-z]+)\.([01])\./.exec(name);
    if (cut) return this.createPlus(cut[2] === '1', Number.parseInt(cut[1], 36));
    if (/\.p\d+$/.test(name)) return this.createPlus(/\.ca\d+\./.test(name));
    return this.bk;
  }

  private createPlus(cards: boolean, throughSection?: number): SelectedPipeline {
    return {
      ...createPlusStoryGuidePipeline(this.source, {
        cards,
        throughSection,
        readSavedMode: this.readSavedMode,
        benchFocus: this.benchFocus,
        benchDumpDir: this.benchDumpDir,
      }),
      bookKnowledge: false,
    };
  }

  get steps() {
    return this.select().steps;
  }

  get assembleVersion() {
    return this.select().assembleVersion;
  }

  assemble(ctx: Parameters<StoryGuidePipeline['assemble']>[0]) {
    return this.select().assemble(ctx);
  }

  render(payload: unknown, format: number) {
    return this.select().render(payload, format);
  }
}
