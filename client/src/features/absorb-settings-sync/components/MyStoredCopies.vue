<script setup lang="ts">
// Fork: Settings › Fork settings › Lectern for a user without the admin permission: only their own stored copies.
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { useMyCopies } from '../composables/useMyCopies'
import StoredCopyList from './StoredCopyList.vue'

const { t } = useI18n()
const { copies, status, busy, load } = useMyCopies()

onMounted(() => void load())
</script>

<template>
  <section
    aria-labelledby="fork-my-stored-copies"
    class="overflow-clip rounded-lg border border-border bg-card shadow-xs"
    data-testid="my-stored-copies"
  >
    <SettingsStrip class="border-t-0" title-id="fork-my-stored-copies" :title="t('absorbSettingsSync.mine.heading')" />
    <div v-if="status === 'loading'" class="flex justify-center py-8" role="status" :aria-label="t('common.loading')">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>
    <div v-else-if="status === 'failed'" class="flex flex-wrap items-center gap-3 px-4 py-6 md:px-6" role="alert">
      <p class="text-sm text-destructive">{{ t('absorbSettingsSync.mine.loadFailed') }}</p>
      <Button size="sm" variant="outline" type="button" :disabled="busy" data-testid="my-stored-copies-retry" @click="load">{{
        t('common.retry')
      }}</Button>
    </div>
    <p v-else-if="status === 'disabled'" class="px-4 py-8 text-center text-sm text-muted-foreground md:px-6">
      {{ t('absorbSettingsSync.mine.disabled') }}
    </p>
    <p v-else-if="copies.length === 0" class="px-4 py-8 text-center text-sm text-muted-foreground md:px-6">
      {{ t('absorbSettingsSync.mine.empty') }}
    </p>
    <StoredCopyList v-else :copies="copies" :reload="load" />
  </section>
</template>
