import { describe, expect, it } from 'vitest'
import type { ForkStoryGuideCard, ForkStoryGuideCardSection, ForkStoryGuideEvent } from '@bookorbit/types'
import { end, quote } from './story-guide.test-fixture'
import { openingText, profileCard, shownFacts, SHOWN_FACTS, splitName, type ProfileCardSource } from './story-guide-card'
import { anchorVisibility } from './story-guide-view'

const at = (s: number) => anchorVisibility({ s, placedQuotes: [] })
const noLinks = () => null
const facts = (
  id: ForkStoryGuideCardSection['id'],
  label: string,
  list: NonNullable<ForkStoryGuideCardSection['facts']>,
): ForkStoryGuideCardSection => ({
  id,
  label,
  type: 'facts',
  facts: list,
})
const text = (
  id: ForkStoryGuideCardSection['id'],
  label: string,
  versions: NonNullable<ForkStoryGuideCardSection['versions']>,
): ForkStoryGuideCardSection => ({
  id,
  label,
  type: 'text',
  versions,
})
const source = (card: Partial<ForkStoryGuideCard>, extra: Partial<ProfileCardSource> = {}): ProfileCardSource => ({
  keys: ['ana'],
  card: { v: 1, tier: 'full', sections: [], ...card },
  lines: [],
  joinLine: false,
  ...extra,
})
const event = (id: number, s: number, extra: Partial<ForkStoryGuideEvent> = {}): ForkStoryGuideEvent => ({
  id,
  through: end(s),
  text: `Event ${id}`,
  who: ['ana'],
  weight: 2,
  ...extra,
})

describe('profileCard', () => {
  it('shows only the newest visible intro version and falls back to the earlier one once its until is reached', () => {
    const card = source({
      sections: [
        text('intro', '', [
          { through: end(0), text: 'First intro' },
          { through: end(2), text: 'Second intro', until: end(4) },
          { through: end(5), text: 'Future intro' },
        ]),
      ],
    })
    expect(profileCard(card, [], at(1), noLinks)?.intro).toEqual({ text: 'First intro.', s: 0 })
    expect(profileCard(card, [], at(3), noLinks)?.intro).toEqual({ text: 'Second intro.', s: 2 })
    expect(profileCard(card, [], at(5), noLinks)?.intro).toEqual({ text: 'First intro.', s: 0 })
    expect(profileCard(card, [], at(6), noLinks)?.intro).toEqual({ text: 'Future intro.', s: 5 })
  })

  it('drops a role once its until is reached', () => {
    const card = source({
      sections: [
        text('role', '', [
          { through: end(0), text: 'First role' },
          { through: end(1), text: 'Second role', until: end(2) },
        ]),
      ],
    })
    expect(profileCard(card, [], at(2), noLinks)?.role).toBe('Second role.')
    expect(profileCard(card, [], at(3), noLinks)).toBeNull()
  })

  it('opens full characters with their newest visible line', () => {
    const card = source(
      { sections: [text('intro', '', [{ through: end(1), text: 'Intro.' }])] },
      {
        joinLine: true,
        lines: [
          { through: end(0), text: 'Line one.' },
          { through: end(2), text: 'Line two.' },
        ],
      },
    )
    expect(profileCard(card, [], at(2), noLinks)?.intro).toEqual({ text: 'Line one. Intro.', s: 1 })
    expect(profileCard(card, [], at(3), noLinks)?.intro).toEqual({ text: 'Line two. Intro.', s: 2 })
  })

  it('opens with the visible identity and ordered points, and cuts each point’s evidence', () => {
    const card = source(
      {
        sections: [
          text('intro', '', [
            { through: end(0), text: 'An older opening.' },
            {
              through: end(1),
              text: 'Ben relies on Ana. Ana guards the lock.',
              points: [
                {
                  text: 'Ben relies on Ana.',
                  evidence: [
                    { text: 'Ben handed Ana the key.', through: end(0) },
                    { text: 'Ben asked Ana to lead.', through: end(2) },
                  ],
                },
                { text: 'Ana guards the lock.', evidence: [{ text: 'Ana stayed at her post.', through: end(2) }] },
              ],
            },
          ]),
        ],
      },
      {
        joinLine: true,
        lines: [
          { through: end(1), text: 'Ana is a locksmith.', origin: { book: 1, chapter: 'The Crossing', at: end(8) } },
          { through: end(3), text: 'Ana runs the lock.' },
        ],
      },
    )

    expect(profileCard(card, [], at(1), noLinks)?.intro).toEqual({ text: 'An older opening.', s: 0 })
    const intro = profileCard(card, [], at(2), noLinks, 2, () => 'The Flood')!.intro!
    expect(intro.text).toBe('Ana is a locksmith.')
    expect(intro.lead?.info.first?.label).toBe('Book 1, The Crossing')
    expect(intro.points).toEqual([
      {
        text: 'Ben relies on Ana.',
        info: {
          fact: 'Ben relies on Ana.',
          evidence: [{ text: 'Ben handed Ana the key.', where: { label: 'The Flood', through: end(0) } }],
        },
      },
    ])
    expect(openingText(intro)).toBe('Ana is a locksmith. Ben relies on Ana.')
    expect(profileCard(card, [], at(4), noLinks)?.intro?.text).toBe('Ana runs the lock.')
    const withoutLine = profileCard({ ...card, lines: [] }, [], at(2), noLinks)!.intro!
    expect(withoutLine.text).toBe('')
    expect(openingText(withoutLine)).toBe('Ben relies on Ana.')
  })

  it('describes an entry without an intro by its newest line instead of the composed profile', () => {
    const card = source(
      { sections: [text('inStory', 'In the story', [{ through: end(1), text: 'Beyn senses it.' }])] },
      { lines: [{ through: end(1), text: 'game-like power granting status and menus' }] },
    )
    expect(profileCard(card, [], at(2), noLinks)?.intro).toEqual({ text: 'Game-like power granting status and menus.', s: 1 })
  })

  it('hides facts before their from anchor and drops them at until', () => {
    const card = source({
      sections: [
        facts('looks', 'Appearance', [
          { from: end(0), text: 'Tall' },
          { from: end(1), text: 'Scarred cheek', until: end(3) },
          { from: quote(2, 'later'), text: 'Unplaced quote' },
          { from: end(5), text: 'Future fact' },
        ]),
      ],
    })
    const looks = (s: number) => profileCard(card, [], at(s), noLinks)!.sections[0]!
    expect(looks(2).facts.map(({ detail }) => detail)).toEqual(['Scarred cheek', 'Tall'])
    expect(looks(4).facts.map(({ detail }) => detail)).toEqual(['Unplaced quote', 'Tall'])
    expect(profileCard(card, [], anchorVisibility({ s: 2, placedQuotes: ['later'] }), noLinks)!.sections[0]!.facts).toHaveLength(3)
  })

  it('drops ended facts and keys each fact by its text and from anchor', () => {
    const card = source({
      sections: [
        facts('skills', 'Abilities', [
          { from: end(0), text: 'Sword: parry', until: end(2) },
          { from: end(1), text: 'Flight: short hops' },
          { from: end(3), text: 'Shield: block' },
        ]),
      ],
    })
    const skills = (s: number) => profileCard(card, [], at(s), noLinks)!.sections[0]!
    expect(skills(2).style).toBe('status')
    expect(skills(2).facts.map(({ name }) => name)).toEqual(['Flight', 'Sword'])
    expect(skills(3).facts.map(({ name }) => name)).toEqual(['Flight'])
    const later = skills(4).facts
    expect(later.map(({ name }) => name)).toEqual(['Shield', 'Flight'])
    expect(later[1]).toEqual({
      key: JSON.stringify(['Flight: short hops', end(1)]),
      name: 'Flight',
      detail: 'short hops',
      stage: null,
      link: null,
    })
    expect(later[1]!.key).toBe(skills(2).facts[0]!.key)
  })

  it('keeps earlier facts in place with the visible stage label of their strand', () => {
    const card = source({
      stages: [
        { strand: 'B', from: end(1), text: 'As a child' },
        { strand: 'B', from: end(4), text: 'Before the war' },
      ],
      sections: [
        facts('nature', 'Personality', [
          { from: end(3), text: 'Brave' },
          { from: end(2), text: 'Shy', earlier: true, strand: 'B' },
          { from: end(0), text: 'Curious', earlier: true, strand: 'C' },
        ]),
      ],
    })
    const nature = (s: number) => profileCard(card, [], at(s), noLinks)!.sections[0]!.facts.map(({ detail, stage }) => [detail, stage])
    expect(nature(4)).toEqual([
      ['Brave', null],
      ['Shy', 'As a child'],
      ['Curious', null],
    ])
    expect(nature(5)[1]).toEqual(['Shy', 'Before the war'])
  })

  it('links bond names to entries and lists rows newest first', () => {
    const card = source({
      sections: [
        facts('bonds', 'Bonds', [
          { from: end(0), text: 'Ben: old friend' },
          { from: end(2), text: 'Cara: rival' },
          { from: end(1), text: 'Dan' },
        ]),
      ],
    })
    const linkOf = (name: string) => (name === 'Ben' || name === 'Dan' ? name.toLowerCase() : null)
    const bonds = profileCard(card, [], at(3), linkOf)!.sections[0]!
    expect(bonds.style).toBe('rows')
    expect(bonds.facts.map(({ name, detail, link }) => [name, detail, link])).toEqual([
      ['Cara', 'rival', null],
      [null, 'Dan', 'dan'],
      ['Ben', 'old friend', 'ben'],
    ])
  })

  it('shows only intro and role on a brief card', () => {
    const card = source({
      tier: 'brief',
      appearanceUnits: [end(0)],
      sections: [
        text('intro', '', [{ through: end(0), text: 'Brief intro' }]),
        text('role', '', [{ through: end(0), text: 'guards the gate' }]),
        text('lately', 'Now', [{ through: end(0), text: 'Waiting' }]),
        facts('looks', 'Appearance', [{ from: end(0), text: 'Tall' }]),
      ],
    })
    expect(profileCard(card, [event(1, 0)], at(1), noLinks)).toEqual({
      intro: { text: 'Brief intro.', s: 0 },
      hasIntro: true,
      role: 'Guards the gate.',
      sections: [],
      now: null,
      texts: [],
    })
  })

  it('lists up to three newest Now events from the last four appearance units in story order', () => {
    const card = source({
      appearanceUnits: [end(5), end(0), end(1), end(2), end(3), end(4)],
      sections: [text('lately', 'Now', [{ through: end(5), text: 'Resting' }])],
    })
    const events = [
      event(1, 0),
      event(2, 2),
      event(3, 3),
      event(4, 4),
      event(5, 5),
      event(6, 5, { who: ['ben'] }),
      event(7, 4, { earlier: true }),
      event(8, 3, { replaces: 3 }),
      event(9, 6),
    ]
    const now = profileCard(card, events, at(6), noLinks)!.now!
    expect(now.text).toBe('Resting.')
    expect(now.s).toBe(5)
    expect(now.events.map(({ id }) => id)).toEqual([8, 4, 5])
    expect(now.more).toBe(1)
  })

  it('keeps an expired Now out and still shows its recent events', () => {
    const card = source({
      appearanceUnits: [end(1)],
      sections: [text('lately', 'Now', [{ through: end(0), text: 'Stale', until: end(1) }])],
    })
    expect(profileCard(card, [event(1, 1)], at(2), noLinks)!.now).toEqual({ text: null, s: 1, events: [{ id: 1, text: 'Event 1' }], more: 0 })
  })

  it('keeps other text sections after Now', () => {
    const card = source({ sections: [text('inStory', 'In the story', [{ through: end(0), text: 'Shows up' }])] })
    expect(profileCard(card, [], at(1), noLinks)!.texts).toEqual([{ id: 'inStory', label: 'In the story', text: 'Shows up.', s: 0 }])
  })
})

describe('profile card helpers', () => {
  it('splits a name only at an early colon', () => {
    expect(splitName('Ben: friend')).toEqual({ name: 'Ben', detail: 'friend' })
    expect(splitName('No name here')).toEqual({ name: null, detail: 'No name here' })
    expect(splitName(`${'x'.repeat(70)}: late colon`).name).toBeNull()
  })

  it('shows six facts until asked for all', () => {
    const list = Array.from({ length: SHOWN_FACTS + 2 }, (_, index) => index)
    expect(shownFacts(list, false)).toHaveLength(SHOWN_FACTS)
    expect(shownFacts(list, true)).toHaveLength(SHOWN_FACTS + 2)
    expect(shownFacts(list.slice(0, SHOWN_FACTS), false)).toHaveLength(SHOWN_FACTS)
  })
})

it('counts only reinforcement marks visible at the reader’s cut', () => {
  const mark = (book: number, s: number) => ({ book, chapter: `ch. ${s}`, at: end(s) })
  const scar = {
    text: 'Rope scar',
    from: end(0),
    origin: mark(1, 0),
    seen: { first: mark(1, 0), latest: [mark(2, 12)], count: 1, current: [mark(3, 2), mark(3, 7), mark(3, 8)] },
  }
  const card = source({ sections: [facts('looks', 'Appearance', [scar])] })
  const info = (cut: number) => profileCard(card, [], at(cut), noLinks)!.sections[0]!.facts[0]!.info
  const displayed = (cut: number) => {
    const shown = info(cut)
    return { first: shown?.first?.label, again: shown?.again?.map(({ label }) => label) }
  }
  expect(displayed(2)).toEqual({ first: 'Book 1, chapter 0', again: ['Book 2, chapter 12'] })
  expect(info(2)?.first?.origin).toEqual(mark(1, 0))
  expect(displayed(3)?.again).toEqual(['Book 2, chapter 12', 'Book 3, chapter 2'])
  expect(displayed(8)?.again).toEqual(['Book 2, chapter 12', 'Book 3, chapter 2', 'Book 3, chapter 7'])
  expect(displayed(9)?.again).toEqual(['Book 2, chapter 12', 'Book 3, chapter 7', 'Book 3, chapter 8', 'and 1 more'])
})

it('cuts legacy mixed reinforcement summaries without using their unanchored count', () => {
  const first = { book: 1, chapter: 'ch. 1', at: end(0) }
  const prior = { book: 2, chapter: 'ch. 1', at: end(12) }
  const future = { book: 3, chapter: 'ch. 8', at: end(7) }
  const scar = { text: 'Rope scar', from: end(0), origin: first, seen: { first, latest: [prior, future], count: 5 } }
  const card = source({ sections: [facts('looks', 'Appearance', [scar])] })
  const info = profileCard(card, [], at(2), noLinks, 3)!.sections[0]!.facts[0]!.info
  expect(info?.first?.label).toBe('Book 1, chapter 1')
  expect(info?.again?.map(({ label }) => label)).toEqual(['Book 2, chapter 1'])
})
