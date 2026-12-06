import { computed, ref, watch } from 'vue'
import { ENTITY_GROUPS, matchesName } from '../lib/story-guide-search'
import type { EntityGroup, EntityView, StoryGuideView } from '../lib/story-guide-view'

export function usePagedEntities(view: () => StoryGuideView | null, group: () => EntityGroup, query: () => string, pageSize: number) {
  const limit = ref(pageSize)
  const matchingIn = (name: EntityGroup) => view()?.groups[name].filter((item) => matchesName(item, query())) ?? []
  const matching = computed(() => Object.fromEntries(ENTITY_GROUPS.map((name) => [name, matchingIn(name)])) as Record<EntityGroup, EntityView[]>)
  const filtered = computed(() => matchingIn(group()))
  const shown = computed(() => filtered.value.slice(0, limit.value))
  const hasMore = computed(() => shown.value.length < filtered.value.length)

  watch([group, query], () => {
    limit.value = pageSize
  })

  function showMore() {
    limit.value += pageSize
  }

  return { matching, filtered, shown, hasMore, showMore }
}
