<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { SHOWN_FACTS, type ProfileCard, type ProfileFact, type ProfileSection } from '../lib/story-guide-card'
import type { StoryGuideView } from '../lib/story-guide-view'
import { useProfileCardState } from '../composables/useProfileCardState'
import StoryGuideFactInfo from './StoryGuideFactInfo.vue'
import StoryGuideMentionText from './StoryGuideMentionText.vue'
import { ENTRY_LINK_CLASS } from '../lib/story-guide-mentions'

type RowKind = 'ability' | 'linkedName' | 'link' | 'plain'

const props = defineProps<{ card: ProfileCard; view: StoryGuideView }>()
const emit = defineEmits<{ open: [key: string] }>()
const { t } = useI18n()
const { isFolded, toggleFold, isExpanded, toggleAll, visibleFacts, isLineOpen, toggleLine } = useProfileCardState()

function rowKind(section: ProfileSection, fact: ProfileFact): RowKind {
  if (section.style === 'status') return fact.name ? 'ability' : 'plain'
  if (!fact.link) return 'plain'
  return fact.name ? 'linkedName' : 'link'
}

const sections = computed(() =>
  props.card.sections.map((section) => ({
    section,
    rows: visibleFacts(section).map((fact) => ({ fact, kind: rowKind(section, fact) })),
  })),
)

function allLabel(section: ProfileSection) {
  return isExpanded(section)
    ? t('book.detail.storyGuideTab.profile.showFewer')
    : t('book.detail.storyGuideTab.profile.showAll', { count: section.facts.length })
}

function fullText(fact: ProfileFact) {
  return fact.name ? t('book.detail.storyGuideTab.profile.namedFact', { name: fact.name, detail: fact.detail }) : fact.detail
}

function openLink(fact: ProfileFact) {
  if (fact.link) emit('open', fact.link)
}
</script>

<template>
  <div class="space-y-4" data-testid="story-guide-profile">
    <section v-for="{ section, rows } in sections" :key="section.id" :data-testid="`story-guide-profile-${section.id}`">
      <div :class="section.style === 'status' ? 'rounded-lg border border-border' : undefined">
        <button
          type="button"
          class="flex w-full items-center gap-1 text-start text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
          :class="section.style === 'status' ? 'px-2.5 py-1.5' : 'mb-1.5'"
          :aria-expanded="!isFolded(section.id)"
          :aria-controls="`story-guide-profile-body-${section.id}`"
          :data-testid="`story-guide-profile-fold-${section.id}`"
          @click="toggleFold(section.id)"
        >
          <ChevronRight v-if="isFolded(section.id)" class="size-3.5 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 truncate">{{ section.label }}</span>
        </button>
        <div
          v-if="!isFolded(section.id)"
          :id="`story-guide-profile-body-${section.id}`"
          class="text-[13.5px]/[1.5]"
          :class="{ 'px-2.5 pb-2': section.style === 'status' }"
        >
          <ul class="list-disc space-y-1 ps-5">
            <li v-for="{ fact, kind } in rows" :key="fact.key" class="break-words">
              <template v-if="kind === 'ability'">
                <button
                  type="button"
                  class="text-start hover:underline"
                  :aria-expanded="isLineOpen(section, fact)"
                  @click="toggleLine(section, fact)"
                >
                  {{ fact.name }}
                </button>
                <p v-if="isLineOpen(section, fact)" class="text-muted-foreground" data-testid="story-guide-profile-detail">{{ fact.detail }}</p>
              </template>
              <i18n-t v-else-if="kind === 'linkedName'" keypath="book.detail.storyGuideTab.profile.namedFact" scope="global">
                <template #name>
                  <button type="button" :class="ENTRY_LINK_CLASS" @click="openLink(fact)">{{ fact.name }}</button>
                </template>
                <template #detail>{{ fact.detail }}</template>
              </i18n-t>
              <button v-else-if="kind === 'link'" type="button" class="text-start" :class="ENTRY_LINK_CLASS" @click="openLink(fact)">
                {{ fact.detail }}
              </button>
              <template v-else><StoryGuideMentionText :text="fullText(fact)" /></template>
              <span v-if="fact.stage" class="ms-1 rounded border border-border px-1 text-[10px] text-muted-foreground">{{ fact.stage }}</span>
              <StoryGuideFactInfo v-if="fact.info" :info="fact.info" />
            </li>
          </ul>
          <button
            v-if="section.facts.length > SHOWN_FACTS"
            type="button"
            class="mt-1.5 text-xs font-medium text-primary hover:underline"
            :data-testid="`story-guide-profile-all-${section.id}`"
            @click="toggleAll(section)"
          >
            {{ allLabel(section) }}
          </button>
        </div>
      </div>
    </section>

    <section v-for="text in card.texts" :key="text.id" :data-testid="`story-guide-profile-${text.id}`">
      <button
        type="button"
        class="mb-1.5 flex w-full items-baseline gap-1 text-start text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
        :aria-expanded="!isFolded(text.id)"
        :aria-controls="`story-guide-profile-body-${text.id}`"
        :data-testid="`story-guide-profile-fold-${text.id}`"
        @click="toggleFold(text.id)"
      >
        <ChevronRight v-if="isFolded(text.id)" class="size-3.5 shrink-0 self-center" aria-hidden="true" />
        <ChevronDown v-else class="size-3.5 shrink-0 self-center" aria-hidden="true" />
        {{ text.label }}
        <span class="ms-auto max-w-[60%] truncate font-normal normal-case tracking-normal">{{ view.chapterTitle(text.s) }}</span>
      </button>
      <p v-if="!isFolded(text.id)" :id="`story-guide-profile-body-${text.id}`" class="text-[13.5px]/[1.5]">
        <StoryGuideMentionText :text="text.text" /><StoryGuideFactInfo v-if="text.info" :info="text.info" />
      </p>
    </section>
  </div>
</template>
