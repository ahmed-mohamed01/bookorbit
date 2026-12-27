<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bookmark, BookOpen, Clock, Loader2, ThumbsDown, ThumbsUp, WandSparkles } from '@lucide/vue'
import type { DiscoverItem } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useDiscoverSaveToggle } from '../composables/useDiscoverSaved'
import { discoverBookAction } from '../lib/discover-book-action'

// One main button and matching icon buttons, as on the book page. Today's pick and the details panel share it.
const props = defineProps<{
  book: DiscoverItem
  canRequest: boolean
  busy: boolean
  submitting: boolean
  /** On a blurred cover, where the theme's own surfaces would not read. */
  media?: boolean
  showLike?: boolean
  liked?: boolean
  liking?: boolean
}>()
const emit = defineEmits<{ request: [book: DiscoverItem]; dismiss: []; like: [] }>()
const { t } = useI18n()
const { isSaved, isSaving, toggle } = useDiscoverSaveToggle()
const saved = computed(() => !!isSaved(props.book))
const action = computed(() => discoverBookAction(props.book, props.canRequest))
const surface = computed(() =>
  props.media
    ? 'border-cover-chip-foreground/35 bg-cover-chip text-cover-chip-foreground hover:bg-cover-chip-foreground/20 hover:text-cover-chip-foreground dark:border-cover-chip-foreground/35 dark:bg-cover-chip dark:hover:bg-cover-chip-foreground/20'
    : '',
)
const main = 'min-w-32 cursor-pointer max-[699px]:flex-1 [@media(pointer:coarse)]:h-11'
const icon = computed(() => ['cursor-pointer [@media(pointer:coarse)]:size-11', surface.value])

function handleRequest() {
  emit('request', props.book)
}
function handleSave() {
  void toggle(props.book)
}
function handleDismiss() {
  emit('dismiss')
}
function handleLike() {
  emit('like')
}
</script>

<template>
  <div class="flex items-center gap-2" data-discover-actions>
    <Button v-if="action?.kind === 'open'" as-child :class="main">
      <RouterLink :to="{ name: 'book-detail', params: { bookId: action.bookId } }" :aria-label="t('recommendations.openBook', { title: book.title })">
        <BookOpen aria-hidden="true" />{{ t('recommendations.open') }}
      </RouterLink>
    </Button>
    <Button v-else-if="action?.kind === 'requested'" variant="outline" disabled :class="[main, surface, 'disabled:opacity-100']">
      <Clock class="text-warning" aria-hidden="true" />{{ t('recommendations.requested') }}
    </Button>
    <Button
      v-else-if="action?.kind === 'request'"
      :class="main"
      :disabled="busy || submitting"
      :aria-label="t(action.labelKey, { title: book.title })"
      @click="handleRequest"
    >
      <Loader2 v-if="submitting" class="motion-safe:animate-spin" aria-hidden="true" />
      <WandSparkles v-else aria-hidden="true" />{{ t('bookRequests.search.request') }}
    </Button>

    <Tooltip>
      <TooltipTrigger as-child>
        <Button
          variant="outline"
          size="icon"
          :class="icon"
          :aria-label="t(saved ? 'recommendations.saved.remove' : 'recommendations.saved.add', { title: book.title })"
          :aria-pressed="saved"
          :disabled="isSaving(book)"
          @click="handleSave"
        >
          <Bookmark :class="saved && 'fill-current text-primary'" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{{ t(saved ? 'recommendations.saved.remove' : 'recommendations.saved.add', { title: book.title }) }}</TooltipContent>
    </Tooltip>
    <Tooltip>
      <TooltipTrigger as-child>
        <Button
          variant="outline"
          size="icon"
          :class="icon"
          :aria-label="t('recommendations.dismissBook', { title: book.title })"
          :disabled="submitting"
          @click="handleDismiss"
        >
          <ThumbsDown aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{{ t('recommendations.notInterested') }}</TooltipContent>
    </Tooltip>
    <Tooltip v-if="showLike">
      <TooltipTrigger as-child>
        <Button
          variant="outline"
          size="icon"
          :class="icon"
          :aria-label="t('recommendations.likeBook', { title: book.title })"
          :aria-pressed="liked"
          :disabled="liking"
          @click="handleLike"
        >
          <ThumbsUp :class="liked && 'fill-current text-primary'" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{{ t('recommendations.moreLikeThis') }}</TooltipContent>
    </Tooltip>
  </div>
</template>
