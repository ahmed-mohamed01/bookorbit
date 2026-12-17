import 'reflect-metadata';
import { ValidationPipe, type ArgumentMetadata } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { UpsertUserPreferenceDto } from '../user-preferences/dto/upsert-user-preference.dto';
import { AbsorbSettingsSyncAdminController, AbsorbSettingsSyncController } from './absorb-settings-sync.controller';
import type { AbsorbSettingsSyncService } from './absorb-settings-sync.service';

const user = { id: 3 } as RequestUser;

function service() {
  return {
    get: vi.fn().mockResolvedValue({ settings: { a: 1 }, updatedAt: 'x' }),
    put: vi.fn().mockResolvedValue(undefined),
    listVersions: vi.fn().mockResolvedValue({ versions: [] }),
    getVersion: vi.fn().mockResolvedValue({ settings: { b: 2 }, updatedAt: 'x' }),
    deleteVersion: vi.fn().mockResolvedValue(undefined),
    getAdminState: vi.fn().mockResolvedValue({ enabled: true, users: [] }),
    setEnabled: vi.fn().mockResolvedValue({ enabled: false, users: [] }),
    purgeUser: vi.fn().mockResolvedValue(undefined),
    purgeAll: vi.fn().mockResolvedValue({ deleted: 2 }),
  };
}

describe('AbsorbSettingsSyncController', () => {
  it('has no permission requirement and scopes every call to the caller', async () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, AbsorbSettingsSyncController)).toBeUndefined();
    const svc = service();
    const controller = new AbsorbSettingsSyncController(svc as unknown as AbsorbSettingsSyncService);

    await controller.get(user);
    await controller.put({ settings: { b: 2 } }, user);
    await controller.listVersions(user);
    await controller.getVersion(12, user);
    await controller.deleteVersion(12, user);

    expect(svc.get).toHaveBeenCalledWith(3);
    expect(svc.put).toHaveBeenCalledWith(3, { b: 2 });
    expect(svc.listVersions).toHaveBeenCalledWith(3);
    expect(svc.getVersion).toHaveBeenCalledWith(3, 12);
    expect(svc.deleteVersion).toHaveBeenCalledWith(3, 12);
  });

  it('keeps nested keys through the global validation pipe', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const metadata: ArgumentMetadata = { type: 'body', metatype: UpsertUserPreferenceDto };
    const body = { settings: { theme: 'dark', device: { name: 'Phone', platform: 'iOS' }, player: { speed: 1.5, deep: { list: [1, { x: 'y' }] } } } };

    const result = (await pipe.transform(structuredClone(body), metadata)) as UpsertUserPreferenceDto;

    expect(result.settings).toEqual(body.settings);
  });

  it('still rejects unknown top-level keys and a non-object settings value', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const metadata: ArgumentMetadata = { type: 'body', metatype: UpsertUserPreferenceDto };

    await expect(pipe.transform({ settings: { a: 1 }, extra: true }, metadata)).rejects.toThrow();
    await expect(pipe.transform({ settings: 'nope' }, metadata)).rejects.toThrow();
  });
});

describe('AbsorbSettingsSyncAdminController', () => {
  it('requires the manage app settings permission', () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, AbsorbSettingsSyncAdminController)).toBe(Permission.ManageAppSettings);
  });

  it('passes the admin calls through to the service', async () => {
    const svc = service();
    const controller = new AbsorbSettingsSyncAdminController(svc as unknown as AbsorbSettingsSyncService);

    await expect(controller.getState()).resolves.toEqual({ enabled: true, users: [] });
    await controller.update({ enabled: false }, user);
    await controller.purgeUser(9, user);
    await expect(controller.purgeAll(user)).resolves.toEqual({ deleted: 2 });

    expect(svc.setEnabled).toHaveBeenCalledWith(user, false);
    expect(svc.purgeUser).toHaveBeenCalledWith(user, 9);
    expect(svc.purgeAll).toHaveBeenCalledWith(user);
  });
});
