<script setup lang="ts">
// Fork: Settings › Fork settings › Critic reviews. Admin only.
import { computed, onMounted, ref, shallowReactive } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2 } from '@lucide/vue'
import type { DiscoverCriticSettings } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import FieldHint from '@/features/settings/components/FieldHint.vue'
import { fetchCriticSettings, saveCriticSite, type CriticSite } from '../api/critic-sites'

const SITES: readonly CriticSite[] = ['kirkus', 'bookmarks']

const { t } = useI18n()
const settings = ref<DiscoverCriticSettings | null>(null)
const loadFailed = ref(false)
/** The switches being saved, as the admin set them. */
const saving = shallowReactive(new Map<CriticSite, boolean>())
let lastSave: Promise<void> = Promise.resolve()

const sites = computed(() => {
  const current = settings.value
  if (!current) return []
  return SITES.map((site) => {
    const id = `discover-critic-${site}`
    const on = saving.get(site) ?? current[site]
    const offReason = on ? undefined : current.offReason[site]
    return { site, id, on, saving: saving.has(site), offReason, describedBy: offReason ? `${id}-off ${id}-hint` : `${id}-hint` }
  })
})

async function load(): Promise<void> {
  loadFailed.value = false
  try {
    let answer: DiscoverCriticSettings
    let after: Promise<void>
    // An answer asked for before a switch was pressed is out of date.
    do {
      after = lastSave
      await after
      answer = await fetchCriticSettings()
    } while (after !== lastSave)
    settings.value = answer
  } catch {
    loadFailed.value = true
  }
}

// One save at a time: each answer holds both sites, so a later one must not overtake an earlier one.
function setSite(site: CriticSite, enabled: boolean): void {
  if (!settings.value || saving.has(site)) return
  saving.set(site, enabled)
  lastSave = lastSave.then(() => save(site, enabled))
}

async function save(site: CriticSite, enabled: boolean): Promise<void> {
  try {
    settings.value = await saveCriticSite(site, enabled)
  } catch {
    toast.error(t('discoverCritics.saveFailed'))
  } finally {
    saving.delete(site)
  }
}

onMounted(() => void load())
defineExpose({ load })
</script>

<template>
  <section class="space-y-3" aria-labelledby="fork-discover-critics" data-testid="discover-critic-settings">
    <h3 id="fork-discover-critics" class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
      {{ t('discoverCritics.heading') }}
    </h3>

    <div v-if="loadFailed" class="flex flex-wrap items-center gap-3" role="alert">
      <p class="text-sm text-destructive">{{ t('discoverCritics.loadFailed') }}</p>
      <Button size="sm" variant="outline" type="button" @click="load">{{ t('common.retry') }}</Button>
    </div>
    <div v-else-if="!settings" class="flex justify-center py-4">
      <Loader2 class="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
    </div>

    <div v-else class="space-y-4 rounded-lg border border-border bg-card px-4 py-4 shadow-xs">
      <p v-if="!settings.searchReady" class="text-xs text-muted-foreground" data-testid="discover-critic-search">
        {{ t('discoverCritics.searchNeeded') }}
      </p>
      <!-- Laid out as SettingsToggleField, which has no place for a second description. -->
      <div v-for="{ site, id, on, saving: busy, offReason, describedBy } in sites" :key="site" class="flex min-w-0 flex-col gap-1">
        <div class="flex items-center gap-2.5">
          <!-- Not `disabled`, which would drop the keyboard focus. -->
          <ToggleSwitch
            :id="id"
            :model-value="on"
            :aria-describedby="describedBy"
            :aria-disabled="busy || undefined"
            class="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            @update:model-value="setSite(site, $event)"
          />
          <label :for="id" class="settings-label cursor-pointer">{{ t(`discoverCritics.sites.${site}`) }}</label>
        </div>
        <p v-if="offReason" :id="`${id}-off`" class="ps-[2.875rem] text-xs text-destructive">{{ t(`discoverCritics.${offReason}`) }}</p>
        <FieldHint :id="`${id}-hint`" :brief="t('discoverCritics.help')" class="ps-[2.875rem]" />
      </div>
    </div>
  </section>
</template>
