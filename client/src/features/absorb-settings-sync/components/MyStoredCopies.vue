<script setup lang="ts">
// Fork: Settings › Fork settings for a user without the admin permission: only their own stored copies.
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { useMyCopies } from '../composables/useMyCopies'
import StoredCopyList from './StoredCopyList.vue'

const { t } = useI18n()
const { copies, status, busy, load } = useMyCopies()

onMounted(() => void load())
</script>

<template>
  <section class="space-y-3" aria-labelledby="fork-my-stored-copies" data-testid="my-stored-copies">
    <h3 id="fork-my-stored-copies" class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
      {{ t('absorbSettingsSync.mine.heading') }}
    </h3>
    <div v-if="status === 'loading'" class="flex justify-center py-4" role="status" :aria-label="t('common.loading')">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>
    <div v-else-if="status === 'failed'" class="flex flex-wrap items-center gap-3" role="alert">
      <p class="text-sm text-destructive">{{ t('absorbSettingsSync.mine.loadFailed') }}</p>
      <Button size="sm" variant="outline" type="button" :disabled="busy" data-testid="my-stored-copies-retry" @click="load">{{
        t('common.retry')
      }}</Button>
    </div>
    <p v-else-if="status === 'disabled'" class="text-sm text-muted-foreground">{{ t('absorbSettingsSync.mine.disabled') }}</p>
    <p v-else-if="copies.length === 0" class="text-sm text-muted-foreground">{{ t('absorbSettingsSync.mine.empty') }}</p>
    <StoredCopyList v-else :copies="copies" :reload="load" class="rounded-lg border border-border bg-card shadow-xs" />
  </section>
</template>
