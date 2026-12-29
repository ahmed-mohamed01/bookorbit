import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import SettingsForm from '../SettingsForm.vue'

enableAutoUnmount(afterEach)

describe('SettingsForm', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function open(unsaved: number) {
    const count = ref(unsaved)
    const page = { render: () => h(SettingsForm, { unsaved: count.value, name: 'Watchlist', saving: false }) }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: page },
        { path: '/other', component: { render: () => null } },
      ],
    })
    await router.push('/')
    mount(RouterView, { global: { plugins: [router] } })
    await flushPromises()
    return { router, count }
  }

  it('asks before leaving with unsaved changes, and stays when the answer is no', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { router } = await open(2)
    await router.push('/other')
    expect(confirm).toHaveBeenCalledExactlyOnceWith('You have unsaved changes. Leave the page and lose them?')
    expect(router.currentRoute.value.path).toBe('/')

    confirm.mockReturnValue(true)
    await router.push('/other')
    expect(router.currentRoute.value.path).toBe('/other')
  })

  it('leaves without a question once everything is saved', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const { router, count } = await open(1)
    count.value = 0
    await flushPromises()
    await router.push('/other')
    expect(confirm).not.toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/other')
  })
})
