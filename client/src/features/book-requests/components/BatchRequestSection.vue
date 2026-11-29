<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2 } from '@lucide/vue'
import { Permission } from '@bookorbit/types'
import type { BatchUnitView, BookRequestItem } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import BatchUnitList from './BatchUnitList.vue'
import { useBatchGrab } from '../composables/useBatchGrab'
import { useBookRequestProgress } from '../composables/useBookRequestProgress'
import { useCoalescedRefresh } from '../composables/useCoalescedRefresh'

const props = defineProps<{ request: BookRequestItem; canFulfil: boolean }>()

const CHANGE_REFRESH_WINDOW_MS = 400

const { t } = useI18n()
const { hasPermission } = usePermissions()
const canManageFn = () => hasPermission(Permission.ManageBookRequests)
const { fetchUnits, retry, retrying } = useBatchGrab(canManageFn)
const { onRequestsChanged } = useBookRequestProgress()

const units = ref<BatchUnitView[]>([])
const canRetry = computed(() => props.canFulfil && props.request.status === 'failed')

/** A batch lands unit by unit, so the list is read again on every change broadcast, not only on a status move. */
async function syncUnits(): Promise<void> {
  const id = props.request.id
  const fetched = await fetchUnits(id)
  if (props.request.id === id) units.value = fetched
}

watch(
  () => props.request.id,
  () => {
    units.value = []
    void syncUnits()
  },
  { immediate: true },
)

onRequestsChanged(useCoalescedRefresh(syncUnits, CHANGE_REFRESH_WINDOW_MS))

async function handleRetry() {
  const reason = await retry(props.request.id)
  if (reason !== null) toast.error(t('bookRequests.batch.retry.failed'), reason ? { description: reason } : undefined)
}
</script>

<template>
  <div v-if="canRetry" class="space-y-1.5">
    <Button variant="outline" size="sm" :disabled="retrying" @click="handleRetry">
      <Loader2 v-if="retrying" :size="14" class="animate-spin" aria-hidden="true" />
      {{ t('bookRequests.batch.retry.button') }}
    </Button>
    <p class="text-xs text-muted-foreground">{{ t('bookRequests.batch.retry.help') }}</p>
    <p v-if="request.batch?.discarded" class="text-xs text-muted-foreground">
      {{ t('bookRequests.batch.retry.discarded', { count: request.batch.discarded }) }}
    </p>
  </div>

  <BatchUnitList v-if="units.length" :units="units" />
</template>
