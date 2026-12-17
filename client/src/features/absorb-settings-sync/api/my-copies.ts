// Fork: the signed-in user's own stored Lectern settings copies. The server scopes every route to the caller.
import { api } from '@/lib/api'
import { triggerBlobDownload } from '@/lib/download'
import type { AbsorbSettingsSyncDocument, AbsorbSettingsSyncVersion, AbsorbSettingsSyncVersionList } from '@bookorbit/types'

const BASE = '/api/v1/absorb-settings-sync'

/** The backup version the app writes. It refuses to restore a file without one. */
const BACKUP_VERSION = 3

/** A null id is a copy stored before the server kept history: only the latest-copy route has it. */
export type StoredCopy = Pick<AbsorbSettingsSyncVersion, 'createdAt' | 'deviceName' | 'bytes'> & { id: number | null }

export class SettingsSyncDisabledError extends Error {}

async function read<T>(path: string): Promise<T | null> {
  const res = await api(`${BASE}${path}`)
  if (res.ok) return (await res.json()) as T
  if (res.status === 404) return null
  const body = (await res.json().catch(() => null)) as { errorCode?: unknown } | null
  if (body?.errorCode === 'ABSORB_SETTINGS_SYNC_DISABLED') throw new SettingsSyncDisabledError()
  throw new Error(`HTTP ${res.status}`)
}

function describeLatest({ settings, updatedAt }: AbsorbSettingsSyncDocument): StoredCopy {
  const name = (settings.device as { name?: unknown } | null | undefined)?.name
  return {
    id: null,
    createdAt: updatedAt,
    deviceName: typeof name === 'string' && name.trim() ? name.trim() : null,
    bytes: new TextEncoder().encode(JSON.stringify(settings)).length,
  }
}

/** Newest first. Throws `SettingsSyncDisabledError` while the admin switch is off. */
export async function fetchMyCopies(): Promise<StoredCopy[]> {
  const versions = (await read<AbsorbSettingsSyncVersionList>('/versions'))?.versions ?? []
  if (versions.length > 0) return versions
  const latest = await read<AbsorbSettingsSyncDocument>('')
  return latest ? [describeLatest(latest)] : []
}

/** The server keeps the newest copy: it is the one devices sync from. */
export async function deleteMyCopy(id: number): Promise<void> {
  const res = await api(`${BASE}/versions/${id}`, { method: 'DELETE' })
  // Gone already, from another tab or the app: the reload drops its row.
  if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`)
}

/** Local time without a zone, as the app writes it: its restore dialog prints the day as it stands. */
function localTimestamp(iso: string): string {
  const at = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  return `${date}T${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}

/**
 * Logins and one device's own state. The app never syncs these, but its file restore applies them, so a
 * tampered copy could replace unsent progress or a login through an export. A denylist on purpose: an
 * allowlist would silently drop settings the app starts to sync later.
 */
const NEVER_EXPORTED = new Set([
  'accounts',
  'customHeaders',
  'pendingSyncs',
  'pendingOfflineListening',
  'offlineListening',
  'bookmarksPendingCreates',
  'bookmarksPendingDeletes',
  'pendingEbookProgress',
  'settingsSync',
  'customDownloadPath',
  'offlineMode',
])

function withoutUnsyncedKeys(stored: Record<string, unknown>): Record<string, unknown> {
  const backup = Object.fromEntries(Object.entries(stored).filter(([key]) => !NEVER_EXPORTED.has(key)))
  if (typeof backup.settings !== 'object' || backup.settings === null) return backup
  const { trustAllCerts: _trustAllCerts, ...settings } = backup.settings as Record<string, unknown>
  return { ...backup, settings }
}

/** Saves one stored copy as a backup file the app's Backup & Restore takes. */
export async function exportMyCopy({ id, createdAt: listedAt }: Pick<StoredCopy, 'id' | 'createdAt'>): Promise<void> {
  const copy = await read<AbsorbSettingsSyncDocument>(id === null ? '' : `/versions/${id}`)
  // The latest-copy route moves on with the next upload; it must not stand in for the copy that was listed.
  if (!copy || (id === null && copy.updatedAt !== listedAt)) throw new Error('This copy is gone')
  const createdAt = localTimestamp(copy.updatedAt)
  const backup = withoutUnsyncedKeys(copy.settings)
  const content = JSON.stringify({ ...backup, version: backup.version ?? BACKUP_VERSION, createdAt }, null, 2)
  const name = `lectern_backup_${createdAt.slice(0, 16).replace('T', '_').replace(':', '')}.absorb`
  // A JSON type can make the browser add .json to the .absorb name.
  triggerBlobDownload(new Blob([content], { type: 'application/octet-stream' }), name)
}
