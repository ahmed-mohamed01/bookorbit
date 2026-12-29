<script setup lang="ts">
// Fork: the signed-in user's own stored Lectern settings copies, each with its own Export and Delete.
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Download, Trash2 } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatDate } from '@/i18n/formatters'
import { formatBytes } from '@/lib/formatting'
import { deleteMyCopy, exportMyCopy, type StoredCopy } from '../api/my-copies'

const FOLDED_COUNT = 5

const props = defineProps<{ copies: StoredCopy[]; reload: () => Promise<void> }>()

const { t } = useI18n()
const exporting = ref(false)
const copyToDelete = ref<StoredCopy | null>(null)
const deleting = ref(false)
const showAll = ref(false)
let deletedIndex: number | null = null
const list = useTemplateRef<HTMLUListElement>('list')
const visible = computed(() => (showAll.value ? props.copies : props.copies.slice(0, FOLDED_COUNT)))

function when(copy: StoredCopy): string {
  return formatDate(new Date(copy.createdAt), { dateStyle: 'medium', timeStyle: 'short' })
}

function exportButtons(): HTMLButtonElement[] {
  return [...(list.value?.querySelectorAll<HTMLButtonElement>('[data-testid="stored-copy-export"]') ?? [])]
}

/** The button goes away, so keyboard focus moves to the first copy it revealed. */
async function unfold(): Promise<void> {
  showAll.value = true
  await nextTick()
  exportButtons()[FOLDED_COUNT]?.focus()
}

async function handleExport(copy: StoredCopy): Promise<void> {
  exporting.value = true
  try {
    await exportMyCopy(copy)
  } catch {
    toast.error(t('absorbSettingsSync.toast.exportFailed'))
  } finally {
    exporting.value = false
  }
}

function askDelete(copy: StoredCopy): void {
  copyToDelete.value = copy
}

function cancelDelete(): void {
  copyToDelete.value = null
}

/** The deleted row takes the focused button with it, so focus moves to a neighbour unless it went elsewhere. */
async function keepFocus(): Promise<void> {
  await nextTick()
  if (deletedIndex === null || (document.activeElement && document.activeElement !== document.body)) return
  const buttons = exportButtons()
  buttons[Math.min(deletedIndex, buttons.length - 1)]?.focus()
}

async function handleDelete(): Promise<void> {
  const copy = copyToDelete.value
  if (copy?.id == null) return
  deleting.value = true
  deletedIndex = null
  try {
    await deleteMyCopy(copy.id)
    deletedIndex = visible.value.indexOf(copy)
  } catch {
    toast.error(t('absorbSettingsSync.toast.deleteFailed'))
  } finally {
    deleting.value = false
    copyToDelete.value = null
  }
  // Outside the dialog's busy state: a slow list must not keep it locked. After a failure the copy may be gone too.
  await props.reload()
  await keepFocus()
}
</script>

<template>
  <div>
    <ul ref="list" class="divide-y divide-border">
      <li
        v-for="(copy, index) in visible"
        :key="copy.id ?? 'latest'"
        class="flex items-center justify-between gap-2 px-4 py-2.5 sm:gap-4 md:px-6"
        data-testid="stored-copy"
      >
        <div class="min-w-0">
          <p class="text-sm">{{ when(copy) }}</p>
          <p class="mt-0.5 text-xs wrap-anywhere text-muted-foreground">
            {{ copy.deviceName ?? t('absorbSettingsSync.unknownDevice') }} · {{ formatBytes(copy.bytes) }}
            <template v-if="index === 0"> · {{ t('absorbSettingsSync.latest') }}</template>
          </p>
        </div>
        <div class="flex shrink-0 items-center sm:gap-2">
          <Button
            v-if="index > 0"
            size="icon-sm"
            variant="ghost"
            type="button"
            :aria-label="t('absorbSettingsSync.deleteCopy', { when: when(copy) })"
            data-testid="stored-copy-delete"
            @click="askDelete(copy)"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            type="button"
            :disabled="exporting"
            :aria-label="t('absorbSettingsSync.exportCopy', { when: when(copy) })"
            data-testid="stored-copy-export"
            @click="handleExport(copy)"
          >
            <Download class="size-3.5" aria-hidden="true" />
            {{ t('absorbSettingsSync.export') }}
          </Button>
        </div>
      </li>
      <li v-if="visible.length < copies.length" class="px-1 py-2 md:px-3">
        <Button size="sm" variant="ghost" type="button" data-testid="stored-copy-show-all" @click="unfold">
          {{ t('absorbSettingsSync.showAll', { count: copies.length }) }}
        </Button>
      </li>
    </ul>
    <ConfirmDialog
      :open="copyToDelete !== null"
      :title="t('absorbSettingsSync.deleteDialog.title')"
      :description="t('absorbSettingsSync.deleteDialog.description', { when: copyToDelete ? when(copyToDelete) : '' })"
      :confirm-label="t('absorbSettingsSync.deleteDialog.confirm')"
      :busy="deleting"
      @confirm="handleDelete"
      @cancel="cancelDelete"
      @close-auto-focus="keepFocus"
    />
  </div>
</template>
