import type {
  ForkStoryGuideCardFact,
  ForkStoryGuideEventReference,
  ForkStoryGuideOrigin,
  ForkStoryGuidePoint,
  ForkStoryGuideSeen,
  ForkStoryGuideSeries,
  StoryGuideAnchor,
} from '@bookorbit/types'

/** Where something was read, spelled out for the fact info box: "Book 2, chapter 3". */
export function originPlace({ book, chapter }: ForkStoryGuideOrigin): string {
  const number = /^(?:ch(?:apter)?\.?\s*)?(\d+)$/i.exec(chapter.trim())?.[1]
  return `Book ${book}, ${number ? `chapter ${number}` : chapter}`
}

/** A line of the info box. `origin` lets the reader peek in another book and `through` points to evidence in this book. A bare book or count has neither. */
export interface FactPlace {
  label: string
  origin?: ForkStoryGuideOrigin
  through?: StoryGuideAnchor
}

export interface FactCause {
  text: string
  where?: FactPlace
}

/** What the info box explains. It shows the event behind a fact, where it was first read and where again, or the evidence for an opening sentence. `fact` labels its button. */
export interface FactInfo {
  fact?: string
  cause?: FactCause
  first?: FactPlace
  again?: FactPlace[]
  evidence?: { text: string; where?: FactPlace }[]
}

function factPlace(origin: ForkStoryGuideOrigin): FactPlace {
  return { label: originPlace(origin), origin }
}

export function evidenceInfo(
  point: ForkStoryGuidePoint,
  visible: (anchor: StoryGuideAnchor) => boolean,
  chapterTitle?: (s: number) => string,
): FactInfo | undefined {
  const evidence = point.evidence
    .filter(({ through }) => visible(through))
    .map(({ text, through, origin }) => {
      const where = origin ? factPlace(origin) : chapterTitle ? { label: chapterTitle(through.s), through } : undefined
      return { text, ...(where && { where }) }
    })
  if (evidence.length) return { fact: point.text, evidence }
}

function againPlaces(seen: ForkStoryGuideSeen, visible?: (anchor: StoryGuideAnchor) => boolean, position?: number): FactPlace[] {
  const current = (seen.current ?? []).filter(({ at }) => !visible || visible(at))
  const legacyCut = seen.current === undefined && visible && position !== undefined
  const latest = legacyCut ? seen.latest.filter(({ book, at }) => book < position || (book === position && visible(at))) : seen.latest
  const marks = [...latest, ...current.slice(-2)]
  const places = marks.map(factPlace).filter((place, i, all) => all.findIndex(({ label }) => label === place.label) === i)
  const more = (legacyCut ? latest.length : seen.count) + current.length - places.length
  if (more <= 0) return places
  if (!places.length) return [{ label: `${more} time${more === 1 ? '' : 's'}` }]
  return [...places, { label: `and ${more} more` }]
}

export function causeInfo(cause?: ForkStoryGuideEventReference): FactCause | undefined {
  if (!cause) return
  const where = cause.origin ? factPlace(cause.origin) : cause.book === undefined ? undefined : { label: `Book ${cause.book}` }
  return { text: cause.text, ...(where && { where }) }
}

export function factInfo(
  { text, origin, seen, cause }: Pick<ForkStoryGuideCardFact, 'origin' | 'seen' | 'cause'> & { text?: string },
  visible?: (anchor: StoryGuideAnchor) => boolean,
  position?: number,
): FactInfo | undefined {
  const first = seen ? seen.first : origin
  const again = seen ? againPlaces(seen, visible, position) : []
  const shaped = causeInfo(cause)
  if (!first && !shaped) return
  return {
    ...(text && { fact: text }),
    ...(shaped && { cause: shaped }),
    ...(first && { first: factPlace(first) }),
    ...(again.length && { again }),
  }
}

function bookMark(book?: number): string {
  return book === undefined ? '' : ` (Book ${book})`
}

export function followsLine(follows?: ForkStoryGuideEventReference): string | undefined {
  if (!follows) return
  return `follows: ${follows.text}${bookMark(follows.book ?? follows.origin?.book)}`
}

export function seriesLine(series?: ForkStoryGuideSeries): string | undefined {
  if (!series) return
  const { position, prev, gaps, gapThrough } = series
  const title = `Book ${position} of a series${prev ? ', seeded from the previous built book' : ''}`
  const first = gaps?.[0] ?? gapThrough
  const last = gapThrough ?? gaps?.at(-1)
  if (first === undefined || last === undefined) return title
  return first === last ? `${title}; book ${first} not built` : `${title}; books ${first} to ${last} not built`
}
