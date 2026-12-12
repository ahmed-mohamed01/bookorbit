import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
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
  };
  const repository = {
    saveVersion: vi.fn((_userId: number, data: Record<string, unknown>) => {
      saved = { data, updatedAt: new Date('2026-12-01T10:00:00Z') };
      return Promise.resolve({ bytes: 120, pruned: 0 });
    }),
    listVersions: vi.fn(),
    findVersion: vi.fn(),
    deleteVersion: vi.fn(),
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
    const { service, preferences, repository } = build('false');

    for (const request of [
      service.get(5),
      service.put(5, { a: 1 }),
      service.listVersions(5),
      service.getVersion(5, 42),
      service.deleteVersion(5, 42),
    ]) {
      const error = await request.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ errorCode: ABSORB_SETTINGS_SYNC_DISABLED_CODE });
    }
    expect(preferences.findByCategory).not.toHaveBeenCalled();
    expect(repository.saveVersion).not.toHaveBeenCalled();
    expect(repository.listVersions).not.toHaveBeenCalled();
    expect(repository.findVersion).not.toHaveBeenCalled();
    expect(repository.deleteVersion).not.toHaveBeenCalled();
  });

  it('answers 404 when the user has nothing stored', async () => {
    const { service } = build('true');
    await expect(service.get(5)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('round trips a nested settings object without changing it', async () => {
    const { service, repository } = build('true');
    const settings = { theme: 'dark', player: { speed: 1.25, skips: [10, 30], nested: { deep: { flag: true } } } };

    await service.put(5, settings);
    const document = await service.get(5);

    expect(repository.saveVersion).toHaveBeenCalledWith(5, settings);
    expect(document).toEqual({ settings, updatedAt: '2026-12-01T10:00:00.000Z' });
  });

  it('lists version metadata for the caller with ISO timestamps', async () => {
    const { service, repository } = build('true');
    const metadata = { id: 11, deviceName: 'Phone', devicePlatform: 'iOS', appVersion: '1.2.3', bytes: 100 };
    repository.listVersions.mockImplementation((userId: number) =>
      Promise.resolve(userId === 5 ? [{ ...metadata, createdAt: new Date('2026-12-01T10:00:00Z') }] : []),
    );

    await expect(service.listVersions(5)).resolves.toEqual({ versions: [{ ...metadata, createdAt: '2026-12-01T10:00:00.000Z' }] });
    await expect(service.listVersions(6)).resolves.toEqual({ versions: [] });
  });

  it('returns the version to its owner and 404 for the same ID to another user', async () => {
    const { service, repository } = build('true');
    repository.findVersion.mockImplementation((userId: number, id: number) =>
      Promise.resolve(userId === 5 && id === 42 ? { settings: { theme: 'dark' }, createdAt: new Date('2026-12-01T10:00:00Z') } : undefined),
    );

    await expect(service.getVersion(5, 42)).resolves.toEqual({ settings: { theme: 'dark' }, updatedAt: '2026-12-01T10:00:00.000Z' });
    await expect(service.getVersion(6, 42)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getVersion(5, 2_147_483_648)).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.findVersion).toHaveBeenCalledTimes(2);
  });

  it('deletes an older copy, refuses the latest and answers 404 for a missing one', async () => {
    const { service, repository } = build('true');

    repository.deleteVersion.mockResolvedValueOnce('deleted');
    await expect(service.deleteVersion(5, 42)).resolves.toBeUndefined();
    expect(repository.deleteVersion).toHaveBeenCalledWith(5, 42);

    repository.deleteVersion.mockResolvedValueOnce('latest');
    await expect(service.deleteVersion(5, 43)).rejects.toBeInstanceOf(ConflictException);

    repository.deleteVersion.mockResolvedValueOnce('missing');
    await expect(service.deleteVersion(5, 44)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deleteVersion(5, 2_147_483_648)).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.deleteVersion).toHaveBeenCalledTimes(3);
  });

  it('lists stored users with ISO dates and reports the switch', async () => {
    const { service, repository } = build('true');
    const user = { userId: 2, username: 'sam', name: 'Sam', bytes: 120, versions: 2, totalBytes: 250, lastDevice: 'Phone' };
    repository.listStored.mockResolvedValue([{ ...user, updatedAt: new Date('2026-12-02T00:00:00Z') }]);

    await expect(service.getAdminState()).resolves.toEqual({
      enabled: true,
      users: [{ ...user, updatedAt: '2026-12-02T00:00:00.000Z' }],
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
