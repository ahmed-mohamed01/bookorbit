import type { ForkStoryGuideSettings } from '@bookorbit/types';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AI_MANAGED_SETTING_PREFIX } from '../../../common/constants/app-settings.constants';
import { AppSettingsService } from '../../app-settings/app-settings.service';

export const STORY_GUIDE_MODES = ['plus', 'upstream'] as const;

const KEY = `${AI_MANAGED_SETTING_PREFIX}fork.story-guide`;
const DEFAULTS: ForkStoryGuideSettings = { pipeline: 'plus', cards: true };

@Injectable()
export class StoryGuidePlusSettingsService implements OnModuleInit {
  private value: Readonly<ForkStoryGuideSettings> = DEFAULTS;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly settings: AppSettingsService) {}

  async onModuleInit(): Promise<void> {
    const value = await this.settings.getValue(KEY);
    if (value === null) return;
    let stored: Partial<ForkStoryGuideSettings> | null;
    try {
      stored = JSON.parse(value) as Partial<ForkStoryGuideSettings> | null;
    } catch {
      return;
    }
    this.value = {
      pipeline: stored?.pipeline === 'upstream' ? 'upstream' : DEFAULTS.pipeline,
      cards: typeof stored?.cards === 'boolean' ? stored.cards : DEFAULTS.cards,
    };
  }

  get(): Readonly<ForkStoryGuideSettings> {
    return this.value;
  }

  async update(settings: ForkStoryGuideSettings): Promise<ForkStoryGuideSettings> {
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
