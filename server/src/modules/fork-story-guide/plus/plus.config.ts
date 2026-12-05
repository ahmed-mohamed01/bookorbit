import { registerAs } from '@nestjs/config';
import { isAbsolute } from 'node:path';

import { isRecord, parseJson } from '../../ai/adapters/ai-adapter-common';
import type { OpenRouterOverrides } from '../../ai/adapters/fork-openrouter-overrides';

const DEFAULT_OPENROUTER_OVERRIDES: OpenRouterOverrides = {
  'z-ai/glm-5.3-flash': { provider: { order: ['relace/fp4', 'wafer/us'], allow_fallbacks: true } },
};

function parseOpenRouterOverrides(value: string | undefined): OpenRouterOverrides {
  if (value === undefined) return DEFAULT_OPENROUTER_OVERRIDES;
  const map = parseJson(value);
  if (
    !isRecord(map) ||
    Object.values(map).some(
      (entry) =>
        !isRecord(entry) ||
        (entry.provider !== undefined && !isRecord(entry.provider)) ||
        (entry.reasoning !== undefined && !isRecord(entry.reasoning)),
    )
  ) {
    throw new RangeError('STORY_GUIDE_OPENROUTER_OVERRIDES must be a JSON object keyed by model ID with optional provider and reasoning objects');
  }
  return map as OpenRouterOverrides;
}

export const storyGuidePlusConfig = registerAs('storyGuidePlus', () => {
  const openRouterOverrides = parseOpenRouterOverrides(process.env.STORY_GUIDE_OPENROUTER_OVERRIDES);
  const value = process.env.STORY_GUIDE_SNAPSHOT_THROUGH_SECTION?.trim();
  const benchFocus = [
    ...new Set(
      (process.env.STORY_GUIDE_BENCH_FOCUS ?? '')
        .split(',')
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort();
  const benchDumpDir = process.env.STORY_GUIDE_BENCH_DUMP_DIR?.trim();
  if (benchDumpDir && (!isAbsolute(benchDumpDir) || benchDumpDir.includes('\0'))) {
    throw new RangeError('STORY_GUIDE_BENCH_DUMP_DIR must be an absolute path');
  }
  const bench = { ...(benchFocus.length && { benchFocus }), ...(benchDumpDir && { benchDumpDir }) };
  if (!value) return { throughSection: undefined, ...bench, openRouterOverrides };
  const throughSection = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(throughSection)) {
    throw new RangeError('STORY_GUIDE_SNAPSHOT_THROUGH_SECTION must be a non-negative spine index');
  }
  return { throughSection, ...bench, openRouterOverrides };
});
