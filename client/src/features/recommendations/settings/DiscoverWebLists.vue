<script setup lang="ts">
// Fork: the daily search for book lists, with what the last one added.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Search } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import type { WebListsSettings, WebListsStatus } from '../api/web-lists'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'

const props = defineProps<{ status: WebListsStatus | null; canRun: boolean }>()
const emit = defineEmits<{ run: [] }>()
const draft = defineModel<WebListsSettings>({ required: true })
const { t } = useI18n()

const last = computed(() => props.status?.last ?? null)
const lastRun = computed(() => {
  if (props.status?.running) return t('discoverAi.run.running')
  if (!last.value) return t('discoverAi.run.never')
  const { startedAt, stopped, lists } = last.value
  const when = formatRelativeTimeFromNow(startedAt, { smallestUnit: 'minute' })
  if (stopped && stopped !== 'time') return t(`discoverAi.run.stopped.${stopped}`, { when })
  return t('discoverAi.run.last', { when, count: lists.length })
})
const found = computed(() =>
  (last.value?.lists ?? []).map(({ listId, title, url, books }) => {
    const site = siteOf(url)
    // Lists without a site name are titled "example.com: Title", and the site has its own line here.
    return { listId, title: site && title.startsWith(`${site}: `) ? title.slice(site.length + 2) : title, site, count: books.length }
  }),
)

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const blocked = computed(() => draft.value.collider && !!props.status?.colliderBlocked)

function setAddress(event: Event): void {
  draft.value.searchUrl = (event.target as HTMLInputElement).value.trim() || null
}

function run(): void {
  emit('run')
}
</script>

<template>
  <section aria-labelledby="discover-web-title" data-testid="discover-web-lists">
    <SettingsStrip title-id="discover-web-title" :title="t('discoverAi.heading')">
      <ToggleSwitch
        id="discover-ai-enabled"
        v-model="draft.enabled"
        :aria-label="t('discoverAi.enabled.label')"
        aria-describedby="discover-ai-enabled-hint"
      />
    </SettingsStrip>
    <div class="grid @min-[48rem]:grid-cols-2">
      <div class="flex min-w-0 flex-col gap-4 px-4 py-4 md:px-6 md:pb-5">
        <p id="discover-ai-enabled-hint" class="settings-prose text-[13px] text-foreground">{{ t('discoverAi.enabled.help') }}</p>
        <SettingsField
          v-slot="{ describedBy }"
          input-id="discover-ai-search"
          :label="t('discoverAi.search.label')"
          :brief="t('discoverAi.search.help')"
        >
          <input
            id="discover-ai-search"
            type="url"
            class="settings-control"
            placeholder="http://192.168.1.10:8082"
            maxlength="500"
            :value="draft.searchUrl ?? ''"
            :aria-describedby="describedBy"
            @input="setAddress"
          />
        </SettingsField>
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <label for="discover-ai-collider" class="settings-label">{{ t('discoverAi.collider.label') }}</label>
            <p id="discover-ai-collider-hint" class="settings-hint settings-prose">{{ t('discoverAi.collider.help') }}</p>
            <p v-if="blocked" class="mt-1 text-xs text-destructive" role="status" data-testid="discover-ai-collider-blocked">
              {{ t('discoverAi.collider.blocked') }}
            </p>
          </div>
          <ToggleSwitch id="discover-ai-collider" v-model="draft.collider" :disabled="!draft.enabled" aria-describedby="discover-ai-collider-hint" />
        </div>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            size="sm"
            variant="outline"
            type="button"
            :disabled="!canRun || status?.running"
            :title="canRun || status?.running ? undefined : t(draft.enabled ? 'discoverAi.run.saveChanges' : 'discoverAi.run.saveFirst')"
            data-testid="discover-ai-run"
            @click="run"
          >
            <Search :size="13" aria-hidden="true" />
            {{ t('discoverAi.run.now') }}
          </Button>
          <p class="min-w-0 flex-1 text-xs text-muted-foreground" role="status" data-testid="discover-ai-last-run">{{ lastRun }}</p>
        </div>
      </div>
      <div class="min-w-0 border-t border-border px-4 py-4 md:px-6 md:pb-5 @min-[48rem]:border-s @min-[48rem]:border-t-0">
        <h4 class="settings-label">{{ t('discoverAi.found.title') }}</h4>
        <ul v-if="found.length" class="mt-1.5 max-h-56 divide-y divide-border/70 overflow-y-auto" data-testid="discover-ai-found">
          <li v-for="list in found" :key="list.listId" class="flex items-center justify-between gap-4 py-2">
            <span class="min-w-0">
              <span class="block truncate text-[13px] font-medium text-foreground" :title="list.title">{{ list.title }}</span>
              <span class="block truncate text-xs text-muted-foreground">{{ list.site }}</span>
            </span>
            <span class="shrink-0 text-xs text-muted-foreground tabular-nums">{{ t('discoverAi.found.books', { count: list.count }) }}</span>
          </li>
        </ul>
        <p v-else class="settings-hint settings-prose mt-1.5">{{ last ? t('discoverAi.found.none') : t('discoverAi.found.never') }}</p>
      </div>
    </div>
  </section>
</template>
