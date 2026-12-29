<script setup lang="ts">
// Fork: what a settings page shows instead of its form until the stored values are there. Never an
// empty form: it would read as if the setup were gone.
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'

defineProps<{ /** Set once loading failed. */ error?: string | null }>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()

function retry(): void {
  emit('retry')
}
</script>

<template>
  <div v-if="error" role="alert" class="settings-error-state flex items-center justify-between gap-3">
    {{ error }}
    <Button variant="outline" size="sm" type="button" @click="retry">{{ t('common.retry') }}</Button>
  </div>
  <p v-else role="status" class="settings-loading-state">{{ t('common.loading') }}</p>
</template>
