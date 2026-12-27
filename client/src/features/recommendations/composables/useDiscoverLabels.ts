import { useI18n } from 'vue-i18n'
import type {
  DiscoverAwardId,
  DiscoverBrowseHeader,
  DiscoverItem,
  DiscoverLatestSource,
  DiscoverSection,
  DiscoverSignal,
  DiscoverSource,
} from '@bookorbit/types'
import { formatDate, formatConjunctionList, formatList, formatNumber } from '@/i18n/formatters'
import { awardMentions, shelfAwardId } from '../lib/discover-awards'
import { isPersonalSection } from '../lib/discover-books'
import { bookLink, linkLocation } from '../lib/discover-feed'

/** Sources with a label under `recommendations.picks.sources`; a newer server's unknown source is left out rather than shown as a key. */
const LABELLED_SOURCES: ReadonlySet<string> = new Set<DiscoverSource>([
  'audible',
  'goodreads',
  'npr',
  'goodreads_choice',
  'goodreads_shelf',
  'guardian',
  'hardcover',
  'book_clubs',
  'wikipedia',
])

/** Awards with a shelf per category, so their shelves are named with the category. */
const CATEGORY_TITLED: ReadonlySet<DiscoverAwardId> = new Set<DiscoverAwardId>([
  'locus_sf',
  'locus_fantasy',
  'audie_year',
  'audie_fiction',
  'audie_fantasy',
  'audie_sf',
  'audie_mystery',
  'audie_thriller',
  'audie_romance',
  'audie_history',
])

/** The row a card sits in, so its line leaves out what the row's heading says. */
export type CardRow = { kind: DiscoverBrowseHeader['kind']; title: string; source?: DiscoverBrowseHeader['source'] | DiscoverLatestSource }

type RelationSignal = Extract<DiscoverSignal, { kind: 'feel' | 'comparison' | 'shared_lists' }>
const RELATION_KINDS = new Set<DiscoverSignal['kind']>(['feel', 'comparison', 'shared_lists'])
/** Personal rows named after one of the reader's books, so their cards need not name it again. */
const SEED_ROWS = new Set<CardRow['kind']>(['because_you_read', 'more_like', 'lighter', 'series'])

function namesSeed(row: CardRow | undefined, seedTitle: string): boolean {
  return !!row && SEED_ROWS.has(row.kind) && !!seedTitle && row.title.endsWith(seedTitle)
}

export function useDiscoverLabels() {
  const { t } = useI18n({ useScope: 'global' })

  function awardShortTitle(id: DiscoverAwardId, title: string): string {
    return CATEGORY_TITLED.has(id) ? t(`recommendations.awards.${id}`) : title
  }

  function sectionTitle(section: DiscoverSection): string {
    const id = shelfAwardId(section.id)
    if (!id || !CATEGORY_TITLED.has(id)) return section.title
    const title = awardShortTitle(id, section.title)
    const year = / (\d{4})$/.exec(section.title)?.[1]
    return year ? t('recommendations.awards.nameYear', { title, year }) : title
  }

  function sectionSources(section: DiscoverSection): DiscoverSource[] {
    return [...new Set(section.sources)].filter((source) => LABELLED_SOURCES.has(source))
  }

  function sourceLabel(section: DiscoverSection): string {
    return sectionSources(section)
      .map((source) => t(`recommendations.picks.sources.${source}`))
      .join(' + ')
  }

  function sourceDescription(section: DiscoverSection): string {
    if (section.kind === 'coming_soon') return t('recommendations.picks.header.comingSoon')
    const sources = sourcesText(section)
    return sources ? t('recommendations.picks.sourceFrom', { sources }) : ''
  }

  function sourcesText(section: DiscoverSection): string {
    const sources = sectionSources(section)
    if (!sources.length) return ''

    const readers: string[] = []
    const lists: string[] = []
    for (const source of sources) {
      const name = t(`recommendations.picks.sourceDetails.${source}`)
      if (source === 'audible' || source === 'goodreads') readers.push(name)
      else lists.push(name)
    }
    if (readers.length) lists.unshift(t('recommendations.picks.sourceRecommendations', { readers: formatConjunctionList(readers) }))
    return formatConjunctionList(lists)
  }

  /** The quiet line under a browse header: why these books are here. Empty when an older server sends too little to say. */
  function headerDescription(header: DiscoverBrowseHeader): string {
    if (header.subtitle && header.kind !== 'highly_recommended' && isPersonalSection(header.kind)) return header.subtitle
    switch (header.kind) {
      case 'highly_recommended':
        return t('recommendations.picks.header.topPicks')
      case 'award':
        return header.about ?? t('recommendations.picks.sourceFrom', { sources: t('recommendations.picks.sourceDetails.wikipedia') })
      // A list's own title already says where it comes from; only Hardcover's needs saying what it ranks.
      case 'list':
        return header.source === 'hardcover' ? t('recommendations.picks.header.hardcover') : ''
      case 'genre': {
        const sources = sourcesText({ ...header, kind: 'genre' })
        const genre = header.lane ? t(`recommendations.picks.lanes.${header.lane}`) : header.title
        return sources ? t('recommendations.picks.header.genre', { genre, sources }) : ''
      }
      default:
        return sourceDescription({ ...header, kind: header.kind })
    }
  }

  function listReason(title: string, count: number): string | null {
    if (!title) return null
    return count ? t('recommendations.picks.otherLists', { title, count }) : title
  }

  function reasonText(book: DiscoverItem, short = false): string | null {
    // A Highly recommended book names every list and award that put it there ("Hugo winner 2020, NPR 2020").
    const sources = book.sources?.filter((source) => source.trim())
    if (sources?.length) return formatList(sources)
    if (book.tierReason) return t('recommendations.tierListsReason', book.tierReason)
    const reason = book.reason
    if (reason?.kind === 'list') return listReason(reason.listTitle, reason.otherListCount)
    if (reason?.kind !== 'seeds') return null
    const { seedTitle: title, otherSeedCount: count } = reason
    return count && !short ? t('recommendations.likeOthers', { title, count }) : t('recommendations.like', { title })
  }

  function signalText(signal: DiscoverSignal): string | null {
    switch (signal.kind) {
      case 'seeds':
        if ('source' in signal && signal.source === 'goodreads') {
          return t('recommendations.picks.goodreadsSimilar', { title: signal.seedTitle })
        }
        return signal.otherSeedCount
          ? t('recommendations.likeOthers', { title: signal.seedTitle, count: signal.otherSeedCount })
          : t('recommendations.like', { title: signal.seedTitle })
      case 'list': {
        const { listTitle, year } = signal
        if (!listTitle) return null
        return year === null || listTitle.endsWith(String(year)) ? listTitle : t('recommendations.awards.nameYear', { title: listTitle, year })
      }
      case 'rating': {
        const count = formatNumber(signal.count, { notation: 'compact', maximumFractionDigits: 1 })
        return t('recommendations.picks.audibleRating', {
          average: formatNumber(signal.average, { maximumFractionDigits: 1 }),
          count: count.replace(/K$/, 'k'),
        })
      }
      case 'genre':
        return t('recommendations.picks.genreFit', { genre: t(`recommendations.picks.lanes.${signal.lane}`) })
      case 'feel': {
        const [first, second] = signal.traits.map((trait) => t(`recommendations.feel.traits.${trait}`))
        if (!first) return null
        const lead = first.charAt(0).toUpperCase() + first.slice(1)
        return second
          ? t('recommendations.feel.two', { first: lead, second, title: signal.seedTitle })
          : t('recommendations.feel.one', { first: lead, title: signal.seedTitle })
      }
      case 'comparison':
        return t(`recommendations.feel.comparison.${signal.by}`, { title: signal.seedTitle })
      case 'shared_lists':
        return t(`recommendations.feel.${signal.from}`, { title: signal.seedTitle, count: signal.count })
      default:
        return null
    }
  }

  /**
   * The short line under a book in a row. A reason the row's heading already gives is left out: every book in a list's row is
   * on that list, so it says only what else names the book, and under "Because you finished Dune" each "Like Dune" is dropped.
   */
  function releaseText(book: DiscoverItem): string | null {
    if (!book.releaseDate) return null
    const date = new Date(`${book.releaseDate}T00:00:00`)
    if (!Number.isFinite(date.getTime())) return null
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    return t(date > today ? 'recommendations.release.out' : 'recommendations.release.released', {
      date: formatDate(date, { month: 'short', day: 'numeric', year: 'numeric' }),
    })
  }

  function cardReason(book: DiscoverItem, row?: CardRow): string | null {
    const reason = book.reason
    if (row?.source !== 'book_clubs' || reason?.kind !== 'list') return shortCardReason(book, row)

    const club = listReason(reason.listTitle, reason.otherListCount)
    const other = shortCardReason({ ...book, reason: null }, row)
    return [club, other].filter(Boolean).join(' · ') || null
  }

  function shortCardReason(book: DiscoverItem, row?: CardRow): string | null {
    const release = releaseText(book)
    if (release) return release
    if (book.webSiteCount) return t('recommendations.latest.siteCount', { count: book.webSiteCount })
    const reason = book.reason
    if (book.tierReason || book.sources?.some((source) => source.trim())) return reasonText(book, true)
    // How the pick relates to the reader's books says more than "Like X", unless the row's heading already names that book.
    const relation = book.signals?.find((signal) => RELATION_KINDS.has(signal.kind)) as RelationSignal | undefined
    if (relation && !namesSeed(row, relation.seedTitle)) {
      const text = signalText(relation)
      if (text) return text
    }
    if (book.matchSeed) return t('recommendations.v14.like', { title: book.matchSeed })
    if (!row) return reasonText(book, true)
    if (row.kind === 'list' && reason?.kind === 'list') {
      return reason.otherListCount ? t('recommendations.picks.alsoOnLists', { count: reason.otherListCount }) : null
    }
    if (reason?.kind === 'seeds' && namesSeed(row, reason.seedTitle)) return null
    return reasonText(book, true)
  }

  /** True when the row's heading already gives the book's reason, so nothing else should stand in for it either. */
  function rowGivesReason(book: DiscoverItem, row?: CardRow): boolean {
    const reason = book.reason
    if (!row || book.sources?.some((source) => source.trim())) return false
    return (row.kind === 'list' && reason?.kind === 'list') || (SEED_ROWS.has(row.kind) && reason?.kind === 'seeds')
  }

  /** The book's award or list as a link into Lists and awards, worded as on the book's details. */
  function collectionLink(book: DiscoverItem) {
    const link = bookLink(book)
    if (!link) return null
    let label: string | null = null
    if (link.kind === 'award') {
      const award = awardMentions(book).find(({ awardId, year }) => awardId === link.awardId && year === link.year)
      if (award) {
        const name = awardShortTitle(award.awardId, award.title)
        label = t(award.result === 'winner' ? 'recommendations.feed.awardWinner' : 'recommendations.feed.awardNominee', {
          award: name,
          year: award.year,
        })
      }
    }
    if (!label) {
      const signal = book.signals?.find((entry) => entry.kind === 'list' && entry.link === link)
      label = signal ? signalText(signal) : null
    }
    const to = linkLocation(link)
    return label && to ? { to, label } : null
  }

  return {
    awardShortTitle,
    sectionTitle,
    sourceLabel,
    sourceDescription,
    headerDescription,
    reasonText,
    signalText,
    cardReason,
    releaseText,
    rowGivesReason,
    collectionLink,
    authorsText: formatConjunctionList,
  }
}
