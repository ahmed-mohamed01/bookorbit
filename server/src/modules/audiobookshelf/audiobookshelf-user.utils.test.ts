import { Permission } from '@bookorbit/types';
import { describe, it, expect } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { canSyncUnattended, describeError, isAbsConnected, isBookSyncOn, isEligibleSyncUser, resolveUserTimeZone } from './audiobookshelf-user.utils';

function makeUser(overrides: Partial<RequestUser> = {}): RequestUser {
  return {
    id: 1,
    username: 'reader',
    name: 'Reader',
    email: 'reader@example.com',
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 0,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    contentFilters: {} as RequestUser['contentFilters'],
    ...overrides,
  };
}

describe('isEligibleSyncUser', () => {
  it('is false for an inactive user even with the permission', () => {
    const user = makeUser({ active: false, permissions: [Permission.AudiobookshelfSync] });
    expect(isEligibleSyncUser(user)).toBe(false);
  });

  it('is true for an active superuser regardless of permissions', () => {
    const user = makeUser({ isSuperuser: true, permissions: [] });
    expect(isEligibleSyncUser(user)).toBe(true);
  });

  it('is true for an active non-superuser holding the AudiobookshelfSync permission', () => {
    const user = makeUser({ permissions: [Permission.AudiobookshelfSync] });
    expect(isEligibleSyncUser(user)).toBe(true);
  });

  it('is false for an active non-superuser without the permission', () => {
    const user = makeUser({ permissions: [] });
    expect(isEligibleSyncUser(user)).toBe(false);
  });
});

describe('isAbsConnected', () => {
  const full = { enabled: true, serverUrl: 'https://abs.example.com', apiToken: 'token-123' };

  it('is false for null or undefined settings', () => {
    expect(isAbsConnected(null)).toBe(false);
    expect(isAbsConnected(undefined)).toBe(false);
  });

  it('does not depend on which books sync', () => {
    expect(isAbsConnected({ ...full, enabled: false } as typeof full)).toBe(true);
  });

  it('waits for the user once the token was refused', () => {
    expect(canSyncUnattended({ ...full, tokenRejectedAt: null })).toBe(true);
    expect(canSyncUnattended({ ...full, tokenRejectedAt: new Date() })).toBe(false);
  });

  it('is false for an empty server url', () => {
    expect(isAbsConnected({ ...full, serverUrl: '' })).toBe(false);
  });

  it('is false for an empty api token', () => {
    expect(isAbsConnected({ ...full, apiToken: '' })).toBe(false);
  });

  it('is true when fully configured', () => {
    expect(isAbsConnected(full)).toBe(true);
  });
});

describe('isBookSyncOn', () => {
  it.each([
    [true, false, false, true],
    [true, true, true, false],
    [false, false, false, false],
    [false, false, true, true],
    [false, true, true, false],
  ])('all=%s excluded=%s included=%s gives %s', (enabled, syncExcluded, syncIncluded, on) => {
    expect(isBookSyncOn({ enabled }, { syncExcluded, syncIncluded })).toBe(on);
  });
});

describe('describeError', () => {
  it('uses the constructor name and a sanitized message for an Error', () => {
    const result = describeError(new TypeError('bad "value"\nsecond line'));
    expect(result.errorClass).toBe('TypeError');
    // sanitizeLogValue collapses newlines and escapes quotes
    expect(result.error).toBe('bad \\"value\\" second line');
  });

  it('uses errorClass "Error" and String(x) for a non-Error value', () => {
    const result = describeError('plain string failure');
    expect(result.errorClass).toBe('Error');
    expect(result.error).toBe('plain string failure');
  });

  it('stringifies and sanitizes a non-Error object value', () => {
    const result = describeError(42);
    expect(result.errorClass).toBe('Error');
    expect(result.error).toBe('42');
  });
});

describe('resolveUserTimeZone', () => {
  it('returns the user configured IANA time zone', () => {
    const user = makeUser({ settings: { timezone: 'America/New_York' } });
    expect(resolveUserTimeZone(user)).toBe('America/New_York');
  });

  it('falls back to UTC when the timezone is missing', () => {
    expect(resolveUserTimeZone(makeUser({ settings: {} }))).toBe('UTC');
  });

  it('falls back to UTC when settings has no timezone value', () => {
    const user = makeUser({ settings: { timezone: undefined } });
    expect(resolveUserTimeZone(user)).toBe('UTC');
  });
});
