<script setup lang="ts">
// Fork: Settings › Fork settings › Discovery, the critic sites. Admin only.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Permission, type DiscoverCriticSettings } from '@bookorbit/types'

import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import FieldHint from '@/features/settings/components/FieldHint.vue'
import SettingsLoadState from '@/features/settings/fork/SettingsLoadState.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import type { CriticSite } from '../api/critic-sites'

const SITES: readonly CriticSite[] = ['kirkus', 'bookmarks']

const props = defineProps<{ stored: DiscoverCriticSettings | null; loadFailed: boolean }>()
const emit = defineEmits<{ retry: [] }>()
/** The switches as the admin set them, null until the stored ones are there. */
const draft = defineModel<Record<CriticSite, boolean> | null>({ required: true })
const { t } = useI18n()
const { hasPermission } = usePermissions()
// The search server's page has a permission of its own.
const canOpenSearch = computed(() => hasPermission(Permission.ManageMetadataConfig))

const sites = computed(() => {
  const current = props.stored
  const edited = draft.value
  if (!current || !edited) return []
  return SITES.map((site) => {
    const id = `discover-critic-${site}`
    const on = edited[site]
    const offReason = on ? undefined : current.offReason[site]
    return { site, id, on, offReason, describedBy: offReason ? `${id}-off ${id}-hint` : `${id}-hint` }
  })
})

function setSite(site: CriticSite, enabled: boolean): void {
  if (draft.value) draft.value[site] = enabled
}

function retry(): void {
  emit('retry')
}
</script>

<template>
  <section aria-labelledby="discover-critics-title" data-testid="discover-critic-settings">
    <SettingsStrip title-id="discover-critics-title" :title="t('discoverCritics.heading')" />
    <div v-if="stored && draft" class="space-y-4 px-4 py-4 md:px-6">
      <i18n-t
        v-if="!stored.searchReady"
        keypath="discoverCritics.searchNeeded"
        tag="p"
        scope="global"
        class="text-xs text-muted-foreground"
        data-testid="discover-critic-search"
      >
        <template #page>
          <RouterLink v-if="canOpenSearch" :to="{ name: 'settings-discovery' }" class="text-primary hover:underline">
            {{ t('discoverCritics.searchPage') }}
          </RouterLink>
          <span v-else>{{ t('discoverCritics.searchPage') }}</span>
        </template>
      </i18n-t>
      <!-- Laid out as SettingsToggleField, which has no place for a second description. -->
      <div v-for="{ site, id, on, offReason, describedBy } in sites" :key="site" class="flex min-w-0 flex-col gap-1">
        <div class="flex items-center gap-2.5">
          <ToggleSwitch :id="id" :model-value="on" :aria-describedby="describedBy" @update:model-value="setSite(site, $event)" />
          <label :for="id" class="settings-label cursor-pointer">{{ t(`discoverCritics.sites.${site}`) }}</label>
        </div>
        <p v-if="offReason" :id="`${id}-off`" class="ps-[2.875rem] text-xs text-destructive">{{ t(`discoverCritics.${offReason}`) }}</p>
        <FieldHint :id="`${id}-hint`" :brief="t('discoverCritics.help')" class="ps-[2.875rem]" />
      </div>
    </div>
    <div v-else class="px-4 py-4 md:px-6">
      <SettingsLoadState :error="loadFailed ? t('discoverCritics.loadFailed') : null" @retry="retry" />
    </div>
  </section>
</template>
