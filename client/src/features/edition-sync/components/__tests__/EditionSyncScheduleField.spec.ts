import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import EditionSyncScheduleField from '../EditionSyncScheduleField.vue'

function mountField(cronExpression: string | null, runHours = 8) {
  return mount(EditionSyncScheduleField, { props: { cronExpression, runHours } })
}

const lastValid = (wrapper: ReturnType<typeof mountField>) => (wrapper.emitted('update:valid') ?? []).at(-1)?.[0]

describe('EditionSyncScheduleField', () => {
  it('keeps the custom editor open when the expression is cleared instead of flipping to Never', async () => {
    const wrapper = mountField('15 4 * * 1-5')
    expect(wrapper.find('#edition-sync-cron').exists()).toBe(true)

    await wrapper.get('#edition-sync-cron').setValue('')
    expect(wrapper.emitted('update:cronExpression')!.at(-1)).toEqual([null])
    await wrapper.setProps({ cronExpression: null })

    expect(wrapper.find('#edition-sync-cron').exists()).toBe(true)
    expect(wrapper.get('[role="radio"][aria-checked="true"]').text()).toBe('Custom')
    expect(lastValid(wrapper)).toBe(false)
  })

  it('says when a run starts and ends, and draws its hours', () => {
    const daily = mountField('0 2 * * *')
    expect(daily.text()).toContain('Server time')
    expect(daily.get('#edition-sync-summary').text()).toMatch(/^At 02:00 AM\. No new book starts after 10:00\sAM\.$/)
    const open = daily.findAll('[data-open]').map((cell) => cell.attributes('data-open'))
    expect(open.flatMap((state, hour) => (state === 'true' ? [hour] : []))).toEqual([2, 3, 4, 5, 6, 7, 8, 9])

    const never = mountField(null)
    expect(never.get('#edition-sync-summary').text()).toBe('Only runs when you press Run queue.')
    expect(never.find('[data-testid="edition-sync-day"]').exists()).toBe(false)
  })

  it('is valid for a preset and for a five-field custom expression', async () => {
    expect(lastValid(mountField('0 2 * * *'))).toBe(true)
    expect(lastValid(mountField(null))).toBe(true)
    const custom = mountField('15 4 * * 1-5')
    expect(lastValid(custom)).toBe(true)
    await custom.setProps({ cronExpression: 'nonsense' })
    expect(lastValid(custom)).toBe(false)
  })

  it('is invalid for a run window outside 1 to 24 whole hours', async () => {
    const wrapper = mountField('0 2 * * *', 8)
    await wrapper.setProps({ runHours: 0 })
    expect(lastValid(wrapper)).toBe(false)
    const described = wrapper.get('#edition-sync-hours').attributes('aria-describedby')!
    expect(wrapper.get(`#${described}`).text()).toContain('from 1 to 24')
    await wrapper.setProps({ runHours: 2.5 })
    expect(lastValid(wrapper)).toBe(false)
    await wrapper.setProps({ runHours: Number.NaN })
    expect(lastValid(wrapper)).toBe(false)
    await wrapper.setProps({ runHours: 24 })
    expect(lastValid(wrapper)).toBe(true)
  })

  it('reports a cleared hours field as invalid rather than ignoring it', async () => {
    const wrapper = mountField('0 2 * * *', 8)
    await wrapper.get('#edition-sync-hours').setValue('')
    expect(wrapper.emitted('update:runHours')!.at(-1)![0]).toBeNaN()
  })

  /** The field with its page: what it emits comes back as its props. */
  function mountBound(cronExpression: string | null, runHours = 8) {
    const wrapper = mount(EditionSyncScheduleField, {
      props: {
        cronExpression,
        runHours,
        'onUpdate:cronExpression': (value: string | null) => void wrapper.setProps({ cronExpression: value }),
        'onUpdate:runHours': (value: number) => void wrapper.setProps({ runHours: value }),
      },
    })
    const bar = () => wrapper.get('[data-testid="edition-sync-day"] > div')
    const at = (hour: number) => ({ button: 0, clientX: hour * 10 + 5 })
    const choose = (label: string) =>
      wrapper
        .findAll('[role="radio"]')
        .find((radio) => radio.text() === label)!
        .trigger('click')
    return { wrapper, bar, at, choose }
  }

  /** jsdom has no layout, and knows no pointer for a made-up event. */
  function stubBar() {
    vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockReturnValue()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 26))
  }

  afterEach(() => vi.restoreAllMocks())

  it('changes the start time of a daily run and ignores a half-typed one', async () => {
    const { wrapper } = mountBound('0 2 * * *')
    const input = wrapper.get<HTMLInputElement>('#edition-sync-start')
    expect(input.element.value).toBe('02:00')
    await input.setValue('21:30')
    expect(wrapper.props('cronExpression')).toBe('30 21 * * *')
    expect(wrapper.get('[role="radio"][aria-checked="true"]').text()).toBe('Daily')
    await input.setValue('')
    expect(wrapper.props('cronExpression')).toBe('30 21 * * *')
    await input.trigger('blur')
    expect(input.element.value).toBe('21:30')
  })

  it('keeps the time when the preset changes, and picks the day of a weekly run', async () => {
    const { wrapper, choose } = mountBound('30 21 * * *')
    await choose('Weekly')
    expect(wrapper.props('cronExpression')).toBe('30 21 * * 0')
    await wrapper.get('select').setValue(3)
    expect(wrapper.props('cronExpression')).toBe('30 21 * * 3')
    await choose('Never')
    expect(wrapper.props('cronExpression')).toBeNull()
    await choose('Daily')
    expect(wrapper.props('cronExpression')).toBe('30 21 * * *')
  })

  it('keeps the expression when Custom is chosen or clicked again', async () => {
    const { wrapper, choose } = mountBound('30 1 * * 1-5')
    await choose('Custom')
    expect(wrapper.props('cronExpression')).toBe('30 1 * * 1-5')
    await wrapper.get('#edition-sync-start').setValue('03:00')
    expect(wrapper.props('cronExpression')).toBe('0 3 * * 1-5')
  })

  it('starts at a clicked hour with the same length', async () => {
    stubBar()
    const { wrapper, bar, at } = mountBound('0 2 * * *', 12)
    await bar().trigger('pointerdown', at(20))
    await bar().trigger('pointerup', at(20))
    await bar().trigger('pointermove', at(5))
    expect(wrapper.props()).toMatchObject({ cronExpression: '0 20 * * *', runHours: 12 })
  })

  it('draws the window with a drag in either direction', async () => {
    stubBar()
    const { wrapper, bar, at } = mountBound('0 2 * * *', 12)
    await bar().trigger('pointerdown', at(6))
    await bar().trigger('pointermove', at(9))
    expect(wrapper.props()).toMatchObject({ cronExpression: '0 6 * * *', runHours: 4 })
    await bar().trigger('pointermove', at(4))
    expect(wrapper.props()).toMatchObject({ cronExpression: '0 4 * * *', runHours: 3 })
  })
})
