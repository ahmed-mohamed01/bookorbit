import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { shallowRef } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { Permission } from '@bookorbit/types'
import { browseAnswer, pick, response, shelf } from '../__tests__/fixtures'
import DiscoverView from './DiscoverView.vue'
import DiscoverHeaderView from './DiscoverHeaderView.vue'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  error: vi.fn<(message: string) => void>(),
  toast: vi.fn<(message: string, options: { action?: { label: string; onClick: () => void } }) => number>(),
}))
const user = shallowRef<{ id: number; permissions: string[] } | null>(null)
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api: mocks.api }))
vi.mock('vue-sonner', () => ({
  toast: Object.assign(mocks.toast, { error: mocks.error, success: vi.fn<() => void>(), dismiss: vi.fn<() => void>() }),
}))

const prefix = '/api/v1/recommendations'
const id = '89a165e4-2abd-4b1c-b36f-17017d2a3fd8'
const taste = { id, name: 'Quiet mysteries', hidden: false, shares: '', core: [], also: [] }
const tasteRow = `[data-discover-shelf="taste:${id}"]`

let hidden: boolean
let save: () => Promise<Response> | undefined
let wrapper: VueWrapper

/** The server: a hidden taste's row is in neither the feed nor its own page. */
function serve(path: string, init?: RequestInit) {
  const row = shelf(`taste:${id}`, [pick('The Glass Violin'), pick('The Orchard Cipher')], 'genre', taste.name)
  const browse = browseAnswer(response([...(hidden ? [] : [row]), shelf('outside-usual', [pick('The Brass Moon')], 'genre', 'Outside your usual')]))
  if (path.startsWith(`${prefix}/browse/`)) {
    const header = browseAnswer(response([row])).pinned[0]
    return hidden ? new Response(null, { status: 404 }) : Response.json({ header, page: 1, pageCount: 1 })
  }
  if (path.startsWith(`${prefix}/browse?`)) return Response.json(browse)
  if (path === `${prefix}/tastes`) return Response.json({ tastes: [{ ...taste, hidden }], alone: [], unknown: [], builtAt: null })
  if (path === `${prefix}/tastes/${id}`) {
    const next = String(init?.body).includes('true')
    const held = save()
    if (held) return held
    hidden = next
    return Response.json({ ...taste, hidden })
  }
  if (path === `${prefix}/my-reviews`) return Response.json({ enabled: true, available: true })
  if (path === `${prefix}/latest?books=1`) return Response.json({ cards: [], opened: [], personal: 'ready', restricted: false })
  if (path === `${prefix}/awards`) return Response.json({ awards: [] })
  if (path === '/api/v1/libraries') return Response.json([])
  return Response.json({})
}

beforeEach(() => {
  vi.clearAllMocks()
  user.value = { id: 31, permissions: [Permission.BookRequestAccess] }
  hidden = false
  save = () => undefined
  mocks.api.mockImplementation(async (path, init) => serve(path, init))
})

afterEach(() => {
  wrapper?.unmount()
  user.value = null
})

async function render(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { name: 'recommendations', path: '/discover', component: DiscoverView },
      { name: 'recommendations-header', path: '/discover/list/:id', component: DiscoverHeaderView },
    ],
  })
  await router.push('/discover')
  if (path !== '/discover') await router.push(path)
  wrapper = mount(
    { template: '<RouterView />' },
    {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: { BookCoverPlaceholder: true, DiscoverPanel: true, PageTitleRow: { props: ['title'], template: '<h1>{{ title }}</h1>' } },
      },
    },
  )
  await flushPromises()
  return router
}

async function notMyTaste() {
  const button = wrapper
    .get(tasteRow)
    .findAll('button')
    .find((entry) => entry.text() === 'Not my taste')
  await button!.trigger('click')
  await flushPromises()
}

const listPage = `/discover/list/taste:${id}`

describe('a taste on its own page', () => {
  it('goes back to For you once "Not my taste" is saved, without a blank page in the history, and Undo restores the row', async () => {
    const router = await render(listPage)
    const replace = vi.spyOn(router, 'replace')
    await notMyTaste()
    expect(router.currentRoute.value.fullPath).toBe('/discover')
    expect(replace).toHaveBeenCalledOnce()
    expect(wrapper.find(tasteRow).exists()).toBe(false)
    expect(wrapper.text()).toContain('The Brass Moon')

    mocks.toast.mock.calls.at(-1)![1].action!.onClick()
    await flushPromises()
    expect(hidden).toBe(false)
    expect(wrapper.find(tasteRow).exists()).toBe(true)
  })

  it('puts the focus on the heading of For you after going back', async () => {
    await render(listPage)
    await notMyTaste()
    const heading = wrapper.get('[data-discover-shell]').element.closest('[tabindex="-1"]')
    expect(heading).not.toBeNull()
    expect(document.activeElement).toBe(heading)
  })

  it('stays on the page until the save succeeds, and when it fails', async () => {
    let fail!: (response: Response) => void
    save = () => new Promise<Response>((resolve) => (fail = resolve))
    const router = await render(listPage)
    await notMyTaste()
    expect(router.currentRoute.value.fullPath).toBe(listPage)
    fail(new Response(null, { status: 500 }))
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(listPage)
    expect(wrapper.find(tasteRow).exists()).toBe(true)
    expect(mocks.error).toHaveBeenCalledOnce()
  })

  it('opens For you instead of a hidden taste', async () => {
    hidden = true
    const router = await render(listPage)
    expect(router.currentRoute.value.fullPath).toBe('/discover')
    expect(wrapper.text()).toContain('The Brass Moon')
  })

  it('takes a fresh taste list over its own mark, so a taste shown again in another tab comes back', async () => {
    const router = await render('/discover')
    await notMyTaste()
    expect(wrapper.find(tasteRow).exists()).toBe(false)

    hidden = false
    await router.push(listPage)
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(listPage)
    expect(wrapper.find(tasteRow).exists()).toBe(true)
  })

  it('keeps its mark over a list asked for before the save ended', async () => {
    let answer!: (response: Response) => void
    const stale = new Promise<Response>((resolve) => (answer = resolve))
    mocks.api.mockImplementation(async (path, init) => (path === `${prefix}/tastes` ? stale : serve(path, init)))
    await render('/discover')
    await notMyTaste()
    answer(Response.json({ tastes: [taste], alone: [], unknown: [], builtAt: null }))
    await flushPromises()
    expect(wrapper.find(tasteRow).exists()).toBe(false)
  })
})
