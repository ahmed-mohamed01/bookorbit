import { nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { useSettingsDraft } from '../useSettingsDraft'

interface Stored {
  on: boolean
  rate: string
  days: number
}

const FIRST: Stored = { on: true, rate: '128k', days: 14 }

function setup(initial: Stored | null) {
  const stored = ref(initial)
  return { stored, ...useSettingsDraft(() => stored.value) }
}

describe('useSettingsDraft', () => {
  it('stays empty until the settings are there, then takes all of them', async () => {
    const { stored, draft, unsaved } = setup(null)
    expect(draft.value).toBeNull()
    stored.value = FIRST
    await nextTick()
    expect(draft.value).toEqual(FIRST)
    expect(unsaved.value).toBe(0)
  })

  it('counts edits, leaves the stored settings alone and discards', () => {
    const { stored, draft, unsaved, reset } = setup({ ...FIRST })
    draft.value!.on = false
    draft.value!.days = 3
    expect(unsaved.value).toBe(2)
    expect(stored.value).toEqual(FIRST)
    reset()
    expect(draft.value).toEqual(FIRST)
    expect(unsaved.value).toBe(0)
  })

  it('gives only the edited fields to save', () => {
    const { draft, changes } = setup(FIRST)
    expect(changes.value).toEqual({})
    draft.value!.on = false
    draft.value!.days = 3
    expect(changes.value).toEqual({ on: false, days: 3 })
    draft.value!.on = true
    expect(changes.value).toEqual({ days: 3 })
  })

  it('moves untouched fields to newly stored values and keeps edited ones', async () => {
    const { stored, draft } = setup(FIRST)
    draft.value!.rate = '64k'
    stored.value = { on: false, rate: '96k', days: 7 }
    await nextTick()
    expect(draft.value).toEqual({ on: false, rate: '64k', days: 7 })
  })

  it('treats a cleared number as an edit', async () => {
    const { stored, draft, unsaved } = setup(FIRST)
    draft.value!.days = Number.NaN
    expect(unsaved.value).toBe(1)
    stored.value = { ...FIRST, days: 3 }
    await nextTick()
    expect(draft.value!.days).toBeNaN()
  })
})
