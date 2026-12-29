<script setup lang="ts">
// Fork: Settings › Fork settings › Watchlist. Admin only.
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { BookOpen, Headphones } from '@lucide/vue'
import type { MonitoredSettings } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { formatDate } from '@/i18n/formatters'
import { api } from '@/lib/api'
import SettingsForm from './fork/SettingsForm.vue'
import SettingsLoadState from './fork/SettingsLoadState.vue'
import SettingsNumber from './fork/SettingsNumber.vue'
import SettingsOption from './fork/SettingsOption.vue'
import SettingsSegmented from './fork/SettingsSegmented.vue'
import SettingsStrip from './fork/SettingsStrip.vue'
import { useSettingsDraft } from './fork/useSettingsDraft'

const TEXT = 'settings.system.monitored.'
const ENDPOINT = '/api/v1/monitored/settings'
const INTERVALS = [6, 12, 24, 168]
const INTERVAL_MAX = 168
const COOLDOWN_MAX = 1440
const OTHER = 0
/** The drawn dates: an ebook that comes out two weeks before its audiobook. */
const FORMATS = [
  { key: 'ebook', icon: BookOpen, date: new Date(2026, 2, 3) },
  { key: 'audiobook', icon: Headphones, date: new Date(2026, 2, 17) },
]

const { t } = useI18n()
const settings = ref<MonitoredSettings | null>(null)
const loadFailed = ref(false)
const saving = ref(false)
const { draft, unsaved, reset } = useSettingsDraft(() => settings.value)
/** Set while the interval is typed by hand, even when the number happens to match a segment. */
const typing = ref(false)

const intervals = computed(() => [
  ...INTERVALS.map((value) => ({ value, label: t(`${TEXT}intervals.h${value}`) })),
  { value: OTHER, label: t(`${TEXT}intervals.other`) },
])
const interval = computed({
  get: () => (!typing.value && draft.value && INTERVALS.includes(draft.value.syncIntervalHours) ? draft.value.syncIntervalHours : OTHER),
  set: (value) => {
    typing.value = value === OTHER
    if (draft.value && value !== OTHER) draft.value.syncIntervalHours = value
  },
})

function inRange(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= max
}

const intervalInvalid = computed(() => !!draft.value && !inRange(draft.value.syncIntervalHours, INTERVAL_MAX))
const cooldownInvalid = computed(() => !!draft.value && !inRange(draft.value.refreshCooldownMinutes, COOLDOWN_MAX))

async function request(init?: RequestInit): Promise<MonitoredSettings> {
  const response = await (init ? api(ENDPOINT, init) : api(ENDPOINT))
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

async function load(): Promise<void> {
  loadFailed.value = false
  try {
    settings.value = await request()
  } catch {
    loadFailed.value = true
  }
}

async function save(): Promise<void> {
  saving.value = true
  try {
    settings.value = await request({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft.value),
    })
    toast.success(t(`${TEXT}saved`))
  } catch {
    toast.error(t(`${TEXT}saveFailed`))
  } finally {
    saving.value = false
  }
}

function discard(): void {
  reset()
  typing.value = false
}

onMounted(load)
</script>

<template>
  <SettingsForm
    v-if="draft"
    :unsaved="unsaved"
    :name="t(`${TEXT}title`)"
    :saving="saving"
    :invalid="intervalInvalid || cooldownInvalid"
    @save="save"
    @discard="discard"
  >
    <section aria-labelledby="monitored-sync-title">
      <SettingsStrip title-id="monitored-sync-title" :title="t(`${TEXT}syncEnabled`)">
        <ToggleSwitch v-model="draft.syncEnabled" aria-labelledby="monitored-sync-title" aria-describedby="monitored-sync-hint" />
      </SettingsStrip>
      <p id="monitored-sync-hint" class="settings-prose px-4 py-4 text-xs text-muted-foreground md:px-6">{{ t(`${TEXT}syncEnabledHint`) }}</p>
      <!-- A number that cannot be saved stays in view, or nothing would say why Save is off. -->
      <div v-if="draft.syncEnabled || intervalInvalid" class="divide-y divide-border border-t border-border">
        <SettingsOption :label="t(`${TEXT}syncInterval`)" :hint="t(`${TEXT}syncIntervalHint`)">
          <SettingsSegmented v-model="interval" :options="intervals" :label="t(`${TEXT}syncInterval`)" large />
        </SettingsOption>
        <SettingsOption
          v-if="interval === OTHER"
          control-id="monitored-sync-interval"
          :label="t(`${TEXT}intervalHours`)"
          :hint="t('forkSettings.range', { min: 1, max: INTERVAL_MAX })"
          :error="intervalInvalid ? t(`${TEXT}invalidInterval`) : null"
        >
          <SettingsNumber
            id="monitored-sync-interval"
            v-model="draft.syncIntervalHours"
            :min="1"
            :max="INTERVAL_MAX"
            :unit="t(`${TEXT}hours`)"
            :invalid="intervalInvalid"
          />
        </SettingsOption>
      </div>
    </section>

    <section aria-labelledby="monitored-hand-title">
      <SettingsStrip title-id="monitored-hand-title" :title="t(`${TEXT}refreshGroup`)" />
      <SettingsOption
        control-id="monitored-refresh-cooldown"
        :label="t(`${TEXT}refreshCooldown`)"
        :hint="t(`${TEXT}refreshCooldownHint`)"
        :error="cooldownInvalid ? t(`${TEXT}invalidCooldown`) : null"
      >
        <SettingsNumber
          id="monitored-refresh-cooldown"
          v-model="draft.refreshCooldownMinutes"
          :min="1"
          :max="COOLDOWN_MAX"
          :unit="t(`${TEXT}minutes`)"
          :invalid="cooldownInvalid"
        />
      </SettingsOption>
    </section>

    <section aria-labelledby="monitored-dates-title">
      <SettingsStrip title-id="monitored-dates-title" :title="t(`${TEXT}releaseDates`)">
        <ToggleSwitch v-model="draft.releaseProbeEnabled" :aria-label="t(`${TEXT}releaseProbe`)" aria-describedby="monitored-dates-hint" />
      </SettingsStrip>
      <div class="flex flex-col gap-x-6 gap-y-3 px-4 py-4 md:px-6 @min-[48rem]:flex-row @min-[48rem]:items-center">
        <div class="grid w-52 shrink-0 gap-1.5 text-[13px] text-muted-foreground" aria-hidden="true">
          <span v-for="format in FORMATS" :key="format.key" class="flex items-center gap-2 rounded-md bg-foreground/5 px-3 py-1.5">
            <component :is="format.icon" :size="14" />
            {{ t(`${TEXT}formats.${format.key}`) }}
            <span class="ms-auto font-medium text-foreground transition-opacity" :class="draft.releaseProbeEnabled ? '' : 'opacity-30'">
              {{ formatDate(format.date, { day: 'numeric', month: 'short' }) }}
            </span>
          </span>
        </div>
        <p id="monitored-dates-hint" class="settings-prose text-xs text-muted-foreground">{{ t(`${TEXT}releaseProbeHint`) }}</p>
      </div>
    </section>
  </SettingsForm>
  <SettingsLoadState v-else :error="loadFailed ? t(`${TEXT}loadFailed`) : null" @retry="load" />
</template>
