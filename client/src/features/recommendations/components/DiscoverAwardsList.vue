<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { ChevronDown } from '@lucide/vue'
import type { DiscoverAwardMention } from '@bookorbit/types'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { awardIcon } from '../lib/discover-award-icons'
import { awardLocation } from '../lib/discover-awards'
import { sortAwardMentions } from '../lib/discover-award-list'

const FOLDED = 6

const props = defineProps<{ awards: DiscoverAwardMention[] }>()
const emit = defineEmits<{ awardLink: [] }>()
const { t } = useI18n()
const { awardShortTitle } = useDiscoverLabels()

// Remembered on this device, so a reader who closes it once is not shown it open on the next book.
const open = useLocalStorage('discover-awards-open', true)
const showAll = shallowRef(false)
const contentId = useId()
const listId = useId()
const entries = computed(() =>
  sortAwardMentions(props.awards).map((award) => {
    const name = awardShortTitle(award.awardId, award.title)
    const result = award.result === 'winner' ? t('recommendations.winner') : t('recommendations.awards.nominee')
    return {
      ...award,
      name,
      won: award.result === 'winner',
      icon: awardIcon(award.awardId, award.result),
      detail: [result, award.year, award.category].filter(Boolean).join(' · '),
      // The two lines would otherwise be read out as one run of words.
      label: [name, award.year, result, award.category].filter(Boolean).join(' · '),
    }
  }),
)
const shown = computed(() => (showAll.value ? entries.value : entries.value.slice(0, FOLDED)))
// What the closed row holds: the top award, and how many more.
const contents = computed(() => {
  const [first, ...rest] = entries.value
  return first ? [`${first.name} ${first.year}`, rest.length ? `+${rest.length}` : ''].filter(Boolean).join(' · ') : ''
})

function toggleOpen() {
  open.value = !open.value
}

function toggleShowAll() {
  showAll.value = !showAll.value
}

/** A modified click opens a new tab, so the panel stays open for it. */
function handleAwardLink(event: MouseEvent) {
  if (event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) emit('awardLink')
}
</script>

<template>
  <section v-if="entries.length" class="mt-5 rounded-lg border border-border bg-card">
    <button
      type="button"
      data-award-toggle
      class="flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
      :aria-expanded="open"
      :aria-controls="contentId"
      @click="toggleOpen"
    >
      <span class="text-sm font-semibold">{{ t('recommendations.awards.heading') }}</span>
      <span class="min-w-0 flex-1 truncate text-end text-xs text-muted-foreground">{{ open ? '' : contents }}</span>
      <ChevronDown :size="16" class="shrink-0 text-muted-foreground" :class="{ 'rotate-180': open }" aria-hidden="true" />
    </button>
    <div v-show="open" :id="contentId" class="px-1.5 pb-1.5">
      <ul :id="listId" class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-x-2">
        <li
          v-for="{ awardId, name, label, detail, icon, year, won, category } in shown"
          :key="`${awardId}:${year}:${category}:${won}`"
          data-award-entry
        >
          <RouterLink
            :to="awardLocation(awardId, year)"
            :aria-label="label"
            class="group flex min-h-11 items-center gap-2.5 rounded-md px-1.5 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            @click="handleAwardLink"
          >
            <span
              :data-award-medal="won ? 'gold' : 'silver'"
              class="award-medal grid size-8 shrink-0 place-items-center rounded-full"
              :class="won ? 'award-medal--gold' : 'award-medal--silver'"
            >
              <component :is="icon" :size="19" :stroke-width="1.7" aria-hidden="true" />
            </span>
            <span class="min-w-0">
              <span data-award-name class="block truncate text-[13px] leading-4 font-medium">{{ name }}</span>
              <span data-award-detail class="block truncate text-xs leading-4 text-muted-foreground tabular-nums">{{ detail }}</span>
            </span>
          </RouterLink>
        </li>
      </ul>
      <button
        v-if="entries.length > FOLDED"
        type="button"
        data-award-more
        class="ms-1.5 flex min-h-8 cursor-pointer items-center rounded-md text-[13px] font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
        :aria-expanded="showAll"
        :aria-controls="listId"
        @click="toggleShowAll"
      >
        {{ showAll ? t('recommendations.awards.less') : t('recommendations.awards.showAll', { count: entries.length }) }}
      </button>
    </div>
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
</style>
