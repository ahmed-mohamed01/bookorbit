import { computed } from 'vue'
import type { DiscoverItemSentiment } from '@bookorbit/types'
import { formatPercent } from '@/i18n/formatters'

export function useDiscoverSentimentLine(
  getSentiment: () => DiscoverItemSentiment | undefined,
  t: (key: string, values?: Record<string, string>) => string,
) {
  return computed(() => {
    const value = getSentiment()
    if (!value) return null
    const readers =
      value.readersPositive === null
        ? ''
        : t('recommendations.browse.readers', {
            label: t('recommendations.sentiment.listeners'),
            percent: formatPercent(value.readersPositive / 100),
          })
    const critics =
      value.critics === null
        ? ''
        : t('recommendations.browse.critics', {
            label: t('recommendations.sentiment.critics'),
            tone: t(`recommendations.sentiment.tones.${value.critics}`),
          })
    if (readers && critics) return t('recommendations.browse.sentiment', { readers, critics })
    return readers || critics || null
  })
}
