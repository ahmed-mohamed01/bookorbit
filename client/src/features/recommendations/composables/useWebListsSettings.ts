// Fork: the web lists and Ollama settings shown on Settings › Fork settings › Discovery.
import { computed, ref, watch } from 'vue'
import {
  fetchWebListsSettings,
  fetchWebListsStatus,
  LOCAL_AI_JOBS,
  runWebLists,
  saveWebListsSettings,
  type LocalAiJob,
  type WebListsSettings,
  type WebListsStatus,
} from '../api/web-lists'

export const MIN_TIMEOUT = 15
export const MAX_TIMEOUT = 300
const STATUS_POLL_MS = 5_000

export function useWebListsSettings() {
  const saved = ref<WebListsSettings | null>(null)
  const draft = ref<WebListsSettings | null>(null)
  const status = ref<WebListsStatus | null>(null)
  const loadFailed = ref(false)
  const saving = ref(false)
  const starting = ref(false)

  /** Without an Ollama address its other fields are not shown, so they cannot hold back a save. */
  const timeoutValid = computed(() => {
    if (!draft.value?.modelUrl) return true
    const seconds = draft.value.localTimeoutSeconds
    return Number.isInteger(seconds) && seconds >= MIN_TIMEOUT && seconds <= MAX_TIMEOUT
  })

  function keep(settings: WebListsSettings): void {
    const { enabled, searchUrl, modelUrl, model, localJobs, localTimeoutSeconds, collider } = settings
    saved.value = { enabled, searchUrl, modelUrl, model, localJobs, localTimeoutSeconds, collider }
    discard()
  }

  function discard(): void {
    draft.value = saved.value && { ...saved.value, localJobs: [...saved.value.localJobs] }
  }

  async function load(): Promise<void> {
    loadFailed.value = false
    try {
      const [settings, current] = await Promise.all([fetchWebListsSettings(), fetchWebListsStatus().catch(() => null)])
      status.value = current
      keep(settings)
    } catch {
      loadFailed.value = true
    }
  }

  function setJob(job: LocalAiJob, local: boolean): void {
    if (draft.value) draft.value.localJobs = LOCAL_AI_JOBS.filter((other) => (other === job ? local : draft.value!.localJobs.includes(other)))
  }

  /** Throws the server's own words when it refuses an address. */
  async function save(): Promise<void> {
    if (!draft.value || !saved.value) return
    const { model, localTimeoutSeconds } = saved.value
    saving.value = true
    try {
      keep(await saveWebListsSettings(draft.value.modelUrl ? draft.value : { ...draft.value, model, localTimeoutSeconds }))
    } finally {
      saving.value = false
    }
  }

  async function run(): Promise<boolean> {
    starting.value = true
    try {
      const { started } = await runWebLists()
      const current = await fetchWebListsStatus().catch(() => status.value)
      // The server answers before the search is under way, so its first status can still say it is not running.
      status.value = { nextRunAt: null, last: null, ...current, running: started || !!current?.running }
      return started
    } finally {
      starting.value = false
    }
  }

  watch(
    () => !!status.value?.running,
    (running, _, onCleanup) => {
      if (!running) return
      const timer = setInterval(async () => {
        const current = await fetchWebListsStatus().catch(() => null)
        if (current) status.value = current
      }, STATUS_POLL_MS)
      onCleanup(() => clearInterval(timer))
    },
  )

  return { saved, draft, status, loadFailed, saving, starting, timeoutValid, discard, load, setJob, save, run }
}
