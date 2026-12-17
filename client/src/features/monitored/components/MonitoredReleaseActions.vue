<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Check, Loader2 } from '@lucide/vue'
import { NotificationType, Permission, type MonitoredFormat, type NotificationItem } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { requestMonitoredWork } from '../api/monitored'
import { monitoredErrorText } from '../lib/api-error'

const props = defineProps<{ notification: NotificationItem }>()

const { t } = useI18n()
const { hasPermission } = usePermissions()

const releaseRequest = computed(() => {
  const meta = props.notification.meta
  if (props.notification.type !== NotificationType.MonitoredReleaseAvailable || !hasPermission(Permission.BookRequestAccess)) return null
  if (typeof meta?.workId !== 'string' || !Array.isArray(meta.formats)) return null
  const formats = meta.formats.filter((format): format is MonitoredFormat => format === 'ebook' || format === 'audiobook')
  return formats.length > 0 ? { workId: meta.workId, formats } : null
})
const requestStates = ref<Partial<Record<MonitoredFormat, 'pending' | 'requested'>>>({})

function requestLabel(format: MonitoredFormat): string {
  return format === 'ebook' ? t('notifications.request.ebook') : t('notifications.request.audiobook')
}

async function handleRequest(format: MonitoredFormat) {
  const target = releaseRequest.value
  if (target === null || requestStates.value[format]) return
  requestStates.value = { ...requestStates.value, [format]: 'pending' }
  try {
    const work = await requestMonitoredWork(target.workId, { format, autoDownload: true })
    requestStates.value = { ...requestStates.value, [format]: work.requestIds[format] !== undefined ? 'requested' : undefined }
  } catch (cause) {
    toast.error(monitoredErrorText(cause, t('notifications.requestFailed')))
    requestStates.value = { ...requestStates.value, [format]: undefined }
  }
}
</script>

<template>
  <div v-if="releaseRequest !== null" class="flex flex-wrap items-center gap-1 pb-2 ps-10.5 pe-4">
    <Button
      v-for="format in releaseRequest.formats"
      :key="format"
      type="button"
      variant="outline"
      size="sm"
      class="h-7 gap-1 px-2 text-xs"
      :disabled="requestStates[format] !== undefined"
      :data-testid="`notification-request-${format}`"
      @click="handleRequest(format)"
    >
      <Loader2 v-if="requestStates[format] === 'pending'" :size="13" class="animate-spin" aria-hidden="true" />
      <Check v-else-if="requestStates[format] === 'requested'" :size="13" aria-hidden="true" />
      {{ requestStates[format] === 'requested' ? t('notifications.requested') : requestLabel(format) }}
    </Button>
  </div>
</template>
