export function redditLookupNotificationCopy(
  meta: Record<string, unknown>,
  t: (key: string, values?: Record<string, unknown>) => string,
  te: (key: string) => boolean,
): { title: string; message: string } | null {
  const { count, outage, reason, reads, cap } = meta
  const reasonKey = `discoverReviewFetching.lookupFailureReasons.${String(reason)}`
  if (typeof reads !== 'number' || typeof cap !== 'number' || !te(reasonKey)) return null
  if (outage === 'searches' || outage === 'discussions' || outage === 'both') {
    const message = t(`notifications.redditLookups.outage.${outage}`, { reason: t(reasonKey), reads, cap })
    return { title: t('notifications.redditLookups.outage.title'), message }
  }
  if (typeof count !== 'number') return null
  return {
    title: t('notifications.redditLookups.title'),
    message: t('notifications.redditLookups.message', { count, reason: t(reasonKey), reads, cap }),
  }
}
