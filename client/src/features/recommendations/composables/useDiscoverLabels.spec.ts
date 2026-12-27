import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'
import type { DiscoverItem } from '@bookorbit/types'
import { pick } from '../__tests__/fixtures'
import { useDiscoverLabels, type CardRow } from './useDiscoverLabels'

const clubRow: CardRow = { kind: 'list', title: 'December book club picks', source: 'book_clubs' }
const clubPick = pick('club', { reason: { kind: 'list', listTitle: 'Sword & Laser pick', otherListCount: 0 } })
const comparedPick = pick('club', {
  reason: clubPick.reason,
  signals: [{ kind: 'comparison', by: 'critic', seedTitle: 'Dune' }],
})

function renderReason(book: DiscoverItem, row: CardRow): string {
  const wrapper = mount(
    defineComponent({
      setup() {
        const { cardReason } = useDiscoverLabels()
        return () => cardReason(book, row)
      },
    }),
  )
  const text = wrapper.text()
  wrapper.unmount()
  return text
}

describe('cardReason', () => {
  it('puts the club pick ahead of the comparison signal', () => {
    expect(renderReason(comparedPick, clubRow)).toBe('Sword & Laser pick · Critics compare it to Dune')
  })

  it('shows just the club pick when there is no other reason', () => {
    expect(renderReason(clubPick, clubRow)).toBe('Sword & Laser pick')
  })

  it('includes the other-list count in the club line', () => {
    const book = { ...comparedPick, reason: { kind: 'list', listTitle: 'Sword & Laser pick', otherListCount: 2 } } satisfies DiscoverItem
    expect(renderReason(book, clubRow)).toBe('Sword & Laser pick +2 other lists · Critics compare it to Dune')
  })

  it('keeps the comparison alone for another list source', () => {
    expect(renderReason(comparedPick, { ...clubRow, source: 'npr' })).toBe('Critics compare it to Dune')
  })
})
