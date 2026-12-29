<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ChevronDown } from '@lucide/vue'

// Taller than it looks: the margins give the tap area its 44 px without adding height to the card.
defineProps<{ open: boolean; of: string }>()
const emit = defineEmits<{ toggle: [] }>()
const { t } = useI18n()

function handleToggle() {
  emit('toggle')
}
</script>

<template>
  <button
    type="button"
    class="-my-3 -me-2 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-end gap-0.5 rounded-md px-2 text-[13px] font-semibold text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    :aria-expanded="open"
    :aria-label="t(open ? 'recommendations.opinions.lessOf' : 'recommendations.opinions.moreOf', { name: of })"
    @click="handleToggle"
  >
    {{ t(open ? 'recommendations.opinions.less' : 'recommendations.opinions.more') }}
    <ChevronDown :size="16" :class="{ 'rotate-180': open }" aria-hidden="true" />
  </button>
</template>
