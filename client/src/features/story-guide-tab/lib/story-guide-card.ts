import type {
  ForkStoryGuideCard,
  ForkStoryGuideCardSection,
  ForkStoryGuideEvent,
  ForkStoryGuidePoint,
  StoryGuideAnchor,
  StoryGuideLine,
} from '@bookorbit/types'
import { asSentence } from './as-sentence'
import { evidenceInfo, factInfo, followsLine, type FactInfo } from './story-guide-series'

type Visible = (anchor: StoryGuideAnchor) => boolean

export interface ProfileFact {
  /** Stable across cuts, so per-fact UI state stays on its fact when newer facts arrive. */
  key: string
  /** The text before the colon, when the fact names something (an ability, a person). */
  name: string | null
  detail: string
  stage: string | null
  link: string | null
  info?: FactInfo
}

export type ProfileSectionStyle = 'list' | 'rows' | 'status'

export interface ProfileSection {
  id: ForkStoryGuideCardSection['id']
  label: string
  style: ProfileSectionStyle
  facts: ProfileFact[]
}

export interface ProfileText extends ProfileLine {
  id: ForkStoryGuideCardSection['id']
  label: string
}

export interface ProfileLine {
  text: string
  s: number
  /** Where the line was read, shown as an info tip. */
  info?: FactInfo
}

export interface ProfileNow {
  text: string | null
  s: number
  info?: FactInfo
  events: { id: number; text: string; follows?: string }[]
  /** Matching recent events left for the timeline. */
  more: number
}

interface OpeningPart {
  text: string
  info?: FactInfo
}

export interface ProfileIntro extends ProfileLine {
  lead?: { text: string; info: FactInfo }
  points?: OpeningPart[]
}

export interface ProfileCard {
  intro: ProfileIntro | null
  /** With an intro section, an ended intro leaves no description rather than the entry's older profile. */
  hasIntro: boolean
  role: string | null
  roleInfo?: FactInfo
  sections: ProfileSection[]
  now: ProfileNow | null
  texts: ProfileText[]
}

export interface ProfileCardSource {
  /** The entity's key and the keys of the joins merged into it at the cut. */
  keys: string[]
  card: ForkStoryGuideCard
  lines: StoryGuideLine[]
  /** Full fiction characters open with their newest identity line before the intro. */
  joinLine: boolean
}

export const SHOWN_FACTS = 6
const NOW_UNITS = 4
const NOW_EVENTS = 3
/** A colon this far in ends the name of a named fact; later colons sit inside the sentence. */
const NAME_LIMIT = 60
const LIST_SECTIONS = new Set<string>(['identity', 'looks', 'nature'])

export function compareAnchors(a: StoryGuideAnchor, b: StoryGuideAnchor): number {
  if (a.s !== b.s) return a.s - b.s
  if ('o' in a && 'o' in b) return a.o - b.o
  return Number('end' in a) - Number('end' in b)
}

function sameAnchor(a: StoryGuideAnchor, b: StoryGuideAnchor) {
  if ('q' in a && 'q' in b) return a.s === b.s && a.o === b.o && a.q === b.q
  return 'end' in a && 'end' in b && a.s === b.s
}

export function splitName(text: string) {
  const colon = text.indexOf(':')
  if (colon <= 0 || colon > NAME_LIMIT) return { name: null, detail: text.trim() }
  return { name: text.slice(0, colon).trim(), detail: text.slice(colon + 1).trim() }
}

export function shownFacts<T>(facts: T[], all: boolean) {
  return all || facts.length <= SHOWN_FACTS ? facts : facts.slice(0, SHOWN_FACTS)
}

function newest<T extends { through: StoryGuideAnchor }>(items: T[] | undefined, visible: Visible) {
  let found: T | undefined
  for (const item of items ?? []) if (visible(item.through) && (!found || compareAnchors(item.through, found.through) >= 0)) found = item
  return found
}

export function profileLine({ text, through, origin }: StoryGuideLine): ProfileLine {
  return { text: asSentence(text), s: through.s, ...(origin && { info: factInfo({ origin }) }) }
}

export function openingParts({ lead, text, info, points }: ProfileIntro): OpeningPart[] {
  return [...(lead ? [lead] : []), ...(text && !(lead && points) ? [{ text, info }] : []), ...(points ?? [])]
}

export function openingText(intro: ProfileIntro): string {
  return openingParts(intro)
    .map(({ text }) => text)
    .join(' ')
}

/** With fallBack, an ended version gives way to the newest earlier one still open. */
function newestTextVersion(versions: ForkStoryGuideCardSection['versions'], visible: Visible, fallBack = false) {
  const open = (version: NonNullable<typeof versions>[number]) => !version.until || !visible(version.until)
  const version = newest(fallBack ? versions?.filter(open) : versions, visible)
  return version && open(version) ? version : null
}

function newestText(versions: ForkStoryGuideCardSection['versions'], visible: Visible) {
  const version = newestTextVersion(versions, visible)
  return version ? profileLine(version) : null
}

function openingIntro(
  version: StoryGuideLine & { points?: ForkStoryGuidePoint[] },
  visible: Visible,
  chapterTitle?: (s: number) => string,
): ProfileIntro | null {
  if (!version.points?.length) return profileLine(version)
  const points = version.points.flatMap((point) => {
    const info = evidenceInfo(point, visible, chapterTitle)
    return info ? [{ text: point.text, info }] : []
  })
  return points.length ? { text: '', s: version.through.s, points } : null
}

function sectionStyle(section: ForkStoryGuideCardSection): ProfileSectionStyle {
  if (section.id === 'skills') return 'status'
  return LIST_SECTIONS.has(section.id) ? 'list' : 'rows'
}

function stageLabel(card: ForkStoryGuideCard, strand: string | undefined, visible: Visible) {
  if (strand === undefined) return null
  const stages = (card.stages ?? []).filter((stage) => stage.strand === strand).map(({ from, text }) => ({ through: from, text }))
  return newest(stages, visible)?.text ?? null
}

function factsOf(
  section: ForkStoryGuideCardSection,
  card: ForkStoryGuideCard,
  visible: Visible,
  linkOf: (name: string) => string | null,
  position?: number,
) {
  const style = sectionStyle(section)
  return (section.facts ?? [])
    .filter((fact) => visible(fact.from) && !(fact.until && visible(fact.until)))
    .sort((a, b) => compareAnchors(b.from, a.from))
    .map((fact): ProfileFact => {
      const { name, detail } = splitName(fact.text)
      const linkName = name ?? (style === 'rows' ? detail : null)
      return {
        key: JSON.stringify([fact.text, fact.from]),
        name,
        detail,
        stage: fact.earlier ? stageLabel(card, fact.strand, visible) : null,
        link: linkName ? linkOf(linkName) : null,
        info: factInfo(fact, visible, position),
      }
    })
}

export function visibleCardEvents(events: ForkStoryGuideEvent[], visible: Visible) {
  const shown = events.filter((event) => visible(event.through))
  const replaced = new Set(shown.flatMap((event) => (event.replaces === undefined ? [] : [event.replaces])))
  return shown.filter((event) => !replaced.has(event.id))
}

function nowEvents(source: ProfileCardSource, events: ForkStoryGuideEvent[], visible: Visible) {
  const units = (source.card.appearanceUnits ?? []).filter(visible).sort(compareAnchors).slice(-NOW_UNITS)
  if (!units.length) return { events: [], more: 0, s: null }
  const keys = new Set(source.keys)
  const matches = visibleCardEvents(events, visible)
    .filter((event) => !event.earlier && event.who.some((key) => keys.has(key)) && units.some((unit) => sameAnchor(unit, event.through)))
    .sort((a, b) => compareAnchors(b.through, a.through) || b.id - a.id)
  const picked = matches.slice(0, NOW_EVENTS).sort((a, b) => compareAnchors(a.through, b.through) || a.id - b.id)
  return {
    events: picked.map(({ id, text, follows }) => ({ id, text, ...(follows && { follows: followsLine(follows) }) })),
    more: matches.length - picked.length,
    s: picked.at(-1)?.through.s ?? null,
  }
}

/** The card cut at the reader's spot: the opening and role, the fact sections, Now, then any other texts. */
export function profileCard(
  source: ProfileCardSource,
  events: ForkStoryGuideEvent[],
  visible: Visible,
  linkOf: (name: string) => string | null,
  position?: number,
  chapterTitle?: (s: number) => string,
): ProfileCard | null {
  const { card } = source
  const brief = card.tier === 'brief'
  const hasIntro = card.sections.some((section) => section.id === 'intro')
  let intro: ProfileCard['intro'] = null
  let role: ProfileLine | null = null
  let nowText: ProfileLine | null = null
  const sections: ProfileSection[] = []
  const texts: ProfileText[] = []
  for (const section of card.sections) {
    if (section.id === 'intro') {
      const version = newestTextVersion(section.versions, visible, true)
      intro = version ? openingIntro(version, visible, chapterTitle) : null
    } else if (section.id === 'role') role = newestText(section.versions, visible)
    else if (brief) continue
    else if (section.type === 'facts') {
      const facts = factsOf(section, card, visible, linkOf, position)
      if (facts.length) sections.push({ id: section.id, label: section.label, style: sectionStyle(section), facts })
    } else if (section.id === 'lately') nowText = newestText(section.versions, visible)
    else {
      const text = newestText(section.versions, visible)
      if (text) texts.push({ id: section.id, label: section.label, ...text })
    }
  }
  if (source.joinLine && !brief) {
    const version = newest(source.lines, visible)
    if (version) {
      const line = profileLine(version)
      if (intro) {
        const s = Math.max(intro.s, line.s)
        if (intro.points) {
          intro = { ...intro, text: line.text, s, ...(line.info && { lead: { text: line.text, info: line.info } }) }
        } else {
          intro = line.info ? { ...intro, s, lead: { text: line.text, info: line.info } } : { ...intro, text: `${line.text} ${intro.text}`, s }
        }
      } else {
        intro = line
      }
    }
  }
  if (!source.joinLine && !hasIntro && !brief && (sections.length || texts.length)) {
    const version = newest(source.lines, visible)
    if (version) intro = { ...profileLine(version), text: asSentence(version.text) }
  }
  let now: ProfileNow | null = null
  if (!brief) {
    const { events: shown, more, s } = nowEvents(source, events, visible)
    const at = nowText?.s ?? s
    if (at !== null) now = { text: nowText?.text ?? null, s: at, events: shown, more, ...(nowText?.info && { info: nowText.info }) }
  }
  if (!hasIntro && !intro && !role?.text && !sections.length && !now && !texts.length) return null
  return { intro, hasIntro, role: role?.text ?? null, sections, now, texts, ...(role?.info && { roleInfo: role.info }) }
}
