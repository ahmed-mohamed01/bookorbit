<script setup lang="ts">
// Fork: Settings › Server › Fork settings. Open to every user; the admin sections check their own permission.
import { computed, ref } from 'vue'
import { Permission } from '@bookorbit/types'

import AbsorbSettingsSyncSettings from '@/features/absorb-settings-sync/components/AbsorbSettingsSyncSettings.vue'
import MyStoredCopies from '@/features/absorb-settings-sync/components/MyStoredCopies.vue'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import DiscoverAiSettings from '@/features/recommendations/components/DiscoverAiSettings.vue'
import DiscoverCriticSettings from '@/features/recommendations/components/DiscoverCriticSettings.vue'
import DiscoverTasteRankingSettings from '@/features/recommendations/components/DiscoverTasteRankingSettings.vue'

const { hasPermission } = usePermissions()
const isAdmin = computed(() => hasPermission(Permission.ManageAppSettings))
const criticSettings = ref<InstanceType<typeof DiscoverCriticSettings> | null>(null)

/** The critic settings say whether the search server saved above is set. */
function handleDiscoverSaved(): void {
  void criticSettings.value?.load()
}
</script>

<template>
  <div class="space-y-8">
    <AbsorbSettingsSyncSettings v-if="isAdmin" />
    <MyStoredCopies v-else />
    <template v-if="isAdmin">
      <DiscoverTasteRankingSettings />
      <DiscoverAiSettings @saved="handleDiscoverSaved" />
      <DiscoverCriticSettings ref="criticSettings" />
    </template>
  </div>
</template>
