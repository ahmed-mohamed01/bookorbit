<script setup lang="ts">
// Fork: one Discovery section that shares the stored config, until that config is there.
import { useI18n } from 'vue-i18n'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'

defineProps<{ ready: boolean; failed: boolean }>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()

function retry(): void {
  emit('retry')
}
</script>

<template>
  <div v-if="!ready" class="px-4 py-4 md:px-6">
    <SettingsLoadState :error="failed ? t('discover.settings.loadFailed') : null" @retry="retry" />
  </div>
  <slot v-else />
</template>
