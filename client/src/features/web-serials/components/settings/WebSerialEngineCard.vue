<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Loader2, Pencil, Plug, Plus, Puzzle, ScrollText, ShieldCheck, TriangleAlert } from '@lucide/vue'
import type { WebSerialEngineHealth, WebSerialKind, WebSerialNovelEngine } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ConnectionHealth from '@/features/settings/ConnectionHealth.vue'

const props = defineProps<{
  kind: WebSerialKind
  url: string | null
  health: WebSerialEngineHealth | null
  testing: boolean
  testError: string | null
  novelEngine?: WebSerialNovelEngine
}>()

const emit = defineEmits<{ test: []; edit: []; manage: [] }>()

const { t } = useI18n()

const configured = computed(() => Boolean(props.url))
const failed = computed(() => configured.value && (props.health?.ok === false || props.testError !== null))
const errorText = computed(() => props.testError ?? props.health?.error ?? t('webSerials.settings.card.failedFallback'))
const metaParts = computed(() => {
  const parts: string[] = []
  if (props.health?.ok) {
    if (props.health.version) parts.push(props.health.version)
    parts.push(t(`webSerials.settings.card.sources.${props.kind}`, { count: props.health.searchableSources }))
  }
  return parts
})
const solverDetected = computed(() => props.kind === 'novel' && props.health?.ok === true && props.health.solver === true)
const titleId = computed(() => `web-serials-engine-${props.kind}`)
const engineLabel = computed(() =>
  props.kind === 'novel' && props.novelEngine
    ? t(`webSerials.settings.card.novel.engines.${props.novelEngine}`)
    : t(`webSerials.settings.card.${props.kind}.engine`),
)

function handleTest() {
  emit('test')
}

function handleManage() {
  emit('manage')
}

function handleEdit() {
  emit('edit')
}
</script>

<template>
  <section class="min-w-0 px-4 py-4 md:px-6 md:pb-5" :aria-labelledby="titleId">
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div class="flex min-w-0 items-center gap-3">
        <span
          class="grid size-8.5 shrink-0 place-items-center rounded-lg"
          :class="
            failed
              ? 'bg-destructive/12 text-destructive'
              : configured
                ? 'bg-primary/15 text-primary'
                : 'bg-foreground/6 text-muted-foreground ring-1 ring-border'
          "
          aria-hidden="true"
        >
          <TriangleAlert v-if="failed" :size="17" />
          <BookOpen v-else-if="kind === 'manga'" :size="17" />
          <ScrollText v-else :size="17" />
        </span>
        <div class="min-w-0">
          <h4 :id="titleId" class="text-sm font-semibold text-foreground">{{ t(`webSerials.settings.card.${kind}.title`) }}</h4>
          <p class="text-xs text-muted-foreground">{{ engineLabel }}</p>
        </div>
      </div>
      <ConnectionHealth :last-tested-at="health?.checkedAt ?? null" :last-test-ok="health?.ok ?? null" :enabled="configured" />
    </div>

    <template v-if="configured">
      <p class="mt-3 font-mono text-xs break-all text-muted-foreground">{{ url }}</p>
      <p v-if="metaParts.length" class="mt-1 text-sm font-medium">{{ metaParts.join(' · ') }}</p>
      <span
        v-if="solverDetected"
        class="mt-2 inline-flex h-[22px] items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2 text-xs font-medium whitespace-nowrap text-success"
        :title="t('webSerials.settings.card.solverHint')"
        data-testid="engine-solver"
      >
        <ShieldCheck :size="12" aria-hidden="true" />
        {{ t('webSerials.settings.card.solver') }}
      </span>

      <div v-if="failed" role="alert" class="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
        <p>{{ errorText }}</p>
        <p class="mt-1 text-xs">{{ t('webSerials.settings.card.failedHint') }}</p>
      </div>

      <div class="mt-3.5 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" type="button" @click="handleManage">
          <Puzzle :size="14" aria-hidden="true" />
          {{ t('webSerials.settings.card.manageSources') }}
        </Button>
        <Button size="sm" variant="ghost" type="button" :disabled="testing" @click="handleTest">
          <Loader2 v-if="testing" class="animate-spin" aria-hidden="true" />
          <Plug v-else :size="14" aria-hidden="true" />
          {{ t('webSerials.settings.card.test') }}
        </Button>
        <Button size="sm" variant="ghost" type="button" @click="handleEdit">
          <Pencil :size="14" aria-hidden="true" />
          {{ t('webSerials.settings.card.edit') }}
        </Button>
      </div>
    </template>

    <template v-else>
      <p class="mt-3 text-xs text-muted-foreground">{{ t(`webSerials.settings.card.${kind}.empty`) }}</p>
      <Button size="sm" type="button" class="mt-3.5" @click="handleEdit">
        <Plus :size="14" aria-hidden="true" />
        {{ t('webSerials.settings.card.connect') }}
      </Button>
    </template>
  </section>
</template>
