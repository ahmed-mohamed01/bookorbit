import { useI18n } from 'vue-i18n'
import type { DiscoverAwardId, DiscoverBrowseHeader, DiscoverItem, DiscoverSection, DiscoverSignal, DiscoverSource } from '@bookorbit/types'
import { formatConjunctionList, formatList, formatNumber } from '@/i18n/formatters'
import { shelfAwardId } from '../lib/discover-awards'

/** Sources with a label under `recommendations.picks.sources`; a newer server's unknown source is left out rather than shown as a key. */
const LABELLED_SOURCES: ReadonlySet<string> = new Set<DiscoverSource>([
  'audible',
  'goodreads',
  'npr',
  'goodreads_choice',
  'goodreads_shelf',
  'guardian',
  'hardcover',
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
export type CardRow = { kind: DiscoverBrowseHeader['kind']; title: string }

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
      default:
        return null
    }
  }

  /**
   * A row's source tag, or '' when it would repeat the row: an award row's source is where the data was found, not news to a
   * reader, and a tag whose brand the title or the line under it already names ("Goodreads lists" beside "Goodreads shelf:
   * Fantasy", "Audible + Goodreads" above "From what Audible listeners and Goodreads readers...") says nothing new.
   */
  function rowSourceTag(header: Pick<DiscoverBrowseHeader, 'kind'>, source: string, ...shown: string[]): string {
    if (header.kind === 'award') return ''
    const text = shown.join(' ')
    const named = (part: string) => {
      const brand = part.split(' ')[0] ?? part
      return new RegExp(`(^|[^\\p{L}\\p{N}])${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
    }
    return !source || source.split(' + ').every(named) ? '' : source
  }

  /**
   * The short line under a book in a row. A reason the row's heading already gives is left out: every book in a list's row is
   * on that list, so it says only what else names the book, and under "Because you finished Dune" each "Like Dune" is dropped.
   */
  function cardReason(book: DiscoverItem, row?: CardRow): string | null {
    const reason = book.reason
    if (!row || book.sources?.some((source) => source.trim())) return reasonText(book, true)
    if (row.kind === 'list' && reason?.kind === 'list') {
      return reason.otherListCount ? t('recommendations.picks.alsoOnLists', { count: reason.otherListCount }) : null
    }
    if (row.kind === 'because_you_read' && reason?.kind === 'seeds' && !!reason.seedTitle && row.title.endsWith(reason.seedTitle)) return null
    return reasonText(book, true)
  }

  /** True when the row's heading already gives the book's reason, so nothing else should stand in for it either. */
  function rowGivesReason(book: DiscoverItem, row?: CardRow): boolean {
    const reason = book.reason
    if (!row || book.sources?.some((source) => source.trim())) return false
    return (row.kind === 'list' && reason?.kind === 'list') || (row.kind === 'because_you_read' && reason?.kind === 'seeds')
  }

  /** The panel's line under its title. A list's or award's title already names it, so only Hardcover's says what it ranks. */
  function panelDescription(section: DiscoverSection): string {
    if (section.kind === 'award') return ''
    if (section.kind === 'list') return section.sources?.includes('hardcover') ? t('recommendations.picks.header.hardcover') : ''
    return sourceDescription(section)
  }

  return {
    awardShortTitle,
    sectionTitle,
    sourceLabel,
    sourceDescription,
    headerDescription,
    reasonText,
    signalText,
    rowSourceTag,
    cardReason,
    rowGivesReason,
    panelDescription,
    authorsText: formatConjunctionList,
  }
}
