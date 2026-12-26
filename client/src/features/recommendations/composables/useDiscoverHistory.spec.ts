import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, shallowRef } from 'vue'
import { matchedRouteKey, routerKey, type RouteLocationNormalized } from 'vue-router'
import { useDiscoverSession } from './discover-session'
import { useDiscoverHistory, type DiscoverSelection } from './useDiscoverHistory'

const leave = vi.hoisted(() => ({ guard: null as ((to: Partial<RouteLocationNormalized>) => void) | null }))
const user = shallowRef<{ id: number } | null>({ id: 1 })

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('vue-router', async (original) => ({
  ...(await original<object>()),
  onBeforeRouteLeave: (guard: (to: Partial<RouteLocationNormalized>) => void) => {
    leave.guard = guard
  },
}))

let wrapper: VueWrapper | undefined

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
})

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  wrapper?.unmount()
  wrapper = undefined
  leave.guard = null
})

function render(entry: number) {
  const selection = shallowRef<DiscoverSelection | null>({ sectionId: 'personal', fromRow: true })
  const Page = defineComponent({
    setup() {
      const page = shallowRef<HTMLElement | null>(null)
      const scroller = shallowRef<HTMLElement | null>(null)
      useDiscoverHistory(page, selection, () => {}, scroller)
      return () => h('div', { ref: scroller }, [h('div', { ref: page })])
    },
  })
  wrapper = mount(Page, {
    attachTo: document.body,
    global: {
      provide: {
        [routerKey as symbol]: { options: { history: { state: { position: entry } } } },
        [matchedRouteKey as symbol]: shallowRef({}),
      },
    },
  })
  ;(wrapper.element as HTMLElement).scrollTop = 640
  return selection
}

describe('useDiscoverHistory', () => {
  it.each(['recommendations-header', 'recommendations-award'])('saves the scroll position and open panel when leaving for %s', (name) => {
    const selection = render(7)
    leave.guard!({ name })
    expect(useDiscoverSession().value!.discoverHistory.get(7)).toEqual({ top: 640, selection: selection.value })
  })

  it('saves nothing when leaving Discover for another page', () => {
    render(8)
    leave.guard!({ name: 'library' })
    expect(useDiscoverSession().value!.discoverHistory.has(8)).toBe(false)
  })
})
