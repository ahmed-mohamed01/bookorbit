<script setup lang="ts">
// Fork: which sites "Beyond your library" asks, one column each.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { AUDIBLE_DOMAINS, type AudibleDomain, type DiscoveryConfig, type DiscoverySource } from '@bookorbit/types'

import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import EmailSegmented from '@/features/email/components/EmailSegmented.vue'
import ProviderBrandTile from '@/features/settings/metadata-preferences/components/ProviderBrandTile.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'

const props = defineProps<{ disabled: boolean }>()
const config = defineModel<DiscoveryConfig>({ required: true })
const { t } = useI18n()

const sources = computed(() =>
  (['audible', 'goodreads'] as const).map((key) => ({
    key,
    on: config.value[key].enabled,
    label: t(`discover.settings.${key}`),
    hint: key === 'goodreads' ? t('discoverAi.goodreadsHint') : t(`discover.settings.${key}Hint`),
  })),
)
const missing = computed(() => config.value.enabled && !sources.value.some(({ on }) => on))
const markets = AUDIBLE_DOMAINS.map((domain) => ({ value: domain, label: domain.replace('audible', '') }))

function toggle(key: DiscoverySource, enabled: boolean): void {
  config.value[key].enabled = enabled
}

function setMarket(domain: string | null): void {
  config.value.audible.domain = domain as AudibleDomain
}
</script>

<template>
  <section aria-labelledby="discovery-sources-title">
    <SettingsStrip title-id="discovery-sources-title" :title="t('discover.settings.sources')">
      <p v-if="missing" role="alert" class="text-xs text-destructive">{{ t('discover.settings.noSource') }}</p>
      <p v-else-if="config.enabled" class="shrink-0 text-xs text-muted-foreground tabular-nums">
        {{ t('discoverAi.onCount', { on: sources.filter(({ on }) => on).length, total: sources.length }) }}
      </p>
    </SettingsStrip>
    <div class="grid @min-[48rem]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <div
        v-for="(source, index) in sources"
        :key="source.key"
        class="min-w-0 border-border px-4 py-4 md:px-6 md:pb-5"
        :class="index ? 'border-t @min-[48rem]:border-s @min-[48rem]:border-t-0' : ''"
        :data-source="source.key"
      >
        <div class="flex items-center gap-3">
          <ProviderBrandTile :provider-key="source.key" :label="source.label" :enabled="source.on && !props.disabled" />
          <label :for="`discovery-${source.key}`" class="min-w-0 flex-1 cursor-pointer text-sm font-semibold text-foreground">{{
            source.label
          }}</label>
          <ToggleSwitch
            :id="`discovery-${source.key}`"
            :model-value="source.on"
            :disabled="props.disabled"
            :aria-describedby="`discovery-${source.key}-hint`"
            @update:model-value="toggle(source.key, $event)"
          />
        </div>
        <p :id="`discovery-${source.key}-hint`" class="settings-hint settings-prose mt-2.5">{{ source.hint }}</p>
        <div v-if="source.key === 'audible' && source.on" class="mt-4">
          <p class="mb-2 text-xs font-semibold text-foreground">{{ t('discover.settings.marketplace') }}</p>
          <EmailSegmented
            variant="chips"
            :model-value="config.audible.domain"
            :options="markets"
            :label="t('discover.settings.marketplace')"
            :disabled="props.disabled"
            data-testid="discovery-market"
            @update:model-value="setMarket"
          />
        </div>
      </div>
    </div>
  </section>
</template>
