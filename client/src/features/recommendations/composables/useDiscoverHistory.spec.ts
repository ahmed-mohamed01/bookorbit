import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, shallowRef } from 'vue'
import { matchedRouteKey, routerKey, type RouteLocationNormalized } from 'vue-router'
import { useDiscoverSession } from './discover-session'
import { useDiscoverHistory, type DiscoverSelection } from './useDiscoverHistory'

const leave = vi.hoisted(() => ({
  guard: null as ((to: Partial<RouteLocationNormalized>) => void) | null,
  update: null as (() => void) | null,
}))
const user = shallowRef<{ id: number } | null>({ id: 1 })

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('vue-router', async (original) => ({
  ...(await original<object>()),
  onBeforeRouteUpdate: (guard: () => void) => {
    leave.update = guard
  },
}))

let wrapper: VueWrapper | undefined
let afterNavigation: ((to: unknown, from: unknown, failure?: unknown) => void) | null = null
const state = { position: 0 }

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, options: ScrollToOptions) {
      if (options.top !== undefined) this.scrollTop = options.top
    },
  })
})

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  wrapper?.unmount()
  wrapper = undefined
  leave.guard = null
  leave.update = null
  afterNavigation = null
})

function render(entry: number, ready = shallowRef(true)) {
  state.position = entry
  const selection = shallowRef<DiscoverSelection | null>({ sectionId: 'personal', workKey: 'nova' })
  const Page = defineComponent({
    setup() {
      const page = shallowRef<HTMLElement | null>(null)
      const scroller = shallowRef<HTMLElement | null>(null)
      useDiscoverHistory(page, selection, () => {}, scroller, ready)
      return () => h('div', { ref: scroller }, [h('div', { ref: page })])
    },
  })
  wrapper = mount(Page, {
    attachTo: document.body,
    global: {
      provide: {
        [routerKey as symbol]: {
          options: { history: { state } },
          beforeEach: (hook: (to: Partial<RouteLocationNormalized>, from: Partial<RouteLocationNormalized>) => void) => {
            leave.guard = (to) => hook(to, { name: 'recommendations', fullPath: '/discover' })
            return () => {
              leave.guard = null
            }
          },
          afterEach: (hook: typeof afterNavigation) => {
            afterNavigation = hook
            return () => {
              afterNavigation = null
            }
          },
        },
        [matchedRouteKey as symbol]: shallowRef({}),
      },
    },
  })
  ;(wrapper.element as HTMLElement).scrollTop = 640
  return selection
}

async function navigate(position: number) {
  leave.update!()
  state.position = position
  afterNavigation!({}, {})
  await flushPromises()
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

  it('saves each entry of the page on a pushed view change and gives its place back on Back, reading the entry each time', async () => {
    const selection = render(3)
    selection.value = null
    const shell = wrapper!.element as HTMLElement
    await navigate(4)
    expect(useDiscoverSession().value!.discoverHistory.get(3)).toEqual({ top: 640, selection: null })
    shell.scrollTop = 90
    leave.guard!({ name: 'recommendations-header' })
    expect(useDiscoverSession().value!.discoverHistory.get(4)).toEqual({ top: 90, selection: null })

    await navigate(3)
    expect(shell.scrollTop).toBe(640)
    expect(useDiscoverSession().value!.discoverHistory.has(3)).toBe(false)
  })

  it('gives the place back on every return from a list page while Discover stays mounted', async () => {
    const selection = render(7)
    selection.value = null
    const shell = wrapper!.element as HTMLElement
    for (const top of [640, 1200]) {
      shell.scrollTop = top
      leave.guard!({ name: 'recommendations-header' })
      state.position = 8
      afterNavigation!({ name: 'recommendations-header' }, { name: 'recommendations' })
      shell.scrollTop = 0
      state.position = 7
      afterNavigation!({ name: 'recommendations' }, { name: 'recommendations-header' })
      await flushPromises()
      expect(shell.scrollTop).toBe(top)
    }
  })

  it('forgets the place of an entry that a replace gives to something else', async () => {
    const selection = render(5)
    selection.value = null
    await navigate(5)
    expect(useDiscoverSession().value!.discoverHistory.has(5)).toBe(false)
  })
  it('holds the saved scroll position until the restored catalogue has rendered', async () => {
    const ready = shallowRef(true)
    render(1, ready)
    await navigate(2)
    const shell = wrapper!.element as HTMLElement
    shell.scrollTop = 0
    ready.value = false
    await navigate(1)
    expect(shell.scrollTop).toBe(0)
    ready.value = true
    await flushPromises()
    expect(shell.scrollTop).toBe(640)
  })
})
