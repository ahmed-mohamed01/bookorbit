<script setup lang="ts">
// Fork: the card of one settings page: its sections, then the save bar that stays in view.
import { ref } from 'vue'
import FieldRulesSaveBar from '@/features/settings/metadata-preferences/components/FieldRulesSaveBar.vue'
import { useLeaveWarning } from './useLeaveWarning'

const props = defineProps<{
  unsaved: number
  /** What the save button names, as in "Save Watchlist". */
  name: string
  saving: boolean
  /** Set while a field holds a value that cannot be saved. */
  invalid?: boolean
  /** Why Save is blocked, shown in the save bar by the page that knows the reason. */
  blockedReason?: string
}>()

const emit = defineEmits<{ save: []; discard: [] }>()
const form = ref<HTMLFormElement | null>(null)

useLeaveWarning(() => props.unsaved > 0)

function save(): void {
  if (form.value && !form.value.reportValidity()) return
  if (props.unsaved > 0 && !props.saving && !props.invalid) emit('save')
}

function discard(): void {
  emit('discard')
}
</script>

<template>
  <!-- overflow-clip, not hidden: hidden would stop the save bar sticking to the page. -->
  <form
    ref="form"
    class="@container overflow-clip rounded-lg border border-border bg-card shadow-xs [&>fieldset>:first-child>header]:border-t-0"
    @submit.prevent="save"
  >
    <!-- Edits made while a save is on its way would be replaced by its answer. -->
    <fieldset class="contents" :disabled="saving"><slot /></fieldset>
    <!-- The save bar's button is not a submit button, and Enter in a field needs one. -->
    <button type="submit" hidden />
    <FieldRulesSaveBar
      :dirty="unsaved > 0"
      :unsaved-count="unsaved"
      :scope-name="name"
      :saving="saving"
      :blocked="invalid"
      :blocked-reason="blockedReason"
      @save="save"
      @discard="discard"
    />
  </form>
</template>
