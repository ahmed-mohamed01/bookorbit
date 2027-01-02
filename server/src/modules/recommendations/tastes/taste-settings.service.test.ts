import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { TASTE_SETTINGS_KEY, TasteSettingsService } from './taste-settings.service';
import { memoryCache } from './testing';

const OFF = { enabled: false, connectionId: null, model: null };

function setup() {
  const { memory, markAllDue, cache } = memoryCache();
  const connections = { getRow: (id: number) => (id === 1 ? Promise.resolve({ id }) : Promise.reject(new NotFoundException())) };
  return { memory, markAllDue, settings: new TasteSettingsService(cache, connections as never) };
}

describe('TasteSettingsService', () => {
  it('is off with no model until an admin chooses one', async () => {
    const { settings } = setup();
    expect(await settings.get()).toEqual(OFF);
    expect(await settings.matchModel()).toBeNull();
  });

  it.each([null, 'text', 7, [], { enabled: true }, { enabled: 'yes', connectionId: -1, model: 9 }, { enabled: true, connectionId: 1.5, model: ' ' }])(
    'reads the damaged row %j as off, and can still save over it',
    async (row) => {
      const { memory, settings } = setup();
      await memory.set(...TASTE_SETTINGS_KEY, row);
      expect(await settings.get()).toEqual(OFF);
      const chosen = { enabled: true, connectionId: 1, model: 'm' };
      expect(await settings.set(chosen)).toEqual(chosen);
      expect(await settings.get()).toEqual(chosen);
    },
  );

  it.each([
    ['no saved row, as on a fresh install or an upgrade', undefined],
    ['a saved row with a model and the switch off', { enabled: false, connectionId: 1, model: 'm' }],
    ['a saved row from before there was a switch', { connectionId: 1, model: 'm' }],
  ])('names no model to use with %s', async (_, row) => {
    const { memory, settings } = setup();
    if (row) await memory.set(...TASTE_SETTINGS_KEY, row);
    expect((await settings.get()).enabled).toBe(false);
    expect((await settings.get()).model).toBe(row?.model ?? null);
    expect(await settings.matchModel()).toBeNull();
  });

  it('answers off when the row cannot be read', async () => {
    const settings = new TasteSettingsService({ get: () => Promise.reject(new SyntaxError('bad json')) } as never, {} as never);
    expect(await settings.get()).toEqual(OFF);
  });

  it('changes nothing when the saved row cannot be read, so the chosen model is not lost', async () => {
    const set = vi.fn();
    const settings = new TasteSettingsService({ get: () => Promise.reject(new Error('database down')), set } as never, {} as never);
    await expect(settings.set({ enabled: false })).rejects.toThrow('database down');
    await expect(settings.matchModel()).rejects.toThrow('database down');
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps what a change leaves out', async () => {
    const { settings } = setup();
    await settings.set({ connectionId: 1, model: ' vendor/embed ' });
    expect(await settings.set({ enabled: true })).toEqual({ enabled: true, connectionId: 1, model: 'vendor/embed' });
    expect(await settings.matchModel()).toEqual({ connectionId: 1, model: 'vendor/embed' });
  });

  it('refuses to be on without a model, and changes nothing', async () => {
    const { settings } = setup();
    await expect(settings.set({ enabled: true })).rejects.toThrow(BadRequestException);
    await expect(settings.set({ enabled: true, connectionId: 1, model: '  ' })).rejects.toThrow(BadRequestException);
    await expect(settings.set({ enabled: true, model: 'm' })).rejects.toThrow(BadRequestException);
    expect(await settings.get()).toEqual(OFF);
    await settings.set({ enabled: true, connectionId: 1, model: 'm' });
    await expect(settings.set({ model: null })).rejects.toThrow(BadRequestException);
    expect(await settings.set({ enabled: false, model: null })).toEqual({ enabled: false, connectionId: 1, model: null });
  });

  it('asks for new picks when it is turned on or off or the model changes, and not otherwise', async () => {
    const { settings, markAllDue } = setup();
    const due = async (change: Parameters<typeof settings.set>[0]) => {
      markAllDue.mockClear();
      await settings.set(change);
      return markAllDue.mock.calls.length;
    };
    expect(await due({ connectionId: 1 })).toBe(0);
    expect(await due({ model: 'm' })).toBe(1);
    expect(await due({ enabled: true })).toBe(1);
    expect(await due({ enabled: true, connectionId: 1, model: 'm' })).toBe(0);
    expect(await due({ model: 'other' })).toBe(1);
    expect(await due({ enabled: false })).toBe(1);
    expect(await due({ enabled: false })).toBe(0);
  });

  it('refuses a connection that does not exist', async () => {
    const { settings } = setup();
    await expect(settings.set({ connectionId: 2, model: 'm' })).rejects.toThrow(BadRequestException);
    expect(await settings.get()).toEqual(OFF);
  });

  it('lets a saved ranking be turned off after its connection was deleted', async () => {
    const { memory, settings } = setup();
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: true, connectionId: 2, model: 'm' });

    expect(await settings.set({ enabled: false })).toEqual({ enabled: false, connectionId: 2, model: 'm' });
  });

  it('checks the connection when turning on, even if its id did not change', async () => {
    const { memory, settings } = setup();
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 2, model: 'm' });

    const error = await settings.set({ enabled: true }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message).toBe('This AI connection does not exist');
    expect(await settings.get()).toEqual({ enabled: false, connectionId: 2, model: 'm' });
  });

  it('checks a changed connection even while the ranking stays off', async () => {
    const { memory, settings } = setup();
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: 'm' });

    const error = await settings.set({ connectionId: 2, model: 'm' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message).toBe('This AI connection does not exist');
  });
});
