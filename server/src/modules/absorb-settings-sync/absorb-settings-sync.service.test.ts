import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import type { AppSettingsService } from '../app-settings/app-settings.service';
import type { UserPreferencesRepository } from '../user-preferences/user-preferences.repository';
import type { AbsorbSettingsSyncRepository } from './absorb-settings-sync.repository';
import { ABSORB_SETTINGS_SYNC_DISABLED_CODE, ABSORB_SETTINGS_SYNC_ENABLED_KEY, AbsorbSettingsSyncService } from './absorb-settings-sync.service';

const admin = { id: 1 } as RequestUser;

function build(enabled: string | null) {
  const store = new Map<string, string>();
  if (enabled !== null) store.set(ABSORB_SETTINGS_SYNC_ENABLED_KEY, enabled);
  const appSettings = {
    getValue: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    setValue: vi.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    }),
  };
  let saved: { data: Record<string, unknown>; updatedAt: Date } | null = null;
  const preferences = {
    findByCategory: vi.fn(() => Promise.resolve(saved ? { ...saved } : undefined)),
    upsert: vi.fn((_userId: number, _category: string, data: Record<string, unknown>) => {
      saved = { data, updatedAt: new Date('2026-12-01T10:00:00Z') };
      return Promise.resolve();
    }),
  };
  const repository = {
    listStored: vi.fn(),
    deleteAll: vi.fn().mockResolvedValue(3),
    deleteForUser: vi.fn().mockResolvedValue(1),
  };
  const service = new AbsorbSettingsSyncService(
    appSettings as unknown as AppSettingsService,
    preferences as unknown as UserPreferencesRepository,
    repository as unknown as AbsorbSettingsSyncRepository,
  );
  return { service, appSettings, preferences, repository };
}

describe('AbsorbSettingsSyncService', () => {
  it('is off when the switch was never set', async () => {
    const { service } = build(null);
    await expect(service.isEnabled()).resolves.toBe(false);
  });

  it('refuses reads and writes with the disabled code while the switch is off', async () => {
    const { service, preferences } = build('false');

    const read = await service.get(5).catch((e: unknown) => e);
    const write = await service.put(5, { a: 1 }).catch((e: unknown) => e);

    for (const error of [read, write]) {
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ errorCode: ABSORB_SETTINGS_SYNC_DISABLED_CODE });
    }
    expect(preferences.upsert).not.toHaveBeenCalled();
  });

  it('answers 404 when the user has nothing stored', async () => {
    const { service } = build('true');
    await expect(service.get(5)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('round trips a nested settings object without changing it', async () => {
    const { service, preferences } = build('true');
    const settings = { theme: 'dark', player: { speed: 1.25, skips: [10, 30], nested: { deep: { flag: true } } } };

    await service.put(5, settings);
    const document = await service.get(5);

    expect(preferences.upsert).toHaveBeenCalledWith(5, 'absorb_settings', settings);
    expect(document).toEqual({ settings, updatedAt: '2026-12-01T10:00:00.000Z' });
  });

  it('lists stored users with ISO dates and reports the switch', async () => {
    const { service, repository } = build('true');
    repository.listStored.mockResolvedValue([{ userId: 2, username: 'sam', name: 'Sam', updatedAt: new Date('2026-12-02T00:00:00Z'), bytes: 120 }]);

    await expect(service.getAdminState()).resolves.toEqual({
      enabled: true,
      users: [{ userId: 2, username: 'sam', name: 'Sam', updatedAt: '2026-12-02T00:00:00.000Z', bytes: 120 }],
    });
  });

  it('stores the switch as a string and returns the new state', async () => {
    const { service, appSettings, repository } = build(null);
    repository.listStored.mockResolvedValue([]);

    await expect(service.setEnabled(admin, true)).resolves.toEqual({ enabled: true, users: [] });
    expect(appSettings.setValue).toHaveBeenCalledWith(ABSORB_SETTINGS_SYNC_ENABLED_KEY, 'true');
  });

  it('purges one user or everyone, even with the switch off', async () => {
    const { service, repository } = build('false');

    await service.purgeUser(admin, 7);
    await expect(service.purgeAll(admin)).resolves.toEqual({ deleted: 3 });

    expect(repository.deleteForUser).toHaveBeenCalledWith(7);
    expect(repository.deleteAll).toHaveBeenCalled();
  });

  it('rethrows a failed purge', async () => {
    const { service, repository } = build('true');
    repository.deleteAll.mockRejectedValue(new Error('db down'));

    await expect(service.purgeAll(admin)).rejects.toThrow('db down');
  });
});
