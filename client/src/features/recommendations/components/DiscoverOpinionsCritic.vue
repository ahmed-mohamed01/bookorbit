<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverCriticReview } from '@bookorbit/types'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { formatDate } from '@/i18n/formatters'
import guardianLogo from '../assets/critic-guardian.png'
import nprLogo from '../assets/critic-npr.png'
import { useExpandable } from '../composables/useExpandable'
import DiscoverMoreButton from './DiscoverMoreButton.vue'
import DiscoverSiteLink from './DiscoverSiteLink.vue'

const TONE_CLASSES = { positive: 'text-success', mixed: 'text-muted-foreground', negative: 'text-destructive' } as const
// Named as in "Read on Kirkus".
const SITES: Record<DiscoverCriticReview['source'], string> = {
  guardian: 'recommendations.opinions.guardian',
  npr: 'recommendations.opinions.npr',
  kirkus: 'recommendations.opinions.kirkusSite',
  bookmarks: 'recommendations.opinions.bookmarks',
}

const props = defineProps<{
  review: DiscoverCriticReview
  /** The tones are still to come, with the summary. */
  pending: boolean
}>()
const { t } = useI18n()
const { open, toggle } = useExpandable()
const quoted = (text: string) => t('recommendations.opinions.quoted', { text })

// The tone's place beside the stars, held from the start so they do not slide when it comes.
const holdsTone = props.pending && props.review.stars !== null

const site = computed(() => t(SITES[props.review.source]))
const quotes = computed(() =>
  props.review.source === 'bookmarks'
    ? (props.review.quotes ?? []).filter(({ text }) => text.trim()).map(({ outlet, text }) => ({ outlet, text: quoted(text.trim()) }))
    : [],
)
// A critic's own words. Kirkus and Book Marks are quoted exactly, so theirs carry quotation marks; a title never does.
const words = computed(() => {
  const { source, title } = props.review
  const excerpt = source === 'bookmarks' ? '' : (props.review.excerpt?.trim() ?? '')
  if (source === 'guardian') return { lead: title, rest: excerpt === title ? '' : excerpt }
  if (!excerpt) return { lead: title, rest: '' }
  return { lead: source === 'kirkus' ? quoted(excerpt) : excerpt, rest: '' }
})
const date = computed(() => {
  const when = new Date(props.review.publishedAt)
  if (Number.isNaN(when.getTime())) return ''
  // NPR gives only its list's year.
  return formatDate(when, props.review.source === 'npr' ? { year: 'numeric', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' })
})
const foot = computed(() => {
  const byline = open.value && props.review.byline?.trim()
  const others = quotes.value.length - 1
  return [
    byline ? t('recommendations.opinions.by', { name: byline }) : '',
    date.value,
    others > 0 && !open.value ? t('recommendations.opinions.otherOutlets', { count: others }) : '',
  ]
    .filter(Boolean)
    .join(' · ')
})
</script>

<template>
  <article ref="card" class="space-y-1.5 px-3.5 py-3" :data-critic="review.source">
    <div class="flex items-center justify-between gap-3">
      <h4 class="flex min-w-0 items-center gap-2 text-sm leading-snug font-bold">
        <img v-if="review.source === 'guardian'" :src="guardianLogo" :alt="site" class="h-[18px] w-auto brightness-0 dark:invert" />
        <template v-else-if="review.source === 'npr'">
          <img :src="nprLogo" :alt="site" class="h-[17px] w-auto rounded-xs" />{{ t('recommendations.opinions.nprList') }}
        </template>
        <span v-else-if="review.source === 'kirkus'">
          <em>{{ t('recommendations.opinions.kirkus') }}</em>
          <span v-if="review.starred === true" class="font-medium">{{ ' ' }}{{ t('recommendations.opinions.starredReview') }}</span>
        </span>
        <template v-else>{{ site }}</template>
      </h4>
      <!-- On the source line, so a tone arriving with the summary adds no height. -->
      <span class="flex shrink-0 items-center gap-2">
        <PersonalRatingStars v-if="review.stars !== null" :rating="review.stars" :size="13" history />
        <span v-if="review.tone || holdsTone" class="text-end text-xs font-semibold" :class="{ 'min-w-14': review.stars !== null }">
          <span v-if="review.tone" data-tone :class="TONE_CLASSES[review.tone]">{{ t(`recommendations.sentiment.tones.${review.tone}`) }}</span>
        </span>
      </span>
    </div>
    <template v-if="quotes.length">
      <p
        v-for="(quote, index) in open ? quotes : quotes.slice(0, 1)"
        :key="index"
        data-quote
        class="text-sm leading-normal wrap-anywhere"
        :class="open ? '' : 'line-clamp-2'"
      >
        {{ quote.text }} <span class="text-xs text-muted-foreground">{{ quote.outlet }}</span>
      </p>
    </template>
    <template v-else>
      <p class="text-sm leading-normal wrap-anywhere whitespace-pre-line" :class="open ? '' : 'line-clamp-2'" v-text="words.lead" />
      <p v-if="open && words.rest" class="text-sm leading-normal wrap-anywhere whitespace-pre-line" v-text="words.rest" />
    </template>
    <div class="flex min-h-5 items-center justify-between gap-3 text-xs text-muted-foreground">
      <span class="min-w-0">{{ foot }}</span>
      <!-- Always there: opening also shows the way to the site. -->
      <DiscoverMoreButton :open="open" :of="site" @toggle="toggle" />
    </div>
    <div v-if="open" class="border-t border-border pt-2.5">
      <DiscoverSiteLink :href="review.url">{{ t('recommendations.opinions.readOn', { site }) }}</DiscoverSiteLink>
    </div>
  </article>
</template>
