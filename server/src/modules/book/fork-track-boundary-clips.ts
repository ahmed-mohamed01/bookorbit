import type { EpubMediaOverlayPlaylist } from '@bookorbit/types';

/**
 * A Storyteller track-boundary clip ends before it begins, so its own length is unknown and counts as
 * nothing on the narrated clock, which puts a place inside it at the next section. It gets what its
 * section's declared length leaves over, shared among the section's unknown clips.
 */
export function withTrackBoundaryClipDurations(playlist: EpubMediaOverlayPlaylist): EpubMediaOverlayPlaylist {
  const knownSeconds = new Map<number, number>();
  const unknownClips = new Map<number, number>();
  for (const item of playlist.items) {
    if (item.durationSeconds == null) unknownClips.set(item.sectionIndex, (unknownClips.get(item.sectionIndex) ?? 0) + 1);
    else knownSeconds.set(item.sectionIndex, (knownSeconds.get(item.sectionIndex) ?? 0) + item.durationSeconds);
  }
  if (unknownClips.size === 0) return playlist;

  const declared = new Map(playlist.sections.map((section) => [section.index, section.durationSeconds]));
  const items = playlist.items.map((item) => {
    const sectionSeconds = item.durationSeconds == null ? declared.get(item.sectionIndex) : null;
    if (sectionSeconds == null) return item;
    const leftover = Math.max(0, sectionSeconds - (knownSeconds.get(item.sectionIndex) ?? 0));
    return { ...item, durationSeconds: leftover / unknownClips.get(item.sectionIndex)! };
  });
  return { ...playlist, items };
}
