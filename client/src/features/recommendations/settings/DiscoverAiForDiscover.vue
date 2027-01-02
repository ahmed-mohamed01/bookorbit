<script setup lang="ts">
// Fork: what the Discover AI feature is set to, and the page that changes it.
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'

import { useDiscoverAiFeature } from '../composables/useDiscoverAiFeature'
const { t } = useI18n()
const { state, failed, load } = useDiscoverAiFeature()
</script>

<template>
  <div class="border-t border-border px-4 py-4 md:px-6" data-testid="discover-ai-for-discover">
    <SettingsLoadState v-if="state === null" :error="failed ? t('discoverAi.aiForDiscover.loadFailed') : null" @retry="load" />
    <div v-else class="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div class="min-w-0">
        <p class="settings-label">{{ t('discoverAi.aiForDiscover.label') }}</p>
        <p class="settings-hint settings-prose">
          {{ t('discoverAi.aiForDiscover.help') }}
          <RouterLink
            :to="{ name: 'settings-admin-ai' }"
            class="rounded-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >{{ t('discoverAi.aiForDiscover.link') }}</RouterLink
          >
        </p>
      </div>
      <span
        class="shrink-0 text-sm font-medium"
        :class="state === 'on' ? 'text-foreground' : 'text-muted-foreground'"
        data-testid="discover-ai-for-discover-state"
        >{{ t(`discoverAi.aiForDiscover.${state}`) }}</span
      >
    </div>
  </div>
</template>
