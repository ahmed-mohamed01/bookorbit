import { reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import WebSerialDefaults from '../components/settings/WebSerialDefaults.vue'

const indexBudgetInvalid = ref(false)
const draft = reactive({
  manga: { targetLibraryId: null, targetFolderId: null },
  novel: { targetLibraryId: null, targetFolderId: null, defaultPackaging: 'volume', indexDailyBudget: 5 },
  maxConcurrentJobs: 2,
})

vi.mock('../components/settings/settingsContext', () => ({ useWebSerialSettingsContext: () => ({ draft, indexBudgetInvalid }) }))
vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref } = await import('vue')
  return { useLibraries: () => ({ libraries: ref([]) }) }
})

describe('WebSerialDefaults', () => {
  it('keeps a page budget that blocks the save in view after the index is gone', async () => {
    const wrapper = mount(WebSerialDefaults, { props: { indexed: false } })
    expect(wrapper.find('#web-serials-index-budget').exists()).toBe(false)
    indexBudgetInvalid.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('#web-serials-index-budget').exists()).toBe(true)
  })
})
