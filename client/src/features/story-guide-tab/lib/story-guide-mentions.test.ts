import { describe, expect, it } from 'vitest'
import { mentionMatcher } from './story-guide-mentions'

const entry = (key: string, name: string, ...aliases: string[]) => ({ key, name, aliases: aliases.map((name) => ({ name })) })
const match = mentionMatcher([
  entry('locke', 'Locke Lamora', 'Locke', 'Lamora'),
  entry('gang', 'The Gentleman Bastards', 'Gentleman Bastards'),
  entry('jean', 'Jean'),
  entry('gate', 'Gate'),
  entry('x', 'X'),
])
const keys = (text: string) => match(text).flatMap(({ key }) => (key ? [key] : []))

describe('mentionMatcher', () => {
  it('links the longest name once per text and leaves the rest plain', () => {
    expect(match('Locke Lamora leads the Gentleman Bastards; Locke trusts Jean.')).toEqual([
      { text: 'Locke Lamora', key: 'locke' },
      { text: ' leads ' },
      { text: 'the Gentleman Bastards', key: 'gang' },
      { text: '; Locke trusts ' },
      { text: 'Jean', key: 'jean' },
      { text: '.' },
    ])
  })

  it('matches names case for case, so a name like a common word never links ordinary prose', () => {
    expect(keys('She rebuilds the gate at the Gate.')).toEqual(['gate'])
    expect(keys('THE GENTLEMAN BASTARDS and jean')).toEqual([])
    expect(match('Jeanne and Jean-Claude')).toEqual([{ text: 'Jeanne and ' }, { text: 'Jean', key: 'jean' }, { text: '-Claude' }])
  })

  it('leaves a name two entries share plain, and keeps a shorter name inside it from linking', () => {
    const shared = mentionMatcher([entry('a', 'Saint Jean'), entry('b', 'Brother', 'Saint Jean'), entry('jean', 'Jean')])
    expect(shared('Saint Jean prays.')).toEqual([{ text: 'Saint Jean prays.' }])
    expect(shared('Jean prays.').map(({ key }) => key)).toEqual(['jean', undefined])
  })

  it('skips the entry the text belongs to, names linked earlier and names too short to mean anything', () => {
    expect(match('Locke and X met Jean.', 'locke')).toEqual([{ text: 'Locke and X met ' }, { text: 'Jean', key: 'jean' }, { text: '.' }])
    expect(match('Jean waits.', undefined, ['jean'])).toEqual([{ text: 'Jean waits.' }])
    expect(mentionMatcher([])('Anything')).toEqual([{ text: 'Anything' }])
  })
})
