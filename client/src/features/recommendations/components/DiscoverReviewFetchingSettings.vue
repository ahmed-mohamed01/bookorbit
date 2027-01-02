<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { DISCOVER_LOOKUP_FAILURE_ALERT, Permission } from '@bookorbit/types'

import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { Button } from '@/components/ui/button'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import FieldHint from '@/features/settings/components/FieldHint.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import type { DiscoverReviewFetching } from '@bookorbit/types'
import { reviewFetchingRanges, type ReviewFetchingDraft } from '../composables/useReviewFetchingSettings'

const props = defineProps<{
  stored: DiscoverReviewFetching | null
  loadFailed: boolean
  saveFailed: boolean
  busy: boolean
}>()
const emit = defineEmits<{ retry: []; restart: [] }>()
const draft = defineModel<ReviewFetchingDraft | null>({ required: true })
const { t, n, locale } = useI18n()
const { hasPermission } = usePermissions()
const canOpenProviders = computed(() => hasPermission(Permission.ManageMetadataConfig))
const goodreadsStop = computed(() => {
  const stop = props.stored?.goodreads.lastStop
  if (!stop) return null
  const date = new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : locale.value, { dateStyle: 'long' }).format(new Date(stop.at))
  const reason = t(`discoverReviewFetching.goodreadsStopReasons.${stop.reason}`)
  const status = stop.status === null ? '' : ` (${stop.status})`
  return t('discoverReviewFetching.goodreadsLastStop', { date, reason, status })
})

const redditFailures = computed(() => {
  const failures = props.stored?.reddit.failures
  if (!failures?.count) return null
  const reason = t(`discoverReviewFetching.lookupFailureReasons.${failures.reason}`)
  return {
    text: t('discoverReviewFetching.redditFailures', { count: failures.count, reason }),
    alert: failures.count > DISCOVER_LOOKUP_FAILURE_ALERT,
  }
})

function retry(): void {
  emit('retry')
}

function restart(): void {
  emit('restart')
}
</script>

<template>
  <section aria-labelledby="discover-review-fetching-title">
    <SettingsStrip title-id="discover-review-fetching-title" :title="t('discoverReviewFetching.heading')" />
    <div v-if="stored && draft" class="space-y-4 px-4 py-4 md:px-6">
      <p v-if="saveFailed" role="alert" class="settings-error-state">{{ t('discoverReviewFetching.saveFailed') }}</p>

      <div class="flex min-w-0 flex-col items-start gap-1">
        <div class="flex items-center gap-3">
          <label for="discover-review-goodreadsReviews" class="settings-label">{{ t('discoverReviewFetching.goodreads') }}</label>
          <ToggleSwitch
            id="discover-review-goodreadsReviews"
            v-model="draft.goodreadsReviews"
            aria-describedby="discover-review-goodreads-help discover-review-goodreads-status"
          />
        </div>
        <FieldHint id="discover-review-goodreads-help" :brief="t('discoverReviewFetching.goodreadsHelp')" />
        <div id="discover-review-goodreads-status" class="space-y-1 text-xs text-muted-foreground">
          <p>{{ t('discoverReviewFetching.goodreadsSaved', { count: stored.goodreads.booksWithReviews }) }}</p>
          <p v-if="!stored.goodreads.on">{{ t('discoverReviewFetching.goodreadsBackgroundOff') }}</p>
          <i18n-t v-if="!stored.goodreads.enabled" keypath="discoverReviewFetching.goodreadsOff" tag="p" scope="global">
            <template #page>
              <RouterLink v-if="canOpenProviders" :to="{ name: 'settings-metadata-providers' }" class="text-primary hover:underline">
                {{ t('discoverReviewFetching.providerPage') }}
              </RouterLink>
              <span v-else>{{ t('discoverReviewFetching.providerPage') }}</span>
            </template>
          </i18n-t>
          <p v-if="goodreadsStop">{{ goodreadsStop }}</p>
          <template v-if="stored.goodreads.off">
            <p>{{ t('discoverReviewFetching.goodreadsOffAfterStops') }}</p>
            <Button type="button" size="sm" variant="outline" :disabled="busy" data-restart-goodreads @click="restart">
              {{ t('discoverReviewFetching.goodreadsRestart') }}
            </Button>
          </template>
        </div>
      </div>

      <template v-if="stored.reddit.enabled">
        <div class="flex min-w-0 flex-col items-start gap-1">
          <label for="discover-review-redditReadsPerMonth" class="settings-label">{{ t('discoverReviewFetching.redditReads') }}</label>
          <input
            id="discover-review-redditReadsPerMonth"
            v-model="draft.redditReadsPerMonth"
            class="settings-control max-w-52"
            type="number"
            v-bind="reviewFetchingRanges.redditReadsPerMonth"
            :placeholder="n(stored.reddit.defaultReads)"
            aria-describedby="discover-review-reddit-reads-help discover-review-reddit-reads-status"
          />
          <FieldHint id="discover-review-reddit-reads-help" :brief="t('discoverReviewFetching.redditReadsHelp')" />
          <div id="discover-review-reddit-reads-status" class="text-xs text-muted-foreground">
            <p>{{ t('discoverReviewFetching.redditReadsUsed', { used: n(stored.reddit.reads), cap: n(stored.reddit.cap) }) }}</p>
            <p>{{ t('discoverReviewFetching.redditReadsKept', { count: n(stored.reddit.cap - stored.reddit.reviewCap) }) }}</p>
            <p v-if="stored.reddit.stopped === 'credit'" class="text-destructive">{{ t('discoverReviewFetching.redditCredit') }}</p>
            <p v-if="redditFailures" data-reddit-failures :class="{ 'text-destructive': redditFailures.alert }">{{ redditFailures.text }}</p>
          </div>
        </div>
        <div class="flex min-w-0 flex-col items-start gap-1">
          <label for="discover-review-redditBooksPerDay" class="settings-label">{{ t('discoverReviewFetching.redditBooks') }}</label>
          <input
            id="discover-review-redditBooksPerDay"
            v-model="draft.redditBooksPerDay"
            class="settings-control max-w-52"
            type="number"
            v-bind="reviewFetchingRanges.redditBooksPerDay"
            required
            aria-describedby="discover-review-reddit-books-help discover-review-reddit-books-status"
          />
          <div id="discover-review-reddit-books-help" class="space-y-1">
            <FieldHint :brief="t('discoverReviewFetching.redditBooksHelp')" />
            <FieldHint :brief="t('discoverReviewFetching.redditReadsKeptForOpens', { count: stored.reddit.readsKeptForOpens })" />
          </div>
          <div id="discover-review-reddit-books-status" class="text-xs text-muted-foreground">
            <p>{{ t('discoverReviewFetching.redditBooksUsed', { count: stored.reddit.booksToday }) }}</p>
            <p v-if="stored.reddit.background !== 'stopped'">{{ t(`discoverReviewFetching.redditBackground.${stored.reddit.background}`) }}</p>
          </div>
        </div>
      </template>
      <p v-else class="text-xs text-muted-foreground">{{ t('discoverReviewFetching.redditOff') }}</p>
    </div>
    <div v-else class="px-4 py-4 md:px-6">
      <SettingsLoadState :error="loadFailed ? t('discoverReviewFetching.loadFailed') : null" @retry="retry" />
    </div>
  </section>
</template>
