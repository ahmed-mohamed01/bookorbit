import { inject, provide, type InjectionKey } from 'vue'
import type { StoryGuideView } from '../lib/story-guide-view'

/** What names in a text link against: the view's entries, the entry the text belongs to and where a link goes. */
export interface MentionLinks {
  view: StoryGuideView
  self: string
  open: (key: string) => void
}

const MENTION_LINKS: InjectionKey<() => MentionLinks | null> = Symbol('story-guide-mention-links')

export function provideMentionLinks(links: () => MentionLinks | null) {
  provide(MENTION_LINKS, links)
}

/** Without a provider, text stays plain. */
export function useMentionLinks() {
  return inject(MENTION_LINKS, () => null)
}
