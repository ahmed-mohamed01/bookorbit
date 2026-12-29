<script setup lang="ts">
// Fork: Settings › Fork settings › Discovery, the ranking by taste. Admin only.
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AiConnection, AiModelList, DiscoverTasteRanking } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { listConnections, listModels } from '@/features/ai/api/ai.api'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'

const MAX_MODEL_LENGTH = 200
defineProps<{ loadFailed: boolean; saving: boolean }>()
const emit = defineEmits<{ retry: [] }>()
/** Null until the stored settings are there. */
const draft = defineModel<DiscoverTasteRanking | null>({ required: true })
const { t } = useI18n()
const connections = shallowRef<AiConnection[]>([])
const models = shallowRef<AiModelList | null>(null)
const connectionsFailed = ref(false)
const modelsFailed = ref(false)
const modelAttempt = ref(0)

const connectionId = computed(() => draft.value?.connectionId ?? null)
const model = computed(() => draft.value?.model?.trim() || null)
const complete = computed(() => connectionId.value !== null && model.value !== null)
/** The switch cannot be used until a model is chosen. One that is on can always be turned off. */
const blocked = computed(() => !complete.value && !draft.value?.enabled)
const incomplete = computed(() => (connectionId.value !== null) !== (model.value !== null))
/** With one of the two chosen, the model field says what is missing. */
const unchosen = computed(() => blocked.value || (!complete.value && !incomplete.value))

async function loadConnections() {
  connectionsFailed.value = false
  try {
    connections.value = (await listConnections()).filter(({ apiType }) => apiType === 'openai-chat' || apiType === 'openai-responses')
  } catch {
    connectionsFailed.value = true
  }
}

function retry() {
  emit('retry')
}

function handleConnectionChange() {
  if (draft.value) draft.value.model = null
}

function retryModels() {
  modelAttempt.value++
}

watch(
  [connectionId, modelAttempt],
  async ([id], _, onCleanup) => {
    models.value = null
    modelsFailed.value = false
    if (id === null) return
    let stale = false
    onCleanup(() => {
      stale = true
    })
    try {
      const answer = await listModels(id)
      if (!stale) models.value = answer
    } catch {
      if (!stale) modelsFailed.value = true
    }
  },
  { immediate: true },
)

onMounted(() => void loadConnections())
</script>

<template>
  <section aria-labelledby="discover-taste-title">
    <SettingsStrip title-id="discover-taste-title" :title="t('discoverAi.taste.heading')">
      <ToggleSwitch
        v-if="draft"
        id="discover-taste-ranking"
        v-model="draft.enabled"
        :disabled="saving || blocked"
        :aria-describedby="unchosen ? 'discover-taste-reason discover-taste-help' : 'discover-taste-help'"
      />
    </SettingsStrip>
    <template v-if="draft">
      <div class="px-4 py-4 md:px-6">
        <label for="discover-taste-ranking" class="settings-label">{{ t('discoverAi.taste.enabled') }}</label>
        <p id="discover-taste-help" class="settings-hint settings-prose">{{ t('discoverAi.taste.help') }}</p>
        <p v-if="unchosen" id="discover-taste-reason" class="settings-prose mt-2 text-xs text-foreground">
          {{ t('discoverAi.taste.chooseFirst') }}
        </p>
      </div>
      <div class="space-y-4 border-t border-border px-4 py-4 md:px-6">
        <div v-if="connectionsFailed" class="flex flex-wrap items-center gap-3" role="alert">
          <p class="text-sm text-destructive">{{ t('settings.admin.ai.connections.loadFailed') }}</p>
          <Button size="sm" variant="outline" type="button" @click="loadConnections">{{ t('common.retry') }}</Button>
        </div>
        <div class="grid gap-4 @min-[36rem]:grid-cols-2">
          <SettingsField input-id="discover-taste-connection" :label="t('settings.admin.ai.models.provider')">
            <select id="discover-taste-connection" v-model="draft.connectionId" class="settings-control" @change="handleConnectionChange">
              <option :value="null">{{ t('settings.admin.ai.models.none') }}</option>
              <option v-if="connectionId !== null && !connections.some(({ id }) => id === connectionId)" :value="connectionId" disabled>
                {{ t('discoverAi.taste.connectionUnavailable') }}
              </option>
              <option v-for="connection in connections" :key="connection.id" :value="connection.id" :disabled="!connection.usable">
                {{ connection.name }}
              </option>
            </select>
          </SettingsField>
          <SettingsField
            v-slot="{ describedBy, invalid }"
            input-id="discover-taste-model"
            :label="t('discoverAi.taste.model')"
            :error="incomplete ? t('settings.admin.ai.models.bothRequired') : null"
          >
            <div class="flex flex-wrap gap-2">
              <input
                id="discover-taste-model"
                v-model="draft.model"
                type="text"
                class="settings-control min-w-0 flex-1"
                :maxlength="MAX_MODEL_LENGTH"
                :disabled="connectionId === null"
                :list="models?.listed ? 'discover-taste-models' : undefined"
                :aria-describedby="describedBy"
                :aria-invalid="invalid"
                autocomplete="off"
                spellcheck="false"
              />
              <Button v-if="modelsFailed" size="sm" variant="outline" type="button" @click="retryModels">{{ t('common.retry') }}</Button>
            </div>
            <datalist v-if="models?.listed" id="discover-taste-models">
              <option v-for="entry in models.models" :key="entry.id" :value="entry.id" />
            </datalist>
          </SettingsField>
        </div>
      </div>
    </template>
    <div v-else class="px-4 py-4 md:px-6">
      <SettingsLoadState :error="loadFailed ? t('discoverAi.loadFailed') : null" @retry="retry" />
    </div>
  </section>
</template>
