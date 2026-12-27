import { nextTick, onActivated, onDeactivated, shallowReactive, watch } from 'vue'
import { useRoute } from 'vue-router'

export function useDiscoverRoute() {
  const live = useRoute()
  function snapshot() {
    const { name, params, query, path, hash, fullPath } = live
    return { name, params, query, path, hash, fullPath }
  }

  const route = shallowReactive({ ...snapshot(), active: true })
  watch(
    () => live.fullPath,
    async () => {
      // KeepAlive deactivates the old page during the navigation's render.
      if (live.path !== route.path) await nextTick()
      if (route.active) Object.assign(route, snapshot())
    },
  )
  onActivated(() => {
    Object.assign(route, snapshot())
    route.active = true
  })
  onDeactivated(() => {
    route.active = false
  })
  return route
}
