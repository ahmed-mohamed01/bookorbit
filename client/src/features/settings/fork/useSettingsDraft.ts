import { computed, ref, watch, type Ref } from 'vue'

/**
 * The editable copy of a settings page. When the stored settings change under it, fields nobody
 * touched take the new value and edited ones stay as they are.
 */
export function useSettingsDraft<T extends object>(stored: () => T | null) {
  const draft = ref(null) as Ref<T | null>
  let base: T | null = null

  function reset(): void {
    base = stored()
    draft.value = base && { ...base }
  }

  watch(
    stored,
    (next) => {
      const edited = draft.value
      if (!next || !edited || !base) return reset()
      const merged = { ...next }
      for (const key of Object.keys(next) as (keyof T)[]) {
        if (!Object.is(edited[key], base[key])) merged[key] = edited[key]
      }
      base = next
      draft.value = merged
    },
    { immediate: true },
  )

  /** Only the edited fields, so a save never puts back what someone else changed meanwhile. */
  const changes = computed<Partial<T>>(() => {
    const saved = stored()
    const edited = draft.value
    const changed: Partial<T> = {}
    if (!saved || !edited) return changed
    for (const key of Object.keys(saved) as (keyof T)[]) {
      if (!Object.is(saved[key], edited[key])) changed[key] = edited[key]
    }
    return changed
  })
  const unsaved = computed(() => Object.keys(changes.value).length)

  return { draft, changes, unsaved, reset }
}
