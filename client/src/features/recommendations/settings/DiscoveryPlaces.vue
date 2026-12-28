<script setup lang="ts">
// Fork: where "Beyond your library" shows, picked from small drawings of the two pages.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check } from '@lucide/vue'
import type { DiscoveryConfig } from '@bookorbit/types'

import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'

const props = defineProps<{ disabled: boolean }>()
const config = defineModel<DiscoveryConfig>({ required: true })
const { t } = useI18n()

const places = computed(() => [
  { key: 'book' as const, on: config.value.book, label: t('discover.settings.book'), hint: t('discoverAi.places.bookHint') },
  { key: 'dashboard' as const, on: config.value.dashboard, label: t('discover.settings.dashboard'), hint: t('discover.settings.dashboardHint') },
])

function toggle(key: 'book' | 'dashboard'): void {
  config.value[key] = !config.value[key]
}
</script>

<template>
  <section aria-labelledby="discovery-places-title">
    <SettingsStrip title-id="discovery-places-title" :title="t('discover.settings.locations')">
      <p v-if="config.enabled" class="shrink-0 text-xs text-muted-foreground tabular-nums">
        {{ t('discoverAi.onCount', { on: places.filter(({ on }) => on).length, total: places.length }) }}
      </p>
    </SettingsStrip>
    <div class="grid gap-4 px-4 pt-4 pb-5 md:px-6 @min-[36rem]:grid-cols-2 @min-[48rem]:gap-6">
      <button
        v-for="place in places"
        :id="`discovery-${place.key}`"
        :key="place.key"
        type="button"
        role="switch"
        class="group flex min-w-0 flex-col gap-2.5 rounded-md text-start focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        :aria-checked="place.on"
        :aria-label="place.label"
        :aria-describedby="`discovery-${place.key}-hint`"
        :disabled="props.disabled"
        @click="toggle(place.key)"
      >
        <span
          class="relative block h-40 w-full overflow-hidden rounded-md border border-border bg-background px-4 pt-4 outline-2 outline-offset-2 transition-[outline-color] group-focus-visible:ring-2 group-focus-visible:ring-ring"
          :class="place.on ? 'outline-primary' : 'outline-transparent group-hover:outline-border'"
          aria-hidden="true"
        >
          <span v-if="place.key === 'book'" class="flex gap-3">
            <span class="h-[4.5rem] w-12 shrink-0 rounded-[3px] bg-foreground/20" />
            <span class="flex min-w-0 flex-1 flex-col gap-1.5 pt-1">
              <span class="h-2.5 w-2/5 rounded-sm bg-foreground/30" />
              <span class="mb-1 h-1.5 w-1/4 rounded-sm bg-foreground/15" />
              <span class="h-1.5 w-11/12 rounded-sm bg-foreground/10" />
              <span class="h-1.5 w-4/5 rounded-sm bg-foreground/10" />
              <span class="h-1.5 w-3/5 rounded-sm bg-foreground/10" />
            </span>
          </span>
          <span v-else class="block">
            <span class="mb-2 block h-1.5 w-16 rounded-sm bg-foreground/25" />
            <span class="flex gap-2"><span v-for="n in 12" :key="n" class="h-[3.625rem] w-10 shrink-0 rounded-[3px] bg-foreground/12" /></span>
          </span>
          <span
            class="absolute inset-x-2.5 bottom-0 block rounded-t-md border border-b-0 px-2 pt-2 pb-0 transition-colors"
            :class="place.on ? 'border-primary/40 bg-primary/10' : 'border-dashed border-border'"
          >
            <span class="mb-1.5 block h-1.5 w-20 rounded-sm" :class="place.on ? 'bg-primary/80' : 'bg-foreground/10'" />
            <span class="flex h-9 gap-2 overflow-hidden">
              <span
                v-for="n in 12"
                :key="n"
                class="h-12 w-8 shrink-0 rounded-[3px]"
                :class="place.on ? (n % 3 === 1 ? 'bg-primary/65' : n % 3 === 2 ? 'bg-primary/40' : 'bg-primary/25') : 'bg-foreground/6'"
              />
            </span>
          </span>
          <span
            v-if="place.on"
            class="absolute top-1.5 right-1.5 flex size-[18px] items-center justify-center rounded-full bg-primary text-primary-foreground"
          >
            <Check :size="12" :stroke-width="3" />
          </span>
        </span>
        <span class="min-w-0">
          <span class="block text-sm font-medium" :class="place.on ? 'text-primary' : 'text-foreground'">{{ place.label }}</span>
          <span :id="`discovery-${place.key}-hint`" class="settings-hint settings-prose block">{{ place.hint }}</span>
        </span>
      </button>
    </div>
  </section>
</template>
