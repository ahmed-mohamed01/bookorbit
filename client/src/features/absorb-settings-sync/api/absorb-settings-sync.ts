// Fork: Absorb settings sync. Thin wrappers over /api/v1/absorb-settings-sync/admin.
import { api } from '@/lib/api'
import type { AbsorbSettingsSyncAdminState, AbsorbSettingsSyncPurgeResult, UpdateAbsorbSettingsSyncPayload } from '@bookorbit/types'

const BASE = '/api/v1/absorb-settings-sync/admin'

async function checked(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res
}

export async function fetchAbsorbSettingsSync(): Promise<AbsorbSettingsSyncAdminState> {
  return (await checked(await api(BASE))).json() as Promise<AbsorbSettingsSyncAdminState>
}

export async function updateAbsorbSettingsSync(payload: UpdateAbsorbSettingsSyncPayload): Promise<AbsorbSettingsSyncAdminState> {
  const res = await api(BASE, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  return (await checked(res)).json() as Promise<AbsorbSettingsSyncAdminState>
}

export async function purgeAbsorbSettingsUser(userId: number): Promise<void> {
  await checked(await api(`${BASE}/users/${userId}`, { method: 'DELETE' }))
}

export async function purgeAbsorbSettingsAll(): Promise<AbsorbSettingsSyncPurgeResult> {
  return (await checked(await api(`${BASE}/users`, { method: 'DELETE' }))).json() as Promise<AbsorbSettingsSyncPurgeResult>
}
