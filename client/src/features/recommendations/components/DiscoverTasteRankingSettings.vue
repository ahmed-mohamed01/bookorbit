<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Permission, type AiConnection, type AiModelList, type DiscoverTasteRanking } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { listConnections, listModels } from '@/features/ai/api/ai.api'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import SettingsToggleField from '@/features/settings/components/SettingsToggleField.vue'
import { fetchTasteRanking, saveTasteRanking } from '../api/tastes'

const MAX_MODEL_LENGTH = 200
const { t } = useI18n()
const { hasPermission } = usePermissions()
// Checked here too, as a page may mount this by itself.
const allowed = computed(() => hasPermission(Permission.ManageAppSettings))
const saved = shallowRef<DiscoverTasteRanking | null>(null)
const draft = ref<DiscoverTasteRanking | null>(null)
const connections = shallowRef<AiConnection[]>([])
const models = shallowRef<AiModelList | null>(null)
const loadFailed = ref(false)
const connectionsFailed = ref(false)
const modelsFailed = ref(false)
const modelAttempt = ref(0)
const busy = ref(false)

const connectionId = computed(() => draft.value?.connectionId ?? null)
const model = computed(() => draft.value?.model?.trim() || null)
const complete = computed(() => connectionId.value !== null && model.value !== null)
/** The switch cannot be used until a model is chosen. One that is on can always be turned off. */
const blocked = computed(() => !complete.value && !draft.value?.enabled)
const incomplete = computed(() => (connectionId.value !== null) !== (model.value !== null))
/** With one of the two chosen, the model field says what is missing. */
const unchosen = computed(() => blocked.value || (!complete.value && !incomplete.value))
const dirty = computed(
  () => draft.value?.enabled !== saved.value?.enabled || connectionId.value !== saved.value?.connectionId || model.value !== saved.value?.model,
)
const canSave = computed(() => dirty.value && !busy.value && !incomplete.value && (!draft.value?.enabled || complete.value))

function keep(settings: DiscoverTasteRanking) {
  saved.value = settings
  draft.value = { ...settings }
}

async function loadConnections() {
  connectionsFailed.value = false
  try {
    connections.value = (await listConnections()).filter(({ apiType }) => apiType === 'openai-chat' || apiType === 'openai-responses')
  } catch {
    connectionsFailed.value = true
  }
}

async function load() {
  loadFailed.value = false
  try {
    keep(await fetchTasteRanking())
  } catch {
    loadFailed.value = true
  }
}

function handleConnectionChange() {
  if (draft.value) draft.value.model = null
}

function retryModels() {
  modelAttempt.value++
}

watch([connectionId, modelAttempt], async ([id], _, onCleanup) => {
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
})

async function save() {
  if (!draft.value || !canSave.value) return
  busy.value = true
  try {
    keep(await saveTasteRanking({ ...draft.value, model: model.value }))
    toast.success(t('discoverAi.toast.saved'))
  } catch {
    toast.error(t('discoverAi.toast.saveFailed'))
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  if (!allowed.value) return
  void load()
  void loadConnections()
})
</script>

<template>
  <section v-if="allowed" class="space-y-3" aria-labelledby="fork-discovery">
    <h3 id="fork-discovery" class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
      {{ t('discoverAi.taste.heading') }}
    </h3>
    <div v-if="loadFailed" class="flex flex-wrap items-center gap-3" role="alert">
      <p class="text-sm text-destructive">{{ t('discoverAi.loadFailed') }}</p>
      <Button size="sm" variant="outline" type="button" @click="load">{{ t('common.retry') }}</Button>
    </div>
    <form v-else-if="draft" class="rounded-lg border border-border bg-card shadow-xs" @submit.prevent="save">
      <fieldset class="space-y-4 p-4" :disabled="busy">
        <p class="text-sm text-muted-foreground">{{ t('discoverAi.taste.help') }}</p>
        <SettingsToggleField
          v-model="draft.enabled"
          input-id="discover-taste-ranking"
          :label="t('discoverAi.taste.enabled')"
          :brief="unchosen ? t('discoverAi.taste.chooseFirst') : undefined"
          :disabled="busy || blocked"
        />
        <div v-if="connectionsFailed" class="flex flex-wrap items-center gap-3" role="alert">
          <p class="text-sm text-destructive">{{ t('settings.admin.ai.connections.loadFailed') }}</p>
          <Button size="sm" variant="outline" type="button" @click="loadConnections">{{ t('common.retry') }}</Button>
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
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
      </fieldset>
      <div class="flex justify-end border-t border-border px-4 py-3">
        <Button size="sm" type="submit" :disabled="!canSave">{{ t('common.save') }}</Button>
      </div>
    </form>
  </section>
</template>
