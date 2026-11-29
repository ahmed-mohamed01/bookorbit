import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AI_MANAGED_SETTING_PREFIX } from '../../../common/constants/app-settings.constants';
import { AppSettingsService } from '../../app-settings/app-settings.service';

export const STORY_GUIDE_MODES = ['book-knowledge', 'plus'] as const;

export interface StoryGuidePlusSettings {
  pipeline: (typeof STORY_GUIDE_MODES)[number];
  cards: boolean;
}

const KEY = `${AI_MANAGED_SETTING_PREFIX}fork.story-guide`;
const DEFAULTS: StoryGuidePlusSettings = { pipeline: 'book-knowledge', cards: true };

@Injectable()
export class StoryGuidePlusSettingsService implements OnModuleInit {
  private value: Readonly<StoryGuidePlusSettings> = DEFAULTS;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly settings: AppSettingsService) {}

  async onModuleInit(): Promise<void> {
    const value = await this.settings.getValue(KEY);
    if (value === null) return;
    let stored: Partial<StoryGuidePlusSettings> | null;
    try {
      stored = JSON.parse(value) as Partial<StoryGuidePlusSettings> | null;
    } catch {
      return;
    }
    this.value = {
      pipeline: stored?.pipeline === 'plus' ? 'plus' : DEFAULTS.pipeline,
      cards: typeof stored?.cards === 'boolean' ? stored.cards : DEFAULTS.cards,
    };
  }

  get(): Readonly<StoryGuidePlusSettings> {
    return this.value;
  }

  async update(settings: StoryGuidePlusSettings): Promise<StoryGuidePlusSettings> {
    const value = { pipeline: settings.pipeline, cards: settings.cards };
    const write = this.writing.then(async () => {
      await this.settings.setValue(KEY, JSON.stringify(value));
      this.value = value;
    });
    this.writing = write.catch(() => undefined);
    await write;
    return value;
  }
}
