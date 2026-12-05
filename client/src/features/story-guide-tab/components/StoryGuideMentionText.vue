<script setup lang="ts">
import { computed } from 'vue'
import { useMentionLinks } from '../composables/useMentionLinks'
import { ENTRY_LINK_CLASS } from '../lib/story-guide-mentions'

const props = defineProps<{ text: string; linked?: string[] }>()
const links = useMentionLinks()
const parts = computed(() => {
  const context = links()
  return context ? context.view.mentions(props.text, context.self, props.linked) : [{ text: props.text }]
})

function open(key: string) {
  links()?.open(key)
}
</script>

<template>
  <template v-for="(part, index) in parts" :key="index"
    ><button
      v-if="part.key"
      type="button"
      class="inline text-start focus-visible:rounded-sm focus-visible:outline-ring"
      :class="ENTRY_LINK_CLASS"
      data-testid="story-guide-mention"
      @click="open(part.key)"
    >
      {{ part.text }}</button
    ><template v-else>{{ part.text }}</template></template
  >
</template>
