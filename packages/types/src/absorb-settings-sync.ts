// Fork: Absorb settings sync. See FORK_MAINTENANCE.md.

export interface AbsorbSettingsSyncDocument {
  settings: Record<string, unknown>;
  updatedAt: string;
}

export interface AbsorbSettingsSyncUser {
  userId: number;
  username: string;
  name: string | null;
  updatedAt: string;
  bytes: number;
}

export interface AbsorbSettingsSyncAdminState {
  enabled: boolean;
  users: AbsorbSettingsSyncUser[];
}

export interface UpdateAbsorbSettingsSyncPayload {
  enabled: boolean;
}

export interface AbsorbSettingsSyncPurgeResult {
  deleted: number;
}
