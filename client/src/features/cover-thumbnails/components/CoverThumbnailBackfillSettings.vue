<script setup lang="ts">
// Fork: Settings › Fork settings › General. Admin only.
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2, Play } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsForm from '@/features/settings/fork/SettingsForm.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { useSettingsDraft } from '@/features/settings/fork/useSettingsDraft'
import { formatNumber, formatRelativeTimeFromNow } from '@/i18n/formatters'
import { useCoverThumbnailBackfill } from '../composables/useCoverThumbnailBackfill'

const COVERS = 12
const MISSING = [4, 9]

const { t } = useI18n()
const { state, loading, acting, load, setEnabled, runNow } = useCoverThumbnailBackfill()
const { draft, unsaved, reset } = useSettingsDraft(() => state.value && { enabled: state.value.enabled })

onMounted(load)

const running = computed(() => state.value?.running ?? null)
const lastRun = computed(() => state.value?.lastRun ?? null)

const lastRunText = computed(() => {
  const last = lastRun.value
  if (!last) return t('coverThumbnails.never')
  const when = formatRelativeTimeFromNow(last.finishedAt, { smallestUnit: 'minute' })
  return t(`coverThumbnails.lastRun.${last.outcome}`, { when, trigger: t(`coverThumbnails.trigger.${last.trigger}`) })
})

/** A run that is going counts up here in place of the last one. */
const counts = computed(() => {
  const run = running.value ?? lastRun.value
  if (!run) return []
  return [
    { key: 'checked', value: t('coverThumbnails.counts.covers', { count: run.scanned }) },
    { key: 'missing', value: formatNumber(run.missing) },
    { key: 'made', value: formatNumber(run.made) },
  ]
})

const unresolved = computed(() => (running.value ? 0 : (lastRun.value?.unresolved ?? 0)))

async function save(): Promise<void> {
  if (!draft.value) return
  if (await setEnabled(draft.value.enabled)) toast.success(t('forkSettings.saved'))
  else toast.error(t('coverThumbnails.toast.saveFailed'))
}

async function handleRun(): Promise<void> {
  if (!(await runNow())) toast.error(t('coverThumbnails.toast.runFailed'))
}
</script>

<template>
  <SettingsForm
    v-if="draft && state"
    data-testid="cover-thumbnail-backfill"
    :unsaved="unsaved"
    :name="t('forkSettings.settingsName')"
    :saving="acting"
    @save="save"
    @discard="reset"
  >
    <section aria-labelledby="cover-thumbnails-title">
      <SettingsStrip title-id="cover-thumbnails-title" :title="t('coverThumbnails.heading')">
        <ToggleSwitch
          v-model="draft.enabled"
          aria-labelledby="cover-thumbnails-auto-label"
          aria-describedby="cover-thumbnails-auto-help"
          data-testid="cover-thumbnail-backfill-toggle"
        />
      </SettingsStrip>
      <div class="grid @min-[48rem]:grid-cols-2">
        <div class="min-w-0 px-4 py-4 md:px-6 md:pb-5">
          <p id="cover-thumbnails-auto-label" class="settings-label">{{ t('coverThumbnails.auto.title') }}</p>
          <p id="cover-thumbnails-auto-help" class="settings-hint settings-prose">{{ t('coverThumbnails.auto.help') }}</p>
          <div class="mt-4 flex max-w-md gap-1.5" aria-hidden="true">
            <span
              v-for="cover in COVERS"
              :key="cover"
              class="aspect-2/3 flex-1 rounded-[3px] transition-colors"
              :class="
                MISSING.includes(cover - 1)
                  ? ['border border-dashed', draft.enabled ? 'border-primary' : 'border-muted-foreground/60']
                  : draft.enabled
                    ? cover % 3 === 0
                      ? 'bg-primary/40'
                      : 'bg-primary/60'
                    : 'bg-foreground/15'
              "
            />
          </div>
        </div>
        <div class="min-w-0 border-t border-border px-4 py-4 md:px-6 md:pb-5 @min-[48rem]:border-s @min-[48rem]:border-t-0">
          <div role="status" data-testid="cover-thumbnail-backfill-status">
            <p class="settings-label">{{ t(running ? 'coverThumbnails.now' : 'coverThumbnails.lastRunTitle') }}</p>
            <p v-if="running" class="mt-2 flex items-center gap-1.5 text-sm font-medium">
              <Loader2 class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ t('coverThumbnails.running') }}
            </p>
            <p v-else class="mt-2 text-sm font-medium">{{ lastRunText }}</p>
            <dl v-if="counts.length" class="mt-2.5 flex flex-wrap gap-x-10 gap-y-3">
              <div v-for="count in counts" :key="count.key" :data-count="count.key">
                <dt class="text-xs text-muted-foreground">{{ t(`coverThumbnails.counts.${count.key}`) }}</dt>
                <dd class="mt-0.5 text-sm font-medium tabular-nums">{{ count.value }}</dd>
              </div>
            </dl>
            <p v-if="unresolved" class="mt-2.5 text-xs text-muted-foreground">
              {{ t('coverThumbnails.unresolved', { count: unresolved }) }}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            type="button"
            class="mt-3.5"
            :disabled="acting || !!running"
            data-testid="cover-thumbnail-backfill-run"
            @click="handleRun"
          >
            <Play class="size-3.5" aria-hidden="true" />
            {{ t('coverThumbnails.runNow') }}
          </Button>
        </div>
      </div>
    </section>
  </SettingsForm>
  <SettingsLoadState v-else :error="loading ? null : t('coverThumbnails.loadFailed')" @retry="load" />
</template>
