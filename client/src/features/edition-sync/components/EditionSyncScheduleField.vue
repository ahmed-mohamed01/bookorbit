<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { EDITION_SYNC_DEFAULT_CRON, EDITION_SYNC_RUN_HOURS_MAX, EDITION_SYNC_RUN_HOURS_MIN, isFiveFieldCronExpression } from '@bookorbit/types'
import { parseCronToHuman } from '@/features/library/utils/cron'
import SettingsNumber from '@/features/settings/fork/SettingsNumber.vue'
import SettingsSegmented from '@/features/settings/fork/SettingsSegmented.vue'
import SettingsStrip from '@/features/settings/fork/SettingsStrip.vue'
import { formatDate } from '@/i18n/formatters'
import { isDaily, isHourInWindow, runWindow, startOf, weekdayOf, withStart } from '../lib/run-window'

const KEY = 'editionSync.admin.schedule.'
const PRESETS = ['never', 'daily', 'weekly', 'custom'] as const
const SUNDAY = 0
const DAY_HOURS = 24
const TICKS = [0, 6, 12, 18, 24]
/** 2 January 2000 was a Sunday, so these days name the week. */
const WEEK = Array.from({ length: 7 }, (_, day) => new Date(2000, 0, 2 + day))

type Preset = (typeof PRESETS)[number]

const cronExpression = defineModel<string | null>('cronExpression', { required: true })
const runHours = defineModel<number>('runHours', { required: true })
const emit = defineEmits<{ 'update:valid': [value: boolean] }>()

const { t, locale } = useI18n()

function presetOf(cron: string | null): Preset {
  if (cron === null) return 'never'
  if (isDaily(cron)) return 'daily'
  return weekdayOf(cron) === null ? 'custom' : 'weekly'
}

/** Custom stays chosen while its expression is edited, also when that is empty or matches a preset. */
const customMode = ref(presetOf(cronExpression.value) === 'custom')
/** The last schedule there was, so coming back from Never brings its time back. */
let lastCron = cronExpression.value ?? EDITION_SYNC_DEFAULT_CRON

watch(cronExpression, (cron) => {
  if (cron) lastCron = cron
  if (presetOf(cron) === 'custom') customMode.value = true
})

/** A preset at the time of day the schedule already has. */
function cronFor(value: Preset): string | null {
  if (value === 'never') return null
  const current = cronExpression.value ?? lastCron
  if (value === 'custom') return current
  const { hour, minute } = startOf(current) ?? { hour: 2, minute: 0 }
  return `${minute} ${hour} * * ${value === 'daily' ? '*' : (weekdayOf(current) ?? SUNDAY)}`
}

const presets = computed(() => PRESETS.map((value) => ({ value, label: t(`${KEY}presets.${value}`) })))
const preset = computed<Preset>({
  get: () => (customMode.value ? 'custom' : presetOf(cronExpression.value)),
  set: (value) => {
    if (value === preset.value) return
    customMode.value = value === 'custom'
    cronExpression.value = cronFor(value)
  },
})

const start = computed(() => startOf(cronExpression.value))
const startText = computed(() => {
  const time = start.value
  return time ? [time.hour, time.minute].map((part) => String(part).padStart(2, '0')).join(':') : ''
})

const weekdays = computed(() => WEEK.map((date, value) => ({ value, label: formatDate(date, { weekday: 'long' }) })))
const weekday = computed({
  get: () => weekdayOf(cronExpression.value) ?? SUNDAY,
  set: (day: number) => {
    if (start.value) cronExpression.value = `${start.value.minute} ${start.value.hour} * * ${day}`
  },
})

const cronValid = computed(() => preset.value !== 'custom' || (!!cronExpression.value && isFiveFieldCronExpression(cronExpression.value)))
const hoursValid = computed(
  () => Number.isInteger(runHours.value) && runHours.value >= EDITION_SYNC_RUN_HOURS_MIN && runHours.value <= EDITION_SYNC_RUN_HOURS_MAX,
)
watch([cronValid, hoursValid], ([cronOk, hoursOk]) => emit('update:valid', cronOk && hoursOk), { immediate: true })

const openHours = computed(() => (cronValid.value ? runWindow(cronExpression.value, runHours.value) : null))

const summary = computed(() => {
  const cron = cronExpression.value
  if (preset.value === 'never') return t(`${KEY}human.never`)
  const when = cronValid.value && cron ? parseCronToHuman(cron, locale.value) : null
  if (!when || when === cron) return t(`${KEY}human.invalid`)
  if (!openHours.value) return t(`${KEY}description`, { when })
  const { startHour, minute, hours } = openHours.value
  const end = formatDate(new Date(2000, 0, 1, startHour + hours, minute), { hour: '2-digit', minute: '2-digit' })
  return t(`${KEY}descriptionUntil`, { when, end })
})

function open(hour: number): boolean {
  return openHours.value !== null && isHourInWindow(openHours.value, hour)
}

function moveStart(hour: number, minute: number): void {
  if (cronExpression.value) cronExpression.value = withStart(cronExpression.value, { hour, minute })
}

/** A half-typed time reads as empty, so the last whole one stays until it is complete. */
function handleStartInput(event: Event): void {
  const [hour, minute] = (event.target as HTMLInputElement).value.split(':').map(Number)
  if (hour !== undefined && minute !== undefined) moveStart(hour, minute)
}

function restoreStart(event: Event): void {
  ;(event.target as HTMLInputElement).value = startText.value
}

/** The hour the pointer went down on, while it is down. */
let pressedHour: number | null = null
/** Set once the pointer has left that hour: from then on it draws the window. */
let drawing = false

function hourAt(event: PointerEvent): number {
  const bar = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const hour = Math.floor(((event.clientX - bar.left) / bar.width) * DAY_HOURS)
  return Math.min(Math.max(hour, 0), DAY_HOURS - 1)
}

/** A click moves the start and keeps the length. */
function handleDayDown(event: PointerEvent): void {
  if (event.button !== 0) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  pressedHour = hourAt(event)
  drawing = false
  moveStart(pressedHour, 0)
}

function handleDayMove(event: PointerEvent): void {
  if (pressedHour === null) return
  const hour = hourAt(event)
  drawing ||= hour !== pressedHour
  if (!drawing) return
  moveStart(Math.min(hour, pressedHour), 0)
  runHours.value = Math.abs(hour - pressedHour) + 1
}

function handleDayEnd(): void {
  pressedHour = null
}

function handleCronInput(event: Event): void {
  cronExpression.value = (event.target as HTMLInputElement).value || null
}
</script>

<template>
  <section aria-labelledby="edition-sync-schedule-title">
    <SettingsStrip title-id="edition-sync-schedule-title" :title="t(`${KEY}title`)">
      <p class="shrink-0 text-xs text-muted-foreground">{{ t(`${KEY}serverTime`) }}</p>
    </SettingsStrip>
    <div class="px-4 py-4 md:px-6 md:pb-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <SettingsSegmented v-model="preset" :options="presets" :label="t(`${KEY}title`)" large />
        <div v-if="preset !== 'never' || !hoursValid" class="flex flex-wrap items-center gap-x-2 gap-y-3 text-sm text-muted-foreground">
          <select v-if="preset === 'weekly'" v-model.number="weekday" class="select-field w-auto" :aria-label="t(`${KEY}weekday`)">
            <option v-for="day in weekdays" :key="day.value" :value="day.value">{{ day.label }}</option>
          </select>
          <template v-if="start">
            <label for="edition-sync-start">{{ t(`${KEY}startAt`) }}</label>
            <input
              id="edition-sync-start"
              type="time"
              class="settings-control w-auto tabular-nums"
              :value="startText"
              @input="handleStartInput"
              @blur="restoreStart"
            />
          </template>
          <label for="edition-sync-hours">{{ t(`${KEY}runHours.title`) }}</label>
          <SettingsNumber
            id="edition-sync-hours"
            v-model="runHours"
            :label="t(`${KEY}runHours.title`)"
            :min="EDITION_SYNC_RUN_HOURS_MIN"
            :max="EDITION_SYNC_RUN_HOURS_MAX"
            :unit="t(`${KEY}runHours.unit`, { count: Number.isFinite(runHours) ? runHours : 0 })"
            :invalid="!hoursValid"
            :describedby="hoursValid ? undefined : 'edition-sync-hours-error'"
          />
        </div>
      </div>

      <div v-if="openHours" class="mt-4" dir="ltr" aria-hidden="true" data-testid="edition-sync-day">
        <div
          class="grid cursor-pointer touch-pan-y grid-cols-24 gap-0.5 select-none sm:gap-1"
          :title="t(`${KEY}dayHint`)"
          @pointerdown="handleDayDown"
          @pointermove="handleDayMove"
          @pointerup="handleDayEnd"
          @pointercancel="handleDayEnd"
        >
          <span
            v-for="hour in DAY_HOURS"
            :key="hour"
            class="h-6.5 rounded-[3px] transition-colors"
            :class="open(hour - 1) ? 'bg-primary' : 'bg-foreground/10'"
            :data-open="open(hour - 1)"
          />
        </div>
        <div class="mt-1 flex justify-between text-[11px] text-muted-foreground tabular-nums">
          <span v-for="tick in TICKS" :key="tick">{{ String(tick).padStart(2, '0') }}</span>
        </div>
      </div>

      <div v-if="preset === 'custom'" class="mt-4 grid gap-1.5">
        <label for="edition-sync-cron" class="settings-label">{{ t(`${KEY}cronExpression`) }}</label>
        <input
          id="edition-sync-cron"
          type="text"
          dir="ltr"
          :value="cronExpression ?? ''"
          :placeholder="EDITION_SYNC_DEFAULT_CRON"
          class="settings-control max-w-64 font-mono"
          :aria-invalid="cronValid ? undefined : 'true'"
          aria-describedby="edition-sync-cron-help"
          @input="handleCronInput"
        />
        <p id="edition-sync-cron-help" class="text-xs" :class="cronValid ? 'text-muted-foreground' : 'text-destructive'">
          {{ t(KEY + (cronValid ? 'cronFormat' : 'cronInvalid')) }}
        </p>
      </div>

      <p v-if="!hoursValid" id="edition-sync-hours-error" class="mt-3 text-xs text-destructive" role="alert">
        {{ t(`${KEY}runHours.invalid`, { min: EDITION_SYNC_RUN_HOURS_MIN, max: EDITION_SYNC_RUN_HOURS_MAX }) }}
      </p>
      <p v-else-if="cronValid" id="edition-sync-summary" class="mt-3 text-xs text-muted-foreground" aria-live="polite">{{ summary }}</p>
    </div>
  </section>
</template>
