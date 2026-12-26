<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BookRequestMediaKind, RequestDestination } from '@bookorbit/types'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useRequestDestinationDefault } from '@/features/book-requests/composables/useRequestDestinationDefault'
import type { DestinationPrompt } from '../composables/useDiscoverDestinations'

const props = defineProps<{ prompt: DestinationPrompt }>()
const emit = defineEmits<{
  confirm: [destinations: Partial<Record<BookRequestMediaKind, RequestDestination>>]
  cancel: []
  closeAutoFocus: [event: Event]
}>()
const { t } = useI18n()
const id = useId()
const { resolveDestination } = useRequestDestinationDefault()
const chosen = reactive<Partial<Record<BookRequestMediaKind, RequestDestination>>>({})
const fields = computed(() =>
  props.prompt.kinds.map((kind) => {
    const destination = chosen[kind]
    return {
      kind,
      libraryId: destination?.libraryId ?? null,
      folderId: destination?.folderId ?? null,
      folders: props.prompt.libraries.find((library) => library.id === destination?.libraryId)?.folders ?? [],
    }
  }),
)
const ready = computed(() => fields.value.every(({ libraryId }) => libraryId !== null))

function handleLibrary(kind: BookRequestMediaKind, event: Event) {
  const libraryId = Number((event.target as HTMLSelectElement).value) || null
  chosen[kind] = resolveDestination(props.prompt.libraries, { libraryId, folderId: null }, kind)
}

function handleFolder(kind: BookRequestMediaKind, event: Event) {
  const destination = chosen[kind]
  if (destination) destination.folderId = Number((event.target as HTMLSelectElement).value) || null
}

function handleConfirm() {
  if (ready.value) emit('confirm', chosen)
}

function handleCancel() {
  emit('cancel')
}

function handleCloseFocus(event: Event) {
  emit('closeAutoFocus', event)
}
</script>

<template>
  <ConfirmDialog
    open
    :title="t('recommendations.destinationTitle')"
    :description="t('recommendations.destinationDescription')"
    :confirm-label="t('bookRequests.search.request')"
    :confirm-disabled="!ready"
    :destructive="false"
    @confirm="handleConfirm"
    @cancel="handleCancel"
    @close-auto-focus="handleCloseFocus"
  >
    <div v-for="{ kind, libraryId, folderId, folders } in fields" :key="kind" class="mt-3 space-y-2">
      <label :for="`${id}-${kind}`" class="text-sm font-medium">{{ t(`recommendations.formats.${kind}`) }}</label>
      <select
        :id="`${id}-${kind}`"
        :value="libraryId ?? ''"
        class="w-full rounded-md border border-input bg-card px-2 py-1.5 text-sm [@media(pointer:coarse)]:min-h-11"
        @change="handleLibrary(kind, $event)"
      >
        <option value="">{{ t('bookRequests.search.libraryChoose') }}</option>
        <option v-for="library in prompt.libraries" :key="library.id" :value="library.id">{{ library.name }}</option>
      </select>
      <template v-if="folders.length > 1">
        <label :for="`${id}-${kind}-folder`" class="text-sm">{{ t('bookRequests.search.folderLabel') }}</label>
        <select
          :id="`${id}-${kind}-folder`"
          :value="folderId ?? ''"
          class="w-full rounded-md border border-input bg-card px-2 py-1.5 text-sm [@media(pointer:coarse)]:min-h-11"
          @change="handleFolder(kind, $event)"
        >
          <option v-for="folder in folders" :key="folder.id" :value="folder.id">{{ folder.path }}</option>
        </select>
      </template>
    </div>
  </ConfirmDialog>
</template>
