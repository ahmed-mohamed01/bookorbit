<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Award, Trophy } from '@lucide/vue'
import type { DiscoverAwardMention } from '@bookorbit/types'
import { useDiscoverLabels } from '../composables/useDiscoverLabels'
import { awardLocation } from '../lib/discover-awards'
import { awardTally, sortAwardMentions } from '../lib/discover-award-list'

const props = defineProps<{ awards: DiscoverAwardMention[] }>()
const emit = defineEmits<{ awardLink: [] }>()
const { t } = useI18n()
const { awardShortTitle } = useDiscoverLabels()

const entries = computed(() => sortAwardMentions(props.awards))
const tally = computed(() => {
  const { wins, nominations } = awardTally(props.awards)
  return [wins && t('discover.awards.wins', { count: wins }), nominations && t('discover.awards.nominations', { count: nominations })]
    .filter(Boolean)
    .join(' · ')
})

/** A modified click opens a new tab, so the panel stays open for it. */
function handleAwardLink(event: MouseEvent) {
  if (event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) emit('awardLink')
}
</script>

<template>
  <section v-if="entries.length" class="@container mt-5">
    <div class="flex flex-wrap items-baseline justify-between gap-x-3">
      <h3 class="text-sm font-semibold">{{ t('discover.awards.heading') }}</h3>
      <span data-award-tally class="text-[13px] text-muted-foreground tabular-nums">{{ tally }}</span>
    </div>
    <ul class="mt-3 grid grid-cols-1 gap-x-6 gap-y-3.5 @md:grid-cols-2">
      <li v-for="{ awardId, title, year, result, category } in entries" :key="`${awardId}:${year}:${category}:${result}`" data-award-entry>
        <RouterLink
          :to="awardLocation(awardId, year)"
          class="group flex items-center gap-3 rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          @click="handleAwardLink"
        >
          <span
            :data-award-medal="result === 'winner' ? 'gold' : 'silver'"
            class="award-medal grid size-9 shrink-0 place-items-center rounded-full"
            :class="result === 'winner' ? 'award-medal--gold' : 'award-medal--silver'"
            aria-hidden="true"
          >
            <Trophy v-if="result === 'winner'" :size="17" :stroke-width="2.25" />
            <Award v-else :size="17" :stroke-width="2.25" />
          </span>
          <span class="min-w-0 flex-1 wrap-anywhere">
            <span
              data-award-name
              class="block text-[15px] leading-5 font-semibold underline-offset-2 group-hover:underline group-focus-visible:underline"
            >
              {{ awardShortTitle(awardId, title) }}
            </span>
            <!-- One run of text with spaced separators, so a screen reader hears the parts apart. Only Winner is its own element. -->
            <span data-award-detail class="mt-0.5 block text-xs leading-4 text-muted-foreground tabular-nums"
              >{{ year }} · <span v-if="result === 'winner'" class="font-medium text-rarity-legendary">{{ t('discover.winner') }}</span><template
                v-else
                >{{ t('discover.awards.nominee') }}</template
              ><template v-if="category"> · {{ category }}</template></span
            >
          </span>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
/* The Achievements medal metals: gold for a win, silver for a nomination. They read the same in light and dark. */
.award-medal--gold {
  color: var(--medal-legendary-shadow);
  background: radial-gradient(
    circle at 35% 30%,
    var(--medal-legendary-highlight),
    var(--medal-legendary-body) 48%,
    var(--medal-legendary-shadow) 115%
  );
  box-shadow: inset 0 0 0 1.5px color-mix(in oklch, var(--medal-legendary-shadow) 55%, transparent);
}

.award-medal--silver {
  color: var(--medal-common-shadow);
  background: radial-gradient(circle at 35% 30%, var(--medal-common-highlight), var(--medal-common-body) 48%, var(--medal-common-shadow) 115%);
  box-shadow: inset 0 0 0 1.5px color-mix(in oklch, var(--medal-common-shadow) 55%, transparent);
}
</style>
