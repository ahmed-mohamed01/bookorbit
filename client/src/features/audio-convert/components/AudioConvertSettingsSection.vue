<script setup lang="ts">
// Fork: Settings › Fork settings › Audio conversion. Admin only.
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { ArrowRight, BookAudio, FileMusic, Image, ListOrdered } from '@lucide/vue'
import {
  AUDIO_CONVERT_BACKUP_DAYS_MAX,
  AUDIO_CONVERT_BACKUP_DAYS_MIN,
  AUDIO_CONVERT_BITRATES,
  AUDIO_CONVERT_NEW_BOOK_QUIET_MINUTES,
  type AudioConvertCodec,
} from '@bookorbit/types'

import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsChoices from '@/features/settings/fork/SettingsChoices.vue'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsNumber from '@/features/settings/fork/SettingsNumber.vue'
import SettingsOption from '@/features/settings/fork/SettingsOption.vue'
import SettingsSegmented from '@/features/settings/fork/SettingsSegmented.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import SettingsToggleItem from '@/features/settings/fork/SettingsToggleItem.vue'
import { useSettingsDraft } from '@/features/settings/fork/useSettingsDraft'
import { useAudioConvertSettings } from '../composables/useAudioConvertSettings'
import { channelsFromValue, settingsToForm, type ChannelsValue } from '../lib/audio-convert'

const TEXT = 'audioConvert.settings.'
const TRACKS = 5
const CHAPTERS = 4
const CODECS: AudioConvertCodec[] = ['auto', 'copy', 'aac']
const CHANNELS: { value: ChannelsValue; key: string }[] = [
  { value: 'keep', key: 'keep' },
  { value: '1', key: 'mono' },
  { value: '2', key: 'stereo' },
]

const { t } = useI18n()
const { settings, saving, error, load, save } = useAudioConvertSettings()
const { draft, changes, unsaved, reset } = useSettingsDraft(() => settings.value && settingsToForm(settings.value))
const confirmNoBackupOpen = ref(false)

function reload(): void {
  void load(true)
}

onMounted(reload)

const codecs = computed(() =>
  CODECS.map((value) => ({ key: value, value, label: t(`audioConvert.codec.${value}`), hint: t(`${TEXT}codec.${value}`) })),
)
const bitrates = AUDIO_CONVERT_BITRATES.map((value) => ({ value, label: value }))
const channels = computed(() => CHANNELS.map(({ value, key }) => ({ value, label: t(`audioConvert.channels.${key}`) })))

const backupInvalid = computed(() => {
  const days = draft.value?.backupDays ?? 0
  return !Number.isInteger(days) || days < AUDIO_CONVERT_BACKUP_DAYS_MIN || days > AUDIO_CONVERT_BACKUP_DAYS_MAX
})

async function persist(): Promise<void> {
  const { channels: picked, ...rest } = changes.value
  const ok = await save(picked === undefined ? rest : { ...rest, channels: channelsFromValue(picked) })
  if (ok) toast.success(t(`${TEXT}toast.saved`))
  else
    toast.error(t(`${TEXT}toast.failed`), {
      description: error.value ? t('audioConvert.view.httpError', { status: error.value }) : undefined,
    })
}

/** Turning backups off deletes originals as soon as a conversion is verified, so it asks first. */
async function handleSave(): Promise<void> {
  if (draft.value?.backupDays === 0 && settings.value?.backupDays !== 0) {
    confirmNoBackupOpen.value = true
    return
  }
  await persist()
}

async function handleConfirmNoBackup(): Promise<void> {
  await persist()
  confirmNoBackupOpen.value = false
}

function handleCancelNoBackup(): void {
  confirmNoBackupOpen.value = false
}
</script>

<template>
  <div>
    <SettingsForm
      v-if="draft"
      data-testid="audio-convert-settings"
      :unsaved="unsaved"
      :name="t(`${TEXT}heading`)"
      :saving="saving"
      :invalid="backupInvalid"
      @save="handleSave"
      @discard="reset"
    >
      <section aria-labelledby="audio-convert-enabled-title">
        <SettingsStrip title-id="audio-convert-enabled-title" :title="t(`${TEXT}enabled.title`)">
          <ToggleSwitch v-model="draft.enabled" aria-labelledby="audio-convert-enabled-title" aria-describedby="audio-convert-enabled-help" />
        </SettingsStrip>
        <div class="flex flex-col gap-x-6 gap-y-3 px-4 py-4 md:px-6 @min-[48rem]:flex-row @min-[48rem]:items-center">
          <div
            class="flex shrink-0 items-center gap-2.5 text-muted-foreground transition-opacity"
            :class="draft.enabled ? '' : 'opacity-50'"
            aria-hidden="true"
          >
            <span class="flex gap-1">
              <span
                v-for="track in TRACKS"
                :key="track"
                class="grid justify-items-center gap-1 rounded-[4px] bg-foreground/10 px-1.5 py-2 text-[10px] leading-none font-medium"
              >
                <FileMusic :size="12" />MP3
              </span>
            </span>
            <ArrowRight :size="18" class="rtl:rotate-180" />
            <span
              class="flex h-11.5 items-center gap-2 rounded-md border border-primary/40 bg-primary/15 px-3 text-[13px] font-semibold text-primary"
            >
              <BookAudio :size="18" />M4B
              <span class="hidden gap-0.5 @min-[28rem]:flex">
                <span v-for="chapter in CHAPTERS" :key="chapter" class="h-1 w-4 bg-primary/70" />
              </span>
            </span>
          </div>
          <p id="audio-convert-enabled-help" class="settings-prose text-xs text-muted-foreground">{{ t(`${TEXT}enabled.help`) }}</p>
        </div>
      </section>

      <section aria-labelledby="audio-convert-auto-title">
        <SettingsStrip title-id="audio-convert-auto-title" :title="t(`${TEXT}auto.heading`)">
          <ToggleSwitch v-model="draft.autoConvert" aria-labelledby="audio-convert-auto-label" aria-describedby="audio-convert-auto-help" />
        </SettingsStrip>
        <div class="px-4 py-4 md:px-6">
          <p id="audio-convert-auto-label" class="settings-label">{{ t(`${TEXT}auto.title`) }}</p>
          <p id="audio-convert-auto-help" class="settings-hint settings-prose">
            {{ t(`${TEXT}auto.help`, { minutes: AUDIO_CONVERT_NEW_BOOK_QUIET_MINUTES }) }}
          </p>
        </div>
      </section>

      <section aria-labelledby="audio-convert-codec-title">
        <SettingsStrip title-id="audio-convert-codec-title" :title="t(`${TEXT}codec.title`)" />
        <SettingsChoices v-model="draft.codec" name="audio-convert-codec" labelledby="audio-convert-codec-title" :options="codecs" />
        <div class="divide-y divide-border border-t border-border">
          <SettingsOption :label="t('audioConvert.confirm.bitrate')" :hint="t(`${TEXT}encoder.help`)">
            <SettingsSegmented v-model="draft.bitrate" :options="bitrates" :label="t('audioConvert.confirm.bitrate')" large />
          </SettingsOption>
          <SettingsOption :label="t('audioConvert.confirm.channels')" :hint="t(`${TEXT}encoder.channelsHelp`)">
            <SettingsSegmented v-model="draft.channels" :options="channels" :label="t('audioConvert.confirm.channels')" large />
          </SettingsOption>
        </div>
      </section>

      <section aria-labelledby="audio-convert-content-title">
        <SettingsStrip title-id="audio-convert-content-title" :title="t(`${TEXT}content`)" />
        <div class="grid gap-px bg-border @min-[40rem]:grid-cols-2">
          <SettingsToggleItem
            id="audio-convert-chapters"
            v-model="draft.embedChapters"
            :icon="ListOrdered"
            :label="t(`${TEXT}embedChapters.title`)"
            :hint="t(`${TEXT}embedChapters.help`)"
          />
          <SettingsToggleItem
            id="audio-convert-metadata"
            v-model="draft.embedMetadata"
            :icon="Image"
            :label="t(`${TEXT}embedMetadata.title`)"
            :hint="t(`${TEXT}embedMetadata.help`)"
          />
        </div>
      </section>

      <section aria-labelledby="audio-convert-originals-title">
        <SettingsStrip title-id="audio-convert-originals-title" :title="t(`${TEXT}originals`)" />
        <SettingsOption
          control-id="audio-convert-backup-days"
          :label="t(`${TEXT}backupDays.title`)"
          :hint="t(`${TEXT}backupDays.help`)"
          :error="backupInvalid ? t(`${TEXT}backupDays.invalid`, { max: AUDIO_CONVERT_BACKUP_DAYS_MAX }) : null"
        >
          <SettingsNumber
            id="audio-convert-backup-days"
            v-model="draft.backupDays"
            :min="AUDIO_CONVERT_BACKUP_DAYS_MIN"
            :max="AUDIO_CONVERT_BACKUP_DAYS_MAX"
            :unit="t(`${TEXT}backupDays.unit`)"
            :invalid="backupInvalid"
          />
        </SettingsOption>
      </section>
    </SettingsForm>
    <SettingsLoadState v-else :error="error === null ? null : t(`${TEXT}loadFailed`)" @retry="reload" />

    <ConfirmDialog
      :open="confirmNoBackupOpen"
      :title="t(`${TEXT}noBackupDialog.title`)"
      :description="t(`${TEXT}noBackupDialog.description`)"
      :confirm-label="t(`${TEXT}noBackupDialog.confirm`)"
      :busy="saving"
      @confirm="handleConfirmNoBackup"
      @cancel="handleCancelNoBackup"
    />
  </div>
</template>
