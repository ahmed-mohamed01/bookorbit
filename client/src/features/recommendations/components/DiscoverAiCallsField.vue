<script setup lang="ts">
// Fork: the daily limit on Discover's background AI calls and the part kept for readers' reviews, on the AI page's book opinions row.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import SettingsField from '@/features/settings/components/SettingsField.vue'

const props = defineProps<{ id: string; error: string | null; reviewsError: string | null }>()
const draft = defineModel<string>()
const reviews = defineModel<string>('reviews')

const { t } = useI18n()
const inputId = computed(() => `${props.id}-server-calls`)
const reviewsId = computed(() => `${props.id}-review-calls`)
</script>

<template>
  <SettingsField
    v-slot="{ describedBy, invalid }"
    :label="t('discoverAi.serverCalls.label')"
    :input-id="inputId"
    :brief="t('discoverAi.serverCalls.brief')"
    :error="error"
  >
    <input
      :id="inputId"
      v-model="draft"
      type="text"
      inputmode="numeric"
      class="settings-control tabular-nums"
      :aria-describedby="describedBy"
      :aria-invalid="invalid"
      data-testid="ai-feature-server-calls"
    />
  </SettingsField>
  <SettingsField
    v-slot="{ describedBy, invalid }"
    :label="t('discoverAi.reviewCalls.label')"
    :input-id="reviewsId"
    :brief="t('discoverAi.reviewCalls.brief')"
    :error="reviewsError"
  >
    <input
      :id="reviewsId"
      v-model="reviews"
      type="text"
      inputmode="numeric"
      class="settings-control tabular-nums"
      :aria-describedby="describedBy"
      :aria-invalid="invalid"
      data-testid="ai-feature-review-calls"
    />
  </SettingsField>
</template>
