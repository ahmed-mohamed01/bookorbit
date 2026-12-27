import type { DiscoverMood } from '@bookorbit/types';

import { TRAIT_HIGH, TRAIT_LOW, TRAIT_MIN_CONFIDENCE, type FeelAxis, type FeelProfile } from './feel';

export function moodsOf(profile: FeelProfile): DiscoverMood[] {
  const value = (axis: FeelAxis) => {
    const read = profile.axes[axis];
    return read && read.confidence >= TRAIT_MIN_CONFIDENCE ? read.value : undefined;
  };
  const high = (axis: FeelAxis) => (value(axis) ?? 0.5) > TRAIT_HIGH;
  const low = (axis: FeelAxis) => (value(axis) ?? 0.5) < TRAIT_LOW;
  const moods: DiscoverMood[] = [];
  if (low('tone') || high('violence')) moods.push('dark');
  else if (high('tone') || (low('stakes') && low('violence'))) moods.push('light');
  if (high('stakes') && (high('wonder') || value('wonder') === undefined)) moods.push('epic');
  if (high('pace') || low('density')) moods.push('quick');
  if (high('humour')) moods.push('funny');
  return moods;
}
