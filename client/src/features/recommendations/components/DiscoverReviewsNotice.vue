<script setup lang="ts">
// Fork: tells a reader, once, that their book notes are sent to the server's AI. Nothing is sent before it was seen.
import { shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useDocumentVisibility, useIntersectionObserver } from '@vueuse/core'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'

defineProps<{ busy: boolean }>()
const emit = defineEmits<{ seen: []; accept: []; decline: [] }>()

const { t } = useI18n()
const textId = useId()
const root = useTemplateRef<HTMLElement>('root')
const visibility = useDocumentVisibility()
const inView = shallowRef(false)
useIntersectionObserver(root, (entries) => {
  inView.value = entries.some((entry) => entry.isIntersecting)
})
watch([inView, visibility], ([seen, state]) => {
  if (seen && state === 'visible') emit('seen')
})

function handleAccept() {
  emit('accept')
}
function handleDecline() {
  emit('decline')
}
</script>

<template>
  <section
    ref="root"
    data-discover-reviews-notice
    :aria-labelledby="textId"
    class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
  >
    <p :id="textId" class="min-w-60 flex-1">{{ t('recommendations.taste.reviewsNotice') }}</p>
    <div class="flex gap-2">
      <Button type="button" variant="outline" size="sm" class="max-[699px]:min-h-11" :disabled="busy" @click="handleDecline">
        {{ t('recommendations.taste.reviewsNoticeOff') }}
      </Button>
      <Button type="button" size="sm" class="max-[699px]:min-h-11" :disabled="busy" @click="handleAccept">
        {{ t('recommendations.taste.reviewsNoticeOk') }}
      </Button>
    </div>
  </section>
</template>
