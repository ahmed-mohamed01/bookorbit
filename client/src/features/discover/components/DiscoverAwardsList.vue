<script setup lang="ts">
import { computed, shallowRef, useId, useTemplateRef } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import type { DiscoverAwardMention } from '@bookorbit/types'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { awardIcon } from '../lib/discover-award-icons'
import { awardLocation } from '../lib/discover-awards'
import { awardTally, briefAwardName, sortAwardMentions } from '../lib/discover-award-list'

// Each award is w-24 with a gap-x-2 between: the folded list shows as many as fit on one row.
const ENTRY_WIDTH = 96
const ENTRY_GAP = 8
// Until the list is measured, the width of the book panel on a desktop.
const UNMEASURED_ROW = 5

const props = defineProps<{ awards: DiscoverAwardMention[] }>()
const emit = defineEmits<{ awardLink: [] }>()
const { t } = useI18n()
const { awardShortTitle } = useDiscoverLabels()

const expanded = shallowRef(false)
const listId = useId()
const list = useTemplateRef<HTMLUListElement>('list')
const listWidth = shallowRef(0)
useResizeObserver(list, ([entry]) => {
  listWidth.value = entry?.contentRect.width ?? 0
})
const perRow = computed(() => (listWidth.value ? Math.max(1, Math.floor((listWidth.value + ENTRY_GAP) / (ENTRY_WIDTH + ENTRY_GAP))) : UNMEASURED_ROW))
const folds = computed(() => entries.value.length > perRow.value)
const single = computed(() => props.awards.length === 1)
const entries = computed(() =>
  sortAwardMentions(props.awards).map((award) => {
    const title = awardShortTitle(award.awardId, award.title)
    const result = award.result === 'winner' ? t('discover.winner') : t('discover.awards.nominee')
    return {
      ...award,
      won: award.result === 'winner',
      icon: awardIcon(award.awardId, award.result),
      name: single.value ? title : briefAwardName(award.title),
      result,
      // The stacked text would otherwise be read out as one run of words.
      label: [title, award.year, result, award.category].filter(Boolean).join(' · '),
    }
  }),
)
const shown = computed(() => (expanded.value ? entries.value : entries.value.slice(0, perRow.value)))
const tally = computed(() => {
  const { wins, nominations } = awardTally(props.awards)
  return [wins && t('discover.awards.wins', { count: wins }), nominations && t('discover.awards.nominations', { count: nominations })]
    .filter(Boolean)
    .join(' · ')
})

function toggleExpanded() {
  expanded.value = !expanded.value
}

/** A modified click opens a new tab, so the panel stays open for it. */
function handleAwardLink(event: MouseEvent) {
  if (event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) emit('awardLink')
}
</script>

<template>
  <section v-if="entries.length" class="mt-5">
    <div class="flex flex-wrap items-baseline justify-between gap-x-3">
      <h3 class="text-sm font-semibold">{{ t('discover.awards.heading') }}</h3>
      <span data-award-tally class="text-[13px] text-muted-foreground tabular-nums">{{ tally }}</span>
    </div>
    <ul :id="listId" ref="list" class="mt-3 flex flex-wrap justify-center gap-x-2 gap-y-5">
      <li
        v-for="{ awardId, name, label, icon, year, won, result, category } in shown"
        :key="`${awardId}:${year}:${category}:${won}`"
        data-award-entry
        :class="single ? 'w-full max-w-64' : 'w-24'"
      >
        <RouterLink
          :to="awardLocation(awardId, year)"
          :aria-label="label"
          class="group flex flex-col items-center rounded-md text-center outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          @click="handleAwardLink"
        >
          <span
            :data-award-medal="won ? 'gold' : 'silver'"
            class="award-medal relative mb-3.5 grid shrink-0 place-items-center rounded-full"
            :class="[won ? 'award-medal--gold' : 'award-medal--silver', single ? 'size-22' : 'size-13']"
          >
            <component :is="icon" :size="single ? 52 : 30" :stroke-width="1.6" aria-hidden="true" />
            <span
              data-award-result
              class="award-medal__bar absolute -bottom-2.5 left-1/2 -translate-x-1/2 rounded-full border-2 border-background px-2 text-[11px] leading-[18px] font-semibold whitespace-nowrap"
            >
              {{ result }}
            </span>
          </span>
          <span
            data-award-name
            class="block max-w-full leading-tight font-semibold wrap-anywhere underline-offset-2 group-hover:underline group-focus-visible:underline"
            :class="single ? 'text-[15px]' : 'text-[13px]'"
          >
            {{ name }}
          </span>
          <span data-award-when class="mt-0.5 block text-xs leading-4 text-muted-foreground tabular-nums">{{ year }}</span>
          <span v-if="category" data-award-category class="block max-w-full text-xs leading-4 wrap-anywhere text-muted-foreground">
            {{ category }}
          </span>
        </RouterLink>
      </li>
    </ul>
    <button
      v-if="folds"
      type="button"
      class="mx-auto mt-3 flex min-h-8 cursor-pointer items-center rounded-md px-3 text-[13px] font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
      :aria-expanded="expanded"
      :aria-controls="listId"
      @click="toggleExpanded"
    >
      {{ expanded ? t('discover.awards.less') : t('discover.awards.showAll', { count: entries.length }) }}
    </button>
  </section>
</template>

<style scoped>
/* The Achievements medal metals, deepened so a pale icon stands out: gold for a win, silver for a nomination. A medal
   is an object, so it looks the same in light and dark. */
.award-medal--gold {
  --metal-shadow: var(--medal-legendary-shadow);
  --metal-body: var(--medal-legendary-body);
  --metal-highlight: var(--medal-legendary-highlight);
}

.award-medal--silver {
  --metal-shadow: var(--medal-common-shadow);
  --metal-body: var(--medal-common-body);
  --metal-highlight: var(--medal-common-highlight);
}

.award-medal {
  color: var(--metal-highlight);
  background: color-mix(in oklch, var(--metal-shadow) 78%, var(--metal-body));
  box-shadow: inset 0 0 0 1.5px var(--metal-body);
}

.award-medal__bar {
  color: color-mix(in oklch, var(--metal-shadow) 50%, black);
  background: var(--metal-body);
  background-clip: padding-box;
}
</style>
