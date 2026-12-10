// Fork: Absorb settings sync. See FORK_MAINTENANCE.md.

export interface AbsorbSettingsSyncDocument {
  settings: Record<string, unknown>;
  updatedAt: string;
}

export interface AbsorbSettingsSyncVersion {
  id: number;
  createdAt: string;
  deviceName: string | null;
  devicePlatform: string | null;
  appVersion: string | null;
  bytes: number;
}

export interface AbsorbSettingsSyncVersionList {
  versions: AbsorbSettingsSyncVersion[];
}

export interface AbsorbSettingsSyncUser {
  userId: number;
  username: string;
  name: string | null;
  updatedAt: string;
  bytes: number;
  versions: number;
  totalBytes: number;
  lastDevice: string | null;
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
