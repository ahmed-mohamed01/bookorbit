<script setup lang="ts">
// Fork: Settings › Server › Fork settings. Open to every user; the admin sections check their own permission.
import { computed } from 'vue'
import { Permission } from '@bookorbit/types'

import AbsorbSettingsSyncSettings from '@/features/absorb-settings-sync/components/AbsorbSettingsSyncSettings.vue'
import MyStoredCopies from '@/features/absorb-settings-sync/components/MyStoredCopies.vue'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import DiscoverAiSettings from '@/features/recommendations/components/DiscoverAiSettings.vue'

const { hasPermission } = usePermissions()
const isAdmin = computed(() => hasPermission(Permission.ManageAppSettings))
</script>

<template>
  <div class="space-y-8">
    <AbsorbSettingsSyncSettings v-if="isAdmin" />
    <MyStoredCopies v-else />
    <DiscoverAiSettings v-if="isAdmin" />
  </div>
</template>
