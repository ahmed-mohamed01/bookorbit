<script setup lang="ts">
import { computed } from 'vue'
import { Bookmark } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useDiscoverSaveToggle, type DiscoverSaveTarget } from '../composables/useDiscoverSaved'

const props = defineProps<{ item: DiscoverSaveTarget }>()
const { t } = useI18n()
const { isSaved, isSaving, toggle } = useDiscoverSaveToggle()
const saved = computed(() => isSaved(props.item))
const label = computed(() => t(saved.value ? 'recommendations.saved.remove' : 'recommendations.saved.add', { title: props.item.title }))

function handleToggle() {
  void toggle(props.item)
}
</script>

<template>
  <button
    type="button"
    class="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 [@media(pointer:coarse)]:size-11"
    :class="saved ? 'text-primary' : 'text-muted-foreground'"
    :aria-label="label"
    :title="label"
    :aria-pressed="!!saved"
    :disabled="isSaving(item)"
    @click="handleToggle"
  >
    <Bookmark :size="16" :class="saved && 'fill-current'" aria-hidden="true" />
  </button>
</template>
