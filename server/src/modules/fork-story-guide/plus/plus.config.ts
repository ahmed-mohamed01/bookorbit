import { registerAs } from '@nestjs/config';
import { isAbsolute } from 'node:path';

export const storyGuidePlusConfig = registerAs('storyGuidePlus', () => {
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
  if (!value) return { throughSection: undefined, ...bench };
  const throughSection = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(throughSection)) {
    throw new RangeError('STORY_GUIDE_SNAPSHOT_THROUGH_SECTION must be a non-negative spine index');
  }
  return { throughSection, ...bench };
});
