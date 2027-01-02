<script setup lang="ts">
// Fork: Settings › Fork settings › Discovery, the ranking by taste. Admin only.
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import type { DiscoverMatchModels, DiscoverTasteRanking } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'

const MAX_MODEL_LENGTH = 200
/** The select's value for a name to be typed, which no listed model can have. */
const OTHER_MODEL = ' other'
const props = defineProps<{
  loadFailed: boolean
  saving: boolean
  unsaved: number
  models: DiscoverMatchModels | null
  modelsFailed: boolean
  testError: string | null
}>()
const emit = defineEmits<{ retry: []; retryModels: [] }>()
/** Null until the stored settings are there. */
const draft = defineModel<DiscoverTasteRanking | null>({ required: true })
const editing = defineModel<boolean>('editing', { required: true })
const { t } = useI18n()
const provider = ref<HTMLSelectElement | null>(null)
const choice = ref<HTMLElement | null>(null)

const connectionId = computed(() => draft.value?.connectionId ?? null)
const model = computed(() => draft.value?.model?.trim() || null)
const complete = computed(() => connectionId.value !== null && model.value !== null)
const waitingForModels = computed(() => props.models === null && !props.modelsFailed)
const switchDisabled = computed(() => props.saving || (waitingForModels.value && !complete.value))
const connections = computed(() => props.models?.connections ?? [])
const noUsableConnection = computed(() => props.models !== null && connections.value.length === 0)
const current = computed(() => connections.value.find(({ id }) => id === connectionId.value) ?? null)
/** Null when the chosen provider cannot list its models, which calls for a text field. */
const listed = computed(() => current.value?.models ?? null)
const otherChosen = ref(false)
const otherModel = computed(() => listed.value !== null && (otherChosen.value || (model.value !== null && !listed.value.includes(model.value))))
const typedModel = computed(() => listed.value === null || otherModel.value)
const typedModelId = computed(() => (listed.value === null ? 'discover-taste-model' : 'discover-taste-model-name'))
// A saved or discarded draft decides the field again.
watch(draft, () => (otherChosen.value = false))
const canClose = computed(() => complete.value || props.unsaved === 0 || (connectionId.value === null && draft.value?.enabled === false))
const switchReason = computed(() => (waitingForModels.value ? t('discoverAi.taste.modelsLoading') : t('discoverAi.taste.chooseFirst')))
const modelLine = computed(() => {
  if (!model.value) return t('discoverAi.taste.noModel')
  return current.value
    ? t('discoverAi.taste.modelAt', { model: model.value, provider: current.value.name })
    : t('discoverAi.taste.modelOnly', { model: model.value })
})

function openChoice(): void {
  editing.value = true
  if (props.modelsFailed) emit('retryModels')
}

watch(
  [editing, () => props.models],
  ([open, models], [wasOpen]) => {
    if (!open || !models) return
    const focused = document.activeElement
    if (!wasOpen || focused === document.body || choice.value?.contains(focused)) provider.value?.focus()
  },
  { flush: 'post' },
)

/** Turning it on with nothing chosen takes the suggested model, or asks for one. */
function setEnabled(next: boolean): void {
  if (!draft.value) return
  if (!next) {
    draft.value.enabled = false
    return
  }
  if (complete.value) {
    draft.value.enabled = true
    return
  }
  if (connectionId.value !== null) {
    draft.value.enabled = false
    editing.value = true
    return
  }
  const suggested = props.models?.suggested
  if (suggested) {
    draft.value.connectionId = suggested.connectionId
    draft.value.model = suggested.model
    draft.value.enabled = true
    editing.value = false
    return
  }
  draft.value.enabled = false
  editing.value = true
}

function closeChoice(): void {
  if (!canClose.value) return
  editing.value = false
  void nextTick(() => document.getElementById('discover-taste-change')?.focus())
}

function setConnection(event: Event): void {
  if (!draft.value) return
  const value = (event.target as HTMLSelectElement).value
  draft.value.connectionId = value === '' ? null : Number(value)
  draft.value.model = null
  otherChosen.value = false
}

function setModel(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  if (!draft.value) return
  // Typing a listed name, even on the way to a longer one, must not take the field away.
  otherChosen.value = true
  draft.value.model = value.trim() ? value : null
}

function setListedModel(event: Event): void {
  if (!draft.value) return
  const value = (event.target as HTMLSelectElement).value
  otherChosen.value = value === OTHER_MODEL
  draft.value.model = otherChosen.value ? null : value || null
}

function retry(): void {
  emit('retry')
}

function retryModels(): void {
  emit('retryModels')
}
</script>

<template>
  <section :aria-label="t('discoverAi.taste.heading')" data-testid="discover-taste-settings">
    <template v-if="draft">
      <div class="border-t border-border px-4 py-4 md:px-6">
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <label for="discover-taste-ranking" class="cursor-pointer text-sm font-semibold text-foreground">{{
              t('discoverAi.taste.enabled')
            }}</label>
            <p id="discover-taste-help" class="settings-hint settings-prose">{{ t('discoverAi.taste.help') }}</p>
          </div>
          <ToggleSwitch
            id="discover-taste-ranking"
            class="mt-0.5"
            :model-value="draft.enabled"
            :disabled="switchDisabled"
            :aria-describedby="complete ? 'discover-taste-help' : 'discover-taste-help discover-taste-reason'"
            @update:model-value="setEnabled"
          />
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p class="min-w-0 text-sm text-foreground wrap-anywhere" data-testid="discover-taste-model-line">{{ modelLine }}</p>
          <Button v-if="!editing" id="discover-taste-change" size="sm" variant="outline" type="button" @click="openChoice">
            {{ t('discoverAi.taste.change') }}
          </Button>
        </div>
        <p v-if="!complete" id="discover-taste-reason" class="settings-prose mt-1 text-xs text-foreground wrap-anywhere">
          {{ switchReason }}
        </p>
        <i18n-t
          v-if="noUsableConnection"
          keypath="discoverAi.taste.noConnection"
          tag="p"
          scope="global"
          class="settings-prose mt-1 text-xs text-foreground wrap-anywhere"
          data-testid="discover-taste-no-connection"
        >
          <template #link>
            <RouterLink
              :to="{ name: 'settings-admin-ai' }"
              class="rounded-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >{{ t('discoverAi.aiForDiscover.link') }}</RouterLink
            >
          </template>
        </i18n-t>
        <p
          v-if="testError !== null"
          role="alert"
          class="settings-prose mt-1 text-xs text-destructive wrap-anywhere"
          data-testid="discover-taste-test-error"
        >
          {{ testError || t('discoverAi.taste.testFailed') }}
        </p>
        <p class="settings-hint settings-prose mt-2 max-w-[80ch]">{{ t('discoverAi.taste.modelHelp') }}</p>
      </div>
      <div v-if="editing" ref="choice" class="grid gap-4 border-t border-border px-4 py-4 md:px-6 @min-[36rem]:grid-cols-2">
        <p
          v-if="waitingForModels"
          role="status"
          class="text-sm text-muted-foreground @min-[36rem]:col-span-2"
          data-testid="discover-taste-models-loading"
        >
          {{ t('common.loading') }}
        </p>
        <div v-else-if="modelsFailed" class="flex flex-wrap items-center gap-3 @min-[36rem]:col-span-2" role="alert">
          <p class="text-sm text-destructive wrap-anywhere">{{ t('discoverAi.taste.modelsFailed') }}</p>
          <Button size="sm" variant="outline" type="button" @click="retryModels">{{ t('common.retry') }}</Button>
        </div>
        <template v-else>
          <SettingsField input-id="discover-taste-connection" :label="t('discoverAi.taste.provider')">
            <select id="discover-taste-connection" ref="provider" class="settings-control" :value="connectionId ?? ''" @change="setConnection">
              <option value="">{{ t('settings.admin.ai.models.none') }}</option>
              <option v-if="connectionId !== null && !current" :value="connectionId" disabled>
                {{ t('discoverAi.taste.connectionUnavailable') }}
              </option>
              <option v-for="connection in connections" :key="connection.id" :value="connection.id">{{ connection.name }}</option>
            </select>
          </SettingsField>
          <SettingsField v-if="listed !== null" input-id="discover-taste-model" :label="t('discoverAi.taste.model')">
            <select
              id="discover-taste-model"
              class="settings-control"
              :disabled="connectionId === null"
              :value="otherModel ? OTHER_MODEL : (draft.model ?? '')"
              :aria-invalid="connectionId !== null && !model && !otherModel ? 'true' : undefined"
              :aria-describedby="connectionId !== null && !model && !otherModel ? 'discover-taste-reason' : undefined"
              @change="setListedModel"
            >
              <option value="">{{ t('settings.admin.ai.models.none') }}</option>
              <option v-for="entry in listed" :key="entry" :value="entry">{{ entry }}</option>
              <option :value="OTHER_MODEL">{{ t('discoverAi.taste.otherModel') }}</option>
            </select>
          </SettingsField>
          <SettingsField
            v-if="typedModel"
            :input-id="typedModelId"
            :label="listed === null ? t('discoverAi.taste.model') : t('discoverAi.taste.modelName')"
          >
            <input
              :id="typedModelId"
              :value="draft.model ?? ''"
              type="text"
              class="settings-control"
              :maxlength="MAX_MODEL_LENGTH"
              :disabled="connectionId === null"
              :placeholder="t('discoverAi.taste.modelPlaceholder')"
              autocomplete="off"
              spellcheck="false"
              :aria-invalid="connectionId !== null && !model ? 'true' : undefined"
              :aria-describedby="connectionId !== null && !model ? 'discover-taste-reason' : undefined"
              @input="setModel"
            />
          </SettingsField>
        </template>
        <Button size="sm" variant="ghost" type="button" class="justify-self-start @min-[36rem]:col-span-2" :disabled="!canClose" @click="closeChoice">
          {{ t('common.close') }}
        </Button>
      </div>
    </template>
    <div v-else class="px-4 py-4 md:px-6">
      <SettingsLoadState :error="loadFailed ? t('discoverAi.loadFailed') : null" @retry="retry" />
    </div>
  </section>
</template>
