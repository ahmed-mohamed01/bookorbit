import { registerAs } from '@nestjs/config';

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
  const focus = benchFocus.length ? { benchFocus } : {};
  if (!value) return { throughSection: undefined, ...focus };
  const throughSection = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(throughSection)) {
    throw new RangeError('STORY_GUIDE_SNAPSHOT_THROUGH_SECTION must be a non-negative spine index');
  }
  return { throughSection, ...focus };
});
