<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMentionLinks } from '../composables/useMentionLinks'
import { openingParts, type ProfileIntro } from '../lib/story-guide-card'
import StoryGuideFactInfo from './StoryGuideFactInfo.vue'
import StoryGuideMentionText from './StoryGuideMentionText.vue'

const props = defineProps<{ description?: ProfileIntro | null }>()
const { t } = useI18n()
const links = useMentionLinks()
const parts = computed(() => {
  const context = links()
  const linked = new Set<string>()
  return (props.description ? openingParts(props.description) : []).map((part) => {
    const alreadyLinked = [...linked]
    for (const { key } of context?.view.mentions(part.text, context.self, alreadyLinked) ?? []) {
      if (key) linked.add(key)
    }
    return { ...part, linked: alreadyLinked }
  })
})

// A word joiner keeps the button with the sentence ending, including in scripts without spaces.
const wordJoiner = '\u2060'
</script>

<template>
  <p class="wrap-anywhere">
    <template v-for="({ text, info, linked }, index) in parts" :key="index">
      <template v-if="index">{{ ' ' }}</template><StoryGuideMentionText :text="text" :linked="linked" /><template v-if="info"
        ><span aria-hidden="true" class="before:content-[attr(data-joiner)]" :data-joiner="wordJoiner"></span><StoryGuideFactInfo :info="info"
      /></template>
    </template>
    <template v-if="!description">{{ t('book.detail.storyGuideTab.noProfile') }}</template>
  </p>
</template>
