<script setup lang="ts">
// Fork: the switch that turns Discovery on for the whole server.
import { useI18n } from 'vue-i18n'
import type { DiscoveryConfig } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'

defineProps<{ disabled: boolean }>()
const config = defineModel<DiscoveryConfig>({ required: true })
const { t } = useI18n()
</script>

<template>
  <div class="flex items-start justify-between gap-6 px-4 py-4 md:px-6">
    <div class="min-w-0">
      <label for="discovery-enabled" class="cursor-pointer text-sm font-semibold text-foreground">{{ t('discover.settings.enable') }}</label>
      <p id="discovery-enabled-hint" class="settings-hint max-w-[80ch]">{{ t('discover.admin') }}</p>
    </div>
    <ToggleSwitch id="discovery-enabled" v-model="config.enabled" :disabled="disabled" aria-describedby="discovery-enabled-hint" />
  </div>
</template>
