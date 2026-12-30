<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Info } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useStoryGuideInfoBox } from '../composables/useStoryGuideInfoBoxes'
import { factPlaceKey, useStoryGuidePeek } from '../composables/useStoryGuidePeek'
import type { FactInfo, FactPlace } from '../lib/story-guide-series'
import StoryGuideFactPlace from './StoryGuideFactPlace.vue'

const props = defineProps<{ info: FactInfo }>()
const { t } = useI18n()
const peek = useStoryGuidePeek()
const markOpen = useStoryGuideInfoBox()
const routes = shallowRef(new Map<string, RouteLocationRaw>())

const label = computed(() =>
  props.info.fact
    ? t('book.detail.storyGuideTab.profile.factInfo.openFor', { fact: props.info.fact })
    : t('book.detail.storyGuideTab.profile.factInfo.open'),
)

function placesOf({ cause, first, again, evidence }: FactInfo): FactPlace[] {
  return [
    ...(cause?.where ? [cause.where] : []),
    ...(first ? [first] : []),
    ...(again ?? []),
    ...(evidence ?? []).flatMap(({ where }) => (where ? [where] : [])),
  ]
}

async function handleOpen(open: boolean) {
  markOpen(open)
  if (open) routes.value = await peek.routes(placesOf(props.info))
}

function routeOf(place: FactPlace): RouteLocationRaw | undefined {
  return routes.value.get(factPlaceKey(place))
}
</script>

<template>
  <Popover @update:open="handleOpen">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="relative -my-1 ms-0.5 inline-flex size-6 items-center justify-center rounded align-middle text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
        :aria-label="label"
        data-testid="story-guide-fact-info"
      >
        <Info class="size-3.5" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent
      align="start"
      class="w-72 max-w-[calc(100vw-2rem)] space-y-2.5 p-3 text-xs/[1.45] wrap-anywhere"
      data-testid="story-guide-fact-info-box"
    >
      <div v-for="({ text, where }, index) in info.evidence" :key="index">
        <p>{{ text }}</p>
        <StoryGuideFactPlace v-if="where" :place="where" :to="routeOf(where)" />
      </div>
      <div v-if="info.cause">
        <p class="font-semibold">{{ t('book.detail.storyGuideTab.profile.factInfo.cause') }}</p>
        <p>{{ info.cause.text }}</p>
        <StoryGuideFactPlace v-if="info.cause.where" :place="info.cause.where" :to="routeOf(info.cause.where)" />
      </div>
      <div v-if="info.first">
        <p class="font-semibold">{{ t('book.detail.storyGuideTab.profile.factInfo.first') }}</p>
        <StoryGuideFactPlace :place="info.first" :to="routeOf(info.first)" />
      </div>
      <div v-if="info.again">
        <p class="font-semibold">{{ t('book.detail.storyGuideTab.profile.factInfo.again') }}</p>
        <StoryGuideFactPlace v-for="place in info.again" :key="place.label" :place="place" :to="routeOf(place)" />
      </div>
    </PopoverContent>
  </Popover>
</template>
