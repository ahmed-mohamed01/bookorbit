import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ForkStoryGuideCard, ForkStoryGuidePayload } from '@bookorbit/types'
import { end, guideFixture, quote } from '../lib/story-guide.test-fixture'
import { buildStoryGuideView } from '../lib/story-guide-view'
import StoryGuideEntitySheet from './StoryGuideEntitySheet.vue'

let wrapper: VueWrapper | undefined

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
  vi.unstubAllGlobals()
})

const sections = Array.from({ length: 8 }, (_, s) => ({ s, title: `Chapter ${s + 1}: Part`, chars: 100, h: 'h' }))
const guide: ForkStoryGuidePayload = {
  ...guideFixture,
  sections,
  entities: [{ ...guideFixture.entities[0]!, joins: [] }, guideFixture.entities[1]!],
  chronicle: {
    ...guideFixture.chronicle!,
    entities: {
      ana: {
        about: [],
        timeline: Array.from({ length: 6 }, (_, s) => ({ note: `Event ${s + 1}.`, at: quote(s, `q${s}`), through: end(s), chapter: null })),
      },
    },
  },
}

async function openSheet(key = 'ana') {
  const view = buildStoryGuideView(guide, { s: 7, placedQuotes: [] }, 'Opening')
  wrapper = mount(StoryGuideEntitySheet, { props: { entity: view.byKey.get(key), view }, attachTo: document.body })
  await flushPromises()
}

const plusCard: ForkStoryGuideCard = {
  v: 1,
  tier: 'full',
  appearanceUnits: [end(5)],
  sections: [
    { id: 'intro', label: '', type: 'text', versions: [{ through: end(1), text: 'A captain of the gate.' }] },
    { id: 'role', label: '', type: 'text', versions: [{ through: end(1), text: 'keeps the gate' }] },
    {
      id: 'looks',
      label: 'Appearance',
      type: 'facts',
      facts: [
        ...Array.from({ length: 8 }, (_, index) => ({ from: end(index % 6), text: `Look ${index + 1}` })),
        { from: end(0), text: 'Old scar', until: end(2) },
      ],
    },
    { id: 'lately', label: 'Now', type: 'text', versions: [{ through: end(5), text: 'Guarding the gate' }] },
    { id: 'bonds', label: 'Bonds', type: 'facts', facts: [{ from: end(1), text: 'Ben: trusted friend' }] },
    {
      id: 'skills',
      label: 'Abilities',
      type: 'facts',
      facts: [
        { from: end(1), text: 'Sword: +5 parry', until: end(3) },
        { from: end(3), text: 'Sword: +20 parry' },
      ],
    },
  ],
}

function cardView(card: ForkStoryGuideCard, s = 7, extra: Partial<ForkStoryGuidePayload> = {}) {
  const [ana, ben] = guide.entities
  return buildStoryGuideView(
    {
      ...guide,
      entities: [{ ...ana!, card }, ben!],
      events: [{ id: 1, through: end(5), text: 'Ana holds the line.', who: ['ana'], weight: 3 }],
      ...extra,
    },
    { s, placedQuotes: [] },
    'Opening',
  )
}

async function openCardSheet(card = plusCard, s = 7, extra: Partial<ForkStoryGuidePayload> = {}) {
  const view = cardView(card, s, extra)
  wrapper = mount(StoryGuideEntitySheet, { props: { entity: view.byKey.get('ana'), view }, attachTo: document.body })
  await flushPromises()
}

class FakeResizeObserver {
  static all: FakeResizeObserver[] = []
  targets = new Set<Element>()
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.all.push(this)
  }
  observe(target: Element) {
    this.targets.add(target)
  }
  unobserve(target: Element) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
  }
  static resize(target: Element) {
    for (const observer of FakeResizeObserver.all) {
      if (observer.targets.has(target)) observer.callback([], observer as unknown as ResizeObserver)
    }
  }
}

function layout(element: HTMLElement, values: Partial<Record<'offsetTop' | 'offsetHeight' | 'clientHeight', number>>) {
  for (const [name, value] of Object.entries(values)) Object.defineProperty(element, name, { configurable: true, value })
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!
const rows = () =>
  [...dialog().querySelectorAll('[data-testid=story-guide-in-story-list] > div')].map((row) =>
    [...row.querySelectorAll(':scope > span:not([aria-hidden])')].map((part) => part.textContent!.trim()).join(' '),
  )
const click = async (testid: string) => {
  dialog().querySelector<HTMLButtonElement>(`[data-testid=${testid}]`)!.click()
  await flushPromises()
}

describe('StoryGuideEntitySheet', () => {
  it('shows only the newest description in the card', async () => {
    await openSheet()
    const card = dialog().querySelector<HTMLElement>('[data-testid=story-guide-what]')!
    expect(card.textContent).toContain('Who they are')
    expect(card.textContent).toContain('As of Chapter 2: Part')
    expect(card.textContent).toContain('Future profile')
    expect(card.textContent).not.toContain('A traveler')
    expect(card.textContent).not.toContain('earlier description')
    expect(dialog().querySelector('[data-testid=story-guide-profile]')).toBeNull()
  })

  it('shows a Plus card intro, role and profile sections, with Now inside the Who box', async () => {
    await openCardSheet()
    const card = dialog().querySelector<HTMLElement>('[data-testid=story-guide-what]')!
    expect(card.textContent).toContain('A captain of the gate.')
    expect(card.textContent).not.toContain('Future profile')
    expect(dialog().querySelector('[data-testid=story-guide-role]')!.textContent).toContain('Keeps the gate.')
    const profile = dialog().querySelector<HTMLElement>('[data-testid=story-guide-profile]')!
    const order = [...profile.querySelectorAll(':scope > section')].map((section) => section.getAttribute('data-testid'))
    expect(order).toEqual(['story-guide-profile-looks', 'story-guide-profile-bonds', 'story-guide-profile-skills'])
    expect(card.querySelector('[data-testid=story-guide-profile-now]')!.textContent).toContain('Guarding the gate')
    expect(profile.querySelectorAll('[data-testid=story-guide-profile-looks] li')).toHaveLength(6)
    await click('story-guide-profile-all-looks')
    expect(profile.querySelectorAll('[data-testid=story-guide-profile-looks] li')).toHaveLength(8)
    expect(profile.textContent).not.toContain('Old scar')
    expect(profile.textContent).not.toContain('No longer true')
    expect(profile.querySelectorAll('[data-testid=story-guide-profile-bonds] ul.list-disc > li')).toHaveLength(1)
    expect(profile.querySelector('[data-testid=story-guide-profile-bonds] li')!.textContent!.trim()).toBe('Ben: trusted friend')
    const ben = [...profile.querySelectorAll<HTMLButtonElement>('[data-testid=story-guide-profile-bonds] button')].find(
      (button) => button.textContent === 'Ben',
    )!
    ben.click()
    expect(wrapper!.emitted('open')).toEqual([['ben']])
    const skill = profile.querySelector<HTMLButtonElement>('[data-testid=story-guide-profile-skills] li button')!
    expect(skill.getAttribute('aria-expanded')).toBe('false')
    skill.click()
    await flushPromises()
    expect(profile.querySelector('[data-testid=story-guide-profile-detail]')!.textContent).toBe('+20 parry')
    expect(profile.textContent).not.toContain('+5')
    expect(profile.querySelector('[data-testid=story-guide-profile-fold-skills]')!.textContent!.trim()).toBe('Abilities')
  })

  it('shows carried identity first in the same plain list style as Appearance', async () => {
    const [intro, role, ...sections] = plusCard.sections
    await openCardSheet({
      ...plusCard,
      sections: [
        intro!,
        role!,
        {
          id: 'identity',
          type: 'facts',
          label: 'Identity',
          facts: [
            { text: 'Reincarnated from a human navigator', from: end(1), origin: { book: 1, chapter: 'ch. 3', at: end(0) } },
            { text: 'Ben', from: end(2) },
          ],
        },
        ...sections,
      ],
    })
    const profile = dialog().querySelector('[data-testid=story-guide-profile]')!
    const identity = profile.querySelector('[data-testid=story-guide-profile-identity]')!
    expect(profile.firstElementChild).toBe(identity)
    expect(identity.querySelector('[data-testid=story-guide-profile-fold-identity]')?.textContent?.trim()).toBe('Identity')
    expect([...identity.querySelectorAll('li')].map((item) => item.textContent?.trim())).toEqual(['Ben', 'Reincarnated from a human navigator'])
    expect(identity.querySelector('li button:not([data-testid=story-guide-fact-info]):not([data-testid=story-guide-mention])')).toBeNull()
    expect([...identity.querySelectorAll('[data-testid=story-guide-mention]')].map((link) => link.textContent)).toEqual(['Ben'])
    expect(identity.querySelectorAll('[data-testid=story-guide-fact-info]')).toHaveLength(1)
  })

  it('marks a carried fact, keeps plain facts unchanged and leaves hidden facts out', async () => {
    const origin = { book: 2, chapter: 'ch. 3', at: end(0) }
    const pastEvent = { id: 1, text: 'The gate fell.', origin }
    const [ana, ben] = guide.entities
    const card: ForkStoryGuideCard = {
      ...plusCard,
      sections: [
        plusCard.sections[0]!,
        {
          id: 'looks',
          label: 'Appearance',
          type: 'facts',
          facts: [
            { from: end(1), text: 'Rope scar', origin },
            { from: end(2), text: 'Red cloak' },
            { from: end(3), text: 'Wears armour', cause: pastEvent },
            { from: end(5), text: 'Broken sword', origin },
          ],
        },
      ],
    }
    await openCardSheet(card, 4, {
      entities: [{ ...ana!, card, lines: [{ text: 'A veteran.', through: end(0), origin }] }, ben!],
      events: [
        { id: 1, through: end(1), text: 'Ana rebuilds the gate.', who: ['ana'], weight: 3, follows: pastEvent },
        { id: 2, through: end(5), text: 'Future event.', who: ['ana'], weight: 3, follows: pastEvent },
      ],
    })
    const facts = [...dialog().querySelectorAll('[data-testid=story-guide-profile-looks] li')]
    expect(facts).toHaveLength(3)
    expect(facts.map((fact) => fact.textContent!.trim())).toEqual(['Wears armour', 'Red cloak', 'Rope scar'])
    expect(facts.map((fact) => !!fact.querySelector('[data-testid=story-guide-fact-info]'))).toEqual([true, false, true])
    expect(dialog().textContent).not.toContain('after:')
    expect(document.querySelector('[data-testid=story-guide-fact-info-box]')).toBeNull()
    facts[0]!.querySelector<HTMLButtonElement>('[data-testid=story-guide-fact-info]')!.click()
    await flushPromises()
    const box = document.querySelector('[data-testid=story-guide-fact-info-box]')!
    expect([...box.querySelectorAll('p')].map((line) => line.textContent)).toEqual(['Caused by', 'The gate fell.', 'Book 2, chapter 3'])
    const intro = dialog().querySelector('[data-testid=story-guide-what] p')!
    expect(intro.textContent!.replace(/\s+/g, ' ').trim()).toBe('A veteran. A captain of the gate.')
    intro.querySelector<HTMLButtonElement>('[data-testid=story-guide-fact-info]')!.click()
    await flushPromises()
    const boxes = [...document.querySelectorAll('[data-testid=story-guide-fact-info-box]')]
    expect(boxes.map((box) => [...box.querySelectorAll('p')].map((line) => line.textContent))).toContainEqual([
      'First mentioned',
      'Book 2, chapter 3',
    ])
    expect(rows()).toContain('Ana rebuilds the gate. follows: The gate fell. (Book 2)')
    expect(dialog().textContent).not.toContain('Future event.')
  })

  it('links other entries named in the description and opens them', async () => {
    const [, role, ...rest] = plusCard.sections
    await openCardSheet({
      ...plusCard,
      sections: [
        { id: 'intro', label: '', type: 'text', versions: [{ through: end(1), text: 'Ana guards the gate with Ben, and Ben trusts her.' }] },
        role!,
        ...rest,
      ],
    })
    const links = [...dialog().querySelectorAll<HTMLButtonElement>('[data-testid=story-guide-what] p [data-testid=story-guide-mention]')]
    expect(links.map((link) => link.textContent)).toEqual(['Ben'])
    links[0]!.click()
    expect(wrapper!.emitted('open')).toEqual([['ben']])
  })

  it('folds a long list of other names and opens it on request', async () => {
    const [ana, ben] = guide.entities
    const names = ['Ana', ...Array.from({ length: 7 }, (_, index) => `Name ${index + 1}`)].map((text) => ({ text, at: end(0) }))
    const view = buildStoryGuideView({ ...guide, entities: [{ ...ana!, names }, ben!] }, { s: 7, placedQuotes: [] }, 'Opening')
    wrapper = mount(StoryGuideEntitySheet, { props: { entity: view.byKey.get('ana'), view }, attachTo: document.body })
    await flushPromises()
    const shown = () => dialog().textContent!.match(/Name \d/g)
    expect(shown()).toEqual(['Name 1', 'Name 2', 'Name 3', 'Name 4'])
    expect(dialog().querySelector('[data-testid=story-guide-more-names]')!.textContent!.trim()).toBe('+3 more')
    await click('story-guide-more-names')
    expect(shown()).toHaveLength(7)
    expect(dialog().querySelector('[data-testid=story-guide-more-names]')!.textContent!.trim()).toBe('Show fewer')
  })

  it('falls back to the newest description when the card has no intro', async () => {
    const [, , looks] = plusCard.sections
    await openCardSheet({ ...plusCard, sections: [looks!] }, 7, { mode: 'nonfiction' })
    const card = dialog().querySelector<HTMLElement>('[data-testid=story-guide-what]')!
    expect(card.textContent).toContain('Future profile')
    expect(card.textContent).not.toContain('Nothing written about them yet')
  })

  it('shows no description once the only intro has ended, rather than an older profile', async () => {
    const [, , looks] = plusCard.sections
    const intro = {
      id: 'intro' as const,
      label: '',
      type: 'text' as const,
      versions: [{ through: end(1), text: 'A captain of the gate.', until: end(3) }],
    }
    await openCardSheet({ ...plusCard, sections: [intro, looks!] }, 7, { mode: 'nonfiction' })
    const card = dialog().querySelector<HTMLElement>('[data-testid=story-guide-what]')!
    expect(card.textContent).toContain('Nothing written about them yet')
    expect(card.textContent).not.toContain('Future profile')
    expect(card.textContent).not.toContain('A captain of the gate.')
  })

  it('keeps an opened ability open on its own fact when a newer one arrives above it', async () => {
    const card: ForkStoryGuideCard = {
      v: 1,
      tier: 'full',
      sections: [
        {
          id: 'skills',
          label: 'Abilities',
          type: 'facts',
          facts: [
            { from: end(1), text: 'Sword: parry' },
            { from: end(5), text: 'Shield: block' },
          ],
        },
      ],
    }
    await openCardSheet(card, 4)
    const skill = (name: string) =>
      [...dialog().querySelectorAll<HTMLButtonElement>('[data-testid=story-guide-profile-skills] li button')].find(
        (button) => button.textContent!.trim() === name,
      )!
    skill('Sword').click()
    await flushPromises()
    const later = cardView(card, 7)
    await wrapper!.setProps({ entity: later.byKey.get('ana'), view: later })
    await flushPromises()
    expect(skill('Shield').getAttribute('aria-expanded')).toBe('false')
    expect(skill('Sword').getAttribute('aria-expanded')).toBe('true')
    const details = [...dialog().querySelectorAll('[data-testid=story-guide-profile-detail]')].map((detail) => detail.textContent)
    expect(details).toEqual(['parry'])
  })

  it('re-measures the Timeline when the profile card changes size', async () => {
    FakeResizeObserver.all = []
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const many = Array.from({ length: 50 }, (_, s) => ({ note: `Event ${s + 1}.`, at: quote(s % 6, `q${s}`), through: end(s % 6), chapter: null }))
    await openCardSheet(plusCard, 7, { chronicle: { ...guide.chronicle!, entities: { ana: { about: [], timeline: many } } } })
    const list = dialog().querySelector<HTMLElement>('[data-testid=story-guide-in-story-list]')!
    const clip = list.parentElement!
    const scroller = dialog().querySelector<HTMLElement>('[data-testid=story-guide-what]')!.parentElement!
    layout(scroller, { offsetTop: 0, clientHeight: 1000 })
    layout(clip, { offsetTop: 300 })
    layout(list, { offsetHeight: 2000 })
    FakeResizeObserver.resize(scroller)
    await flushPromises()
    expect(clip.style.maxHeight).toBe('628px')
    await click('story-guide-profile-fold-looks')
    layout(clip, { offsetTop: 200 })
    FakeResizeObserver.resize(dialog().querySelector('[data-testid=story-guide-profile]')!)
    await flushPromises()
    expect(clip.style.maxHeight).toBe('728px')
  })

  it('remembers a folded section across entries', async () => {
    await openCardSheet()
    const fold = () => dialog().querySelector<HTMLButtonElement>('[data-testid=story-guide-profile-fold-skills]')!
    expect(fold().getAttribute('aria-expanded')).toBe('true')
    await click('story-guide-profile-fold-skills')
    expect(fold().getAttribute('aria-expanded')).toBe('false')
    expect(dialog().querySelector('#story-guide-profile-body-skills')).toBeNull()
    wrapper!.unmount()
    await openCardSheet()
    expect(fold().getAttribute('aria-expanded')).toBe('false')
    await click('story-guide-profile-fold-skills')
    expect(dialog().querySelector('#story-guide-profile-body-skills')).not.toBeNull()
  })

  it('runs the Timeline from the first note to the reader', async () => {
    await openSheet()
    expect(rows()).toEqual([
      'Chapter 1: Part Event 1.',
      'Chapter 2: Part Event 2.',
      'Chapter 3: Part Event 3.',
      'Chapter 4: Part Event 4.',
      'Chapter 5: Part Event 5.',
      'Chapter 6: Part Event 6.',
    ])
    expect(dialog().querySelector('[data-testid=story-guide-in-story-here]')!.textContent).toContain('You are here, Chapter 8: Part')
    expect(dialog().querySelector('[data-testid=story-guide-display-all]')).toBeNull()
  })

  it('offers one Display all node when the list is cut off, and shows everything after it', async () => {
    const many = Array.from({ length: 50 }, (_, s) => ({ note: `Event ${s + 1}.`, at: quote(s % 6, `q${s}`), through: end(s % 6), chapter: null }))
    const view = buildStoryGuideView(
      { ...guide, chronicle: { ...guide.chronicle!, entities: { ana: { about: [], timeline: many } } } },
      { s: 7, placedQuotes: [] },
      'Opening',
    )
    wrapper = mount(StoryGuideEntitySheet, { props: { entity: view.byKey.get('ana'), view }, attachTo: document.body })
    await flushPromises()
    expect(dialog().querySelector('[data-testid=story-guide-display-all]')!.textContent).toContain('Display all 50 events')
    expect(dialog().querySelector('[data-testid=story-guide-in-story-here]')).toBeNull()
    await click('story-guide-display-all')
    expect(dialog().querySelectorAll('[data-testid=story-guide-in-story-list] > div')).toHaveLength(50)
    expect(dialog().querySelector('[data-testid=story-guide-display-all]')).toBeNull()
    expect(dialog().querySelector('[data-testid=story-guide-in-story-here]')).not.toBeNull()
  })

  it('flips the order and searches every note', async () => {
    await openSheet()
    await click('story-guide-note-order')
    expect(rows()[0]).toBe('Chapter 6: Part Event 6.')
    await click('story-guide-note-search')
    const input = dialog().querySelector<HTMLInputElement>('input[type=search]')!
    expect(document.activeElement).toBe(input)
    input.value = 'event 1'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(rows()).toEqual(['Chapter 1: Part Event 1.'])
    input.value = 'nothing like it'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(dialog().textContent).toContain('Nothing matches.')
    await click('story-guide-note-search')
    expect(rows()).toHaveLength(6)
  })

  it('puts ties on their own tab', async () => {
    await openSheet()
    expect(dialog().querySelector('[data-testid=story-guide-ties]')!.hasAttribute('hidden')).toBe(true)
    dialog()
      .querySelector<HTMLElement>('[data-testid=story-guide-tab-ties]')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await flushPromises()
    expect(dialog().querySelector('[data-testid=story-guide-ties]')!.hasAttribute('hidden')).toBe(false)
    expect(dialog().querySelector('[data-testid=story-guide-in-story]')!.hasAttribute('hidden')).toBe(true)
  })

  it('calls a non-person entry What it is and leaves out In the story without notes', async () => {
    await openSheet('ben')
    expect(dialog().querySelector('[data-testid=story-guide-what]')!.textContent).toContain('Who they are')
    wrapper?.unmount()
    const view = buildStoryGuideView(guide, { s: 7, placedQuotes: [] }, 'Opening')
    wrapper = mount(StoryGuideEntitySheet, { props: { entity: { ...view.byKey.get('ben')!, kind: 'object' }, view }, attachTo: document.body })
    await flushPromises()
    expect(dialog().querySelector('[data-testid=story-guide-what]')!.textContent).toContain('What it is')
    expect(dialog().querySelector('[data-testid=story-guide-in-story]')).toBeNull()
  })
})
