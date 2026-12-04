import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter, createWebHistory, type RouterHistory } from 'vue-router'
import StoryGuidePeekNotice from './StoryGuidePeekNotice.vue'

let wrapper: VueWrapper | undefined

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

async function mountAt(url: string, history: RouterHistory = createMemoryHistory(), from?: string) {
  const router = createRouter({
    history,
    routes: [
      { path: '/read/:bookId/:fileId', name: 'reader', component: StoryGuidePeekNotice },
      { path: '/book/:bookId', name: 'book-detail', component: { render: () => null } },
    ],
  })
  if (from) await router.push(from)
  await router.push(url)
  wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  return router
}

const peek = '/read/430/21?format=epub&mode=peek&cfi=epubcfi(/6/6!/4/2/1:0)&from=story-guide&guide=431&place=Book%201%2C%20chapter%2023'

describe('StoryGuidePeekNotice', () => {
  it('says the reader is peeking from the guide and links back to the guide tab', async () => {
    const router = await mountAt(peek)
    const notice = wrapper!.get('[data-testid=story-guide-peek-notice]')
    expect(notice.text()).toContain('Peeking at Book 1, chapter 23 from the story guide. Your reading position is unchanged.')
    const back = notice.get('[data-testid=story-guide-peek-back]')
    expect(back.text()).toBe('Back to guide')
    expect(back.attributes('href')).toBe('/book/431?tab=story-guide')
    await back.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/book/431?tab=story-guide')
  })

  it('says a chapter landing opens at the start of the place', async () => {
    await mountAt(`${peek}&precision=chapter`)
    expect(wrapper!.get('[data-testid=story-guide-peek-notice]').text()).toContain(
      'Peeking at the start of Book 1, chapter 23 from the story guide. Your reading position is unchanged.',
    )
  })

  it('goes back to the guide entry it came from instead of adding one', async () => {
    const router = await mountAt(peek, createWebHistory(), '/book/431?tab=story-guide')
    const entries = window.history.length
    await wrapper!.get('[data-testid=story-guide-peek-back]').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 20))
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/book/431?tab=story-guide')
    expect(window.history.length).toBe(entries)
  })

  it('hides once reading starts, outside the guide and on dismiss', async () => {
    const router = await mountAt(peek)
    const { mode: _, ...query } = router.currentRoute.value.query
    await router.replace({ name: 'reader', params: router.currentRoute.value.params, query })
    expect(wrapper!.find('[data-testid=story-guide-peek-notice]').exists()).toBe(false)

    await mountAt('/read/430/21?format=epub&mode=peek')
    expect(wrapper!.find('[data-testid=story-guide-peek-notice]').exists()).toBe(false)

    await mountAt(peek)
    await wrapper!.get('button[aria-label="Hide this note"]').trigger('click')
    expect(wrapper!.find('[data-testid=story-guide-peek-notice]').exists()).toBe(false)
  })
})
