import type { DiscoverItem, DiscoverLatestCard, DiscoverLatestCardPage, DiscoverLatestResponse } from '@bookorbit/types'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, shallowRef } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pick } from '../__tests__/fixtures'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
}))
const user = shallowRef<{ id: number } | null>({ id: 1 })

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))

import { useDiscoverLatest } from './useDiscoverLatest'
import { useDiscoverSession } from './discover-session'

const feedPath = '/api/v1/recommendations/latest'
const card = {
  id: 'list:npr:sff:2026',
  kind: 'list',
  source: 'npr',
  sourceName: 'NPR Books We Love: Sci-fi & fantasy',
  title: 'NPR Books We Love 2026',
  datedAt: '2026-12-20T00:00:00.000Z',
  dated: 'published',
  covers: [],
  total: 4,
  matched: 2,
  inLibrary: 0,
} satisfies DiscoverLatestCard

const feed: DiscoverLatestResponse = { rankedAt: '2026-12-26T00:00:00.000Z', personal: 'ready', restricted: false, cards: [card], opened: [] }

function answer(data: DiscoverLatestCardPage): Response {
  return new Response(JSON.stringify(data), { status: 200 })
}

function page(best: DiscoverItem[], rest: DiscoverItem[], number = 1, pageCount = 1): DiscoverLatestCardPage {
  return { card, best, rest, page: number, pageCount, restricted: false }
}

function cardPath(id: string, number: number): string {
  return `${feedPath}/cards/${encodeURIComponent(id)}?page=${number}`
}

function openedPath(id: string): string {
  return `${feedPath}/cards/${encodeURIComponent(id)}/opened`
}

async function openLatest() {
  let latest!: ReturnType<typeof useDiscoverLatest>
  const wrapper = mount(
    defineComponent({
      setup() {
        latest = useDiscoverLatest()
        return () => null
      },
    }),
  )
  return { latest, wrapper }
}

describe('useDiscoverLatest', () => {
  beforeEach(() => {
    mocks.api.mockReset()
    user.value = { id: Math.random() }
  })

  it('loads the feed once and hides a dismissed book from the opened list', async () => {
    mocks.api.mockImplementation(async (path) => {
      if (path === `${feedPath}?books=1`) return new Response(JSON.stringify(feed), { status: 200 })
      if (path === cardPath(card.id, 1)) return answer(page([pick('a'), pick('b')], [pick('c')]))
      if (path === openedPath(card.id)) return new Response(null, { status: 204 })
      throw new Error(path)
    })
    const { latest } = await openLatest()

    latest.ensure()
    latest.ensure()
    await flushPromises()
    expect(latest.feed.value).toEqual(feed)
    expect(mocks.api.mock.calls.filter(([path]) => path === `${feedPath}?books=1`)).toHaveLength(1)

    await latest.open(card.id)
    expect(latest.cardState.value).toBe('ready')
    expect(latest.items.value.map((book) => book.workKey)).toEqual(['a', 'b', 'c'])
    expect(mocks.api).toHaveBeenCalledWith(cardPath(card.id, 1))
    expect(mocks.api).toHaveBeenCalledWith(openedPath(card.id), { method: 'POST' })

    const session = useDiscoverSession().value!
    session.dismissals.value = new Map([['b', { series: 'nova', authors: [] }]])
    expect(latest.items.value.map((book) => book.workKey)).toEqual(['a', 'c'])
  })

  it('keeps the feed order while opening cards and marks each open of a card, not each page', async () => {
    mocks.api.mockImplementation(async (path) => {
      if (path === `${feedPath}?books=1`) return new Response(JSON.stringify(feed), { status: 200 })
      if (path === cardPath(card.id, 1)) return answer(page([pick('a')], [], 1, 3))
      if (path === cardPath(card.id, 2)) return answer(page([], [pick('b')], 2, 3))
      if (path === openedPath(card.id)) return new Response(null, { status: 204 })
      throw new Error(path)
    })
    const { latest } = await openLatest()
    latest.ensure()
    await flushPromises()
    const loaded = latest.feed.value

    await latest.open(card.id)
    await latest.open(card.id, 2)
    await latest.open(card.id, 2)

    expect(latest.feed.value).toBe(loaded)
    expect(mocks.api.mock.calls.filter(([path]) => path === `${feedPath}?books=1`)).toHaveLength(1)
    expect(mocks.api.mock.calls.filter(([path]) => path === openedPath(card.id))).toHaveLength(1)
    expect(latest.cardPage.value).toBe(2)
    expect(latest.items.value.map((book) => book.workKey)).toEqual(['b'])

    latest.close()
    await latest.open(card.id)
    await flushPromises()
    expect(mocks.api.mock.calls.filter(([path]) => path === openedPath(card.id))).toHaveLength(2)
  })

  it('tells a list that is gone apart from a failure and retries the page', async () => {
    let failing = true
    mocks.api.mockImplementation(async (path) => {
      if (path === cardPath(card.id, 1)) return new Response(null, { status: 404 })
      if (path === cardPath('award:hugo:2026', 1)) {
        return failing ? new Response(null, { status: 500 }) : answer(page([pick('a')], []))
      }
      if (path.endsWith('/opened')) return new Response(null, { status: 204 })
      throw new Error(path)
    })
    const { latest } = await openLatest()

    await latest.open(card.id)
    expect(latest.cardState.value).toBe('not-found')
    expect(latest.card.value).toBeNull()

    await latest.open('award:hugo:2026')
    expect(latest.cardState.value).toBe('error')
    failing = false
    latest.retry()
    await flushPromises()
    expect(latest.cardState.value).toBe('ready')
    expect(latest.items.value.map((book) => book.workKey)).toEqual(['a'])
  })

  it('refetches the feed on refresh and forgets the opened card on close', async () => {
    let ranked = 0
    mocks.api.mockImplementation(async (path) => {
      if (path === `${feedPath}?books=1`) return new Response(JSON.stringify({ ...feed, rankedAt: `rank-${++ranked}` }), { status: 200 })
      if (path === cardPath(card.id, 1)) return answer(page([pick('a')], []))
      if (path === openedPath(card.id)) return new Response(null, { status: 204 })
      throw new Error(path)
    })
    const { latest } = await openLatest()
    latest.ensure()
    await flushPromises()
    latest.refresh()
    await flushPromises()
    expect(mocks.api.mock.calls.filter(([path]) => path === `${feedPath}?books=1`)).toHaveLength(2)

    await latest.open(card.id)
    latest.close()
    expect(latest.cardState.value).toBe('idle')
    expect(latest.card.value).toBeNull()
    expect(latest.items.value).toEqual([])
  })
})
