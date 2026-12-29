import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { AppSettingsService } from '../app-settings/app-settings.service';
import { AuditEventsService } from '../audit/audit-events.service';
import { AiAdminService } from './ai-admin.service';
import type { AiBudgetService } from './ai-budget.service';
import type { AiConnectionTestService } from './ai-connection-test.service';
import type { AiConnectionService } from './ai-connection.service';
import { AiEventsService } from './ai-events.service';
import { AiJobsBridge } from './ai-jobs-bridge.service';
import type { AiLedgerRepository } from './ai-ledger.repository';
import { AiSettingsService } from './ai-settings.service';
import type { AiTryService } from './ai-try.service';
import { UpdateAiFeatureDto } from './dto/ai-admin.dto';

const ACTOR = { userId: 1, username: 'admin', ip: '10.0.0.1' };

function setup() {
  const values = new Map<string, string>();
  const appSettings = {
    getValue: (key: string) => Promise.resolve(values.get(key) ?? null),
    getValues: (keys: string[]) => Promise.resolve(new Map(keys.filter((key) => values.has(key)).map((key) => [key, values.get(key) as string]))),
    setValue: (key: string, value: string) => Promise.resolve(void values.set(key, value)),
  };
  const settings = new AiSettingsService(appSettings as unknown as AppSettingsService);
  const service = new AiAdminService(
    {} as AiConnectionService,
    {} as AiConnectionTestService,
    {} as AiTryService,
    settings,
    {} as AiBudgetService,
    {} as AiLedgerRepository,
    new AiJobsBridge(),
    new AiEventsService(),
    new AuditEventsService(),
  );
  return { service, settings };
}

function problems(serverCallsPerDay: number) {
  const dto = plainToInstance(UpdateAiFeatureDto, { limits: { serverCallsPerDay } });
  return validate(dto, { whitelist: true, forbidNonWhitelisted: true });
}

describe('the background AI calls a day limit', () => {
  it('keeps a saved limit and reads it back', async () => {
    const { service, settings } = setup();
    const saved = await service.updateFeature('discover-opinions', { limits: { serverCallsPerDay: 500 } }, ACTOR);
    expect(saved.features.find((feature) => feature.id === 'discover-opinions')?.settings.limits).toEqual({
      serverCallsPerDay: 500,
      reviewCallsPerDay: 20,
    });
    expect((await settings.snapshot()).features['discover-opinions'].limits).toEqual({ serverCallsPerDay: 500, reviewCallsPerDay: 20 });
  });

  it.each([49, 20_001])('refuses %i', async (serverCallsPerDay) => {
    const { service } = setup();
    await expect(service.updateFeature('discover-opinions', { limits: { serverCallsPerDay } }, ACTOR)).rejects.toThrow(
      'serverCallsPerDay must be between 50 and 20000',
    );
  });

  it('belongs to no other feature', async () => {
    const { service } = setup();
    await expect(service.updateFeature('story-guides', { limits: { serverCallsPerDay: 500 } }, ACTOR)).rejects.toThrow(
      'story-guides has no limit called serverCallsPerDay',
    );
  });

  it('is 2,000 when nothing is saved', async () => {
    const { settings } = setup();
    expect((await settings.snapshot()).features['discover-opinions'].limits).toEqual({ serverCallsPerDay: 2_000, reviewCallsPerDay: 20 });
  });

  it('is accepted by the request DTO as a whole number only', async () => {
    expect(await problems(500)).toEqual([]);
    expect(await problems(500.5)).toHaveLength(1);
  });
});

describe('calls kept for readers’ reviews', () => {
  const reviews = (reviewCallsPerDay: number) =>
    validate(plainToInstance(UpdateAiFeatureDto, { limits: { reviewCallsPerDay } }), { whitelist: true, forbidNonWhitelisted: true });

  it('is a limit of the opinions feature, 20 unless saved, and 0 is allowed', async () => {
    const { service, settings } = setup();
    expect((await settings.snapshot()).features['discover-opinions'].limits.reviewCallsPerDay).toBe(20);
    expect(await reviews(0)).toEqual([]);
    await service.updateFeature('discover-opinions', { limits: { reviewCallsPerDay: 0 } }, ACTOR);
    expect((await settings.snapshot()).features['discover-opinions'].limits.reviewCallsPerDay).toBe(0);
    await expect(service.updateFeature('discover-opinions', { limits: { reviewCallsPerDay: -1 } }, ACTOR)).rejects.toThrow(
      'reviewCallsPerDay must be between 0 and 20000',
    );
  });
});
