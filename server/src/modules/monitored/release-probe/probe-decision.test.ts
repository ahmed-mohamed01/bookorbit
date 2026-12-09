import { describe, expect, it } from 'vitest';

import { decideFormat, inSameDayBurst, nextProbeCheckAt, type ProbeCadencePattern } from './probe-decision';
import type { HardcoverEvidence, ProbeDecisionInput } from './release-probe.types';

const emptyEvidence = (): HardcoverEvidence => ({
  ebook: { count: 0, date: null, precision: null, strength: null, seeds: [] },
  audiobook: { count: 0, date: null, precision: null, strength: null, seeds: [] },
  physical: { count: 0, date: null, precision: null, seeds: [] },
  audibleOriginal: false,
});

const input = (values: Partial<ProbeDecisionInput> = {}): ProbeDecisionInput => ({
  format: 'ebook',
  owned: false,
  inherited: { date: null, precision: null },
  audible: null,
  hardcover: null,
  apple: undefined,
  amazon: undefined,
  ...values,
});

describe('decideFormat', () => {
  it('skips owned formats', () => expect(decideFormat(input({ owned: true }))).toBeNull());

  it('prefers Audible for audiobooks', () => {
    expect(decideFormat(input({ format: 'audiobook', audible: { date: '2026-09-10', precision: null } }))).toEqual({
      status: 'dated',
      releaseDate: '2026-09-10',
      precision: 'day',
      source: 'audible',
      asin: null,
      overlay: 'set',
    });
  });

  it('uses dated Amazon format evidence before Apple', () => {
    expect(
      decideFormat(
        input({
          apple: { releaseDate: '2026-10-01' },
          amazon: { listing: 'found', formats: { ebook: { asin: 'B012345678', date: '2026-09-01' } } },
        }),
      ),
    ).toMatchObject({ status: 'dated', releaseDate: '2026-09-01', source: 'amazon', asin: 'B012345678' });
  });

  it('uses Apple when Blightfall has a physical edition but no ebook edition', () => {
    const hardcover = emptyEvidence();
    hardcover.physical.count = 1;
    hardcover.audiobook.count = 1;
    expect(
      decideFormat(input({ inherited: { date: '2026-09-01', precision: 'day' }, hardcover, apple: { releaseDate: '2026-09-01' } })),
    ).toMatchObject({ status: 'dated', releaseDate: '2026-09-01', source: 'apple' });
  });

  it('keeps strong Hardcover evidence through an Amazon search miss', () => {
    const hardcover = emptyEvidence();
    hardcover.ebook = { count: 1, date: '2026-12-01', precision: 'day', strength: 'strong', seeds: [] };
    expect(decideFormat(input({ hardcover, amazon: { listing: 'none' } }))).toMatchObject({
      status: 'dated',
      releaseDate: '2026-12-01',
      source: 'hardcover_edition',
      overlay: 'set',
    });
  });

  it('keeps strong Hardcover evidence when an Amazon family lacks the format', () => {
    const hardcover = emptyEvidence();
    hardcover.ebook = { count: 1, date: '2026-12-01', precision: 'day', strength: 'strong', seeds: [] };
    const amazon = { listing: 'found' as const, formats: { audiobook: { asin: 'B012345678', date: '2026-10-06' } } };
    expect(decideFormat(input({ hardcover, amazon }))).toMatchObject({ status: 'dated', source: 'hardcover_edition' });
  });

  it('lets an Amazon negative overrule weak Hardcover evidence', () => {
    const hardcover = emptyEvidence();
    hardcover.ebook = { count: 1, date: '2026-12-01', precision: 'day', strength: 'weak', seeds: [] };
    expect(decideFormat(input({ hardcover, amazon: { listing: 'none' } }))).toMatchObject({
      status: 'unlisted',
      source: 'amazon_search',
      overlay: 'clear',
    });
  });

  it('prefers a dated Amazon format to strong Hardcover evidence', () => {
    const hardcover = emptyEvidence();
    hardcover.ebook = { count: 1, date: '2026-12-01', precision: 'day', strength: 'strong', seeds: [] };
    expect(
      decideFormat(input({ hardcover, amazon: { listing: 'found', formats: { ebook: { asin: 'B012345678', date: '2026-11-02' } } } })),
    ).toMatchObject({ status: 'dated', releaseDate: '2026-11-02', source: 'amazon' });
  });

  it('marks formats an Amazon family does not list unlisted', () => {
    const amazon = { listing: 'found' as const, formats: { ebook: { asin: 'B012345678', date: '2026-10-06' } } };
    expect(decideFormat(input({ format: 'audiobook', amazon }))).toMatchObject({ status: 'unlisted', source: 'amazon' });
    expect(decideFormat(input({ amazon }))).toEqual({
      status: 'dated',
      releaseDate: '2026-10-06',
      precision: 'day',
      source: 'amazon',
      asin: 'B012345678',
      overlay: 'set',
    });
  });

  it('keeps weak Hardcover ebook evidence expected', () => {
    const hardcover = emptyEvidence();
    hardcover.ebook = { count: 1, date: '2027-01-10', precision: 'day', strength: 'weak', seeds: [] };
    expect(decideFormat(input({ hardcover }))).toMatchObject({
      status: 'expected',
      releaseDate: '2027-01-10',
      source: 'hardcover_edition',
      overlay: 'clear',
    });
  });

  it('marks a Hardcover audio-only record as having no ebook listing', () => {
    const hardcover = emptyEvidence();
    hardcover.audiobook.count = 1;
    expect(decideFormat(input({ hardcover }))).toMatchObject({ status: 'unlisted', source: 'hardcover_edition' });
  });

  it('falls back to the inherited Blightfall hint when a physical edition is present', () => {
    const hardcover = emptyEvidence();
    hardcover.physical.count = 1;
    hardcover.audiobook.count = 1;
    expect(decideFormat(input({ inherited: { date: '2026-09-01', precision: 'day' }, hardcover }))).toMatchObject({
      status: 'expected',
      releaseDate: '2026-09-01',
      source: null,
    });
  });

  it('returns a source-less unlisted decision when no evidence exists', () => {
    expect(decideFormat(input())).toMatchObject({ status: 'unlisted', source: null, overlay: 'clear' });
  });
});

describe('nextProbeCheckAt', () => {
  const now = new Date('2026-09-18T12:00:00.000Z');
  const plusDays = (days: number) => new Date(now.getTime() + days * 86_400_000);

  it.each([
    [1, 1],
    [2, 2],
    [10, 7],
  ])('backs off failed attempt %s by %s hour/day units', (attempts, expected) => {
    const result = nextProbeCheckAt(now, {
      status: 'pending',
      releaseDate: null,
      precision: null,
      source: null,
      siblingDates: [],
      failed: true,
      attempts,
    });
    const expectedMs = attempts < 10 ? expected * 3_600_000 : expected * 86_400_000;
    expect(result.getTime() - now.getTime()).toBe(expectedMs);
  });

  it.each([
    ['dated', '2026-09-20', 'day', [], 1],
    ['dated', '2026-11-01', 'day', [], 3],
    ['dated', '2027-01-01', 'day', [], 7],
    ['expected', '2026-09', 'month', [], 1],
    ['expected', null, null, [], 3],
    ['unlisted', null, null, ['2026-10-01'], 3],
    ['unlisted', null, null, [], 7],
    ['pending', null, null, [], 1],
  ] as const)('schedules %s evidence in %s days', (status, releaseDate, precision, siblingDates, days) => {
    expect(
      nextProbeCheckAt(now, { status, releaseDate, precision, source: null, siblingDates: [...siblingDates], failed: false, attempts: 0 }),
    ).toEqual(plusDays(days));
  });

  it.each([
    ['dated', '2025-09-17'],
    ['expected', '2025-09-17'],
  ] as const)('rechecks an aged %s date monthly', (status, releaseDate) => {
    expect(nextProbeCheckAt(now, { status, releaseDate, precision: 'day', source: null, siblingDates: [], failed: false, attempts: 0 })).toEqual(
      plusDays(30),
    );
  });

  it.each([
    ['dated', '2034-01-01'],
    ['expected', '2027-06-01'],
  ] as const)('rechecks a far-future %s date monthly', (status, releaseDate) => {
    expect(nextProbeCheckAt(now, { status, releaseDate, precision: 'day', source: null, siblingDates: [], failed: false, attempts: 0 })).toEqual(
      plusDays(30),
    );
  });

  it('keeps a date just inside the forward bound on the normal cadence', () => {
    expect(
      nextProbeCheckAt(now, {
        status: 'expected',
        releaseDate: '2027-03-01',
        precision: 'day',
        source: null,
        siblingDates: [],
        failed: false,
        attempts: 0,
      }),
    ).toEqual(plusDays(3));
  });

  it('rests a date the owner chose for a month when no automatic decision is left to follow', () => {
    expect(
      nextProbeCheckAt(now, {
        status: 'dated',
        releaseDate: '2026-09-20',
        precision: 'day',
        source: 'user',
        siblingDates: [],
        failed: false,
        attempts: 0,
      }),
    ).toEqual(plusDays(30));
  });

  it('rechecks an unlisted format monthly when every sibling date is far out', () => {
    expect(
      nextProbeCheckAt(now, {
        status: 'unlisted',
        releaseDate: null,
        precision: null,
        source: null,
        siblingDates: ['2034-01-01', '2028-05-02'],
        failed: false,
        attempts: 0,
      }),
    ).toEqual(plusDays(30));
  });

  it('rechecks an unlisted format monthly when every sibling date is aged', () => {
    expect(
      nextProbeCheckAt(now, {
        status: 'unlisted',
        releaseDate: null,
        precision: null,
        source: null,
        siblingDates: ['2024-01-01', '2025-09-17'],
        failed: false,
        attempts: 0,
      }),
    ).toEqual(plusDays(30));
  });
});

describe('nextProbeCheckAt with a release pattern', () => {
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const unlisted = (pattern: ProbeCadencePattern | null, siblingReleaseDates: string[], siblingDates = siblingReleaseDates) => ({
    status: 'unlisted' as const,
    releaseDate: null,
    precision: null,
    source: 'hardcover_edition' as const,
    siblingDates,
    siblingReleaseDates,
    failed: false,
    attempts: 0,
    pattern,
  });
  const after = (now: Date, next: Date) => next.getTime() - now.getTime();
  const sameDay: ProbeCadencePattern = { class: 'same_day', expectedFrom: '2026-12-08', expectedTo: '2026-12-08' };
  const audioOnly: ProbeCadencePattern = { class: 'audio_only', expectedFrom: null, expectedTo: null };
  const chrysalis10: ProbeCadencePattern = { class: 'ebook_first', expectedFrom: '2027-03-09', expectedTo: '2027-07-21' };
  const chrysalis8: ProbeCadencePattern = { class: 'ebook_first', expectedFrom: '2026-07-14', expectedTo: '2026-11-25' };

  it('checks a same-day ebook every 6 hours on the Last Ride release day instead of in 3 days', () => {
    const now = new Date('2026-12-08T14:38:00.000Z');
    expect(after(now, nextProbeCheckAt(now, unlisted(sameDay, ['2026-12-08'])))).toBe(6 * HOUR);
    expect(after(now, nextProbeCheckAt(now, unlisted(null, [], ['2026-12-08'])))).toBe(3 * DAY);
  });

  it.each([
    ['2026-12-07T00:00:00.000Z', 6 * HOUR],
    ['2026-12-06T23:59:00.000Z', DAY],
    ['2026-12-10T23:59:00.000Z', 6 * HOUR],
    ['2026-12-11T00:00:00.000Z', DAY],
  ])('runs the same-day burst from 24 h before to 72 h after the sibling release (%s)', (at, expected) => {
    const now = new Date(at);
    expect(after(now, nextProbeCheckAt(now, unlisted(sameDay, ['2026-12-08'])))).toBe(expected);
  });

  it("checks an audio-only ebook daily inside the sibling window and by today's rule once it closes", () => {
    const inside = new Date('2026-11-10T09:00:00.000Z');
    const closed = new Date('2026-12-09T09:00:00.000Z');
    expect(after(inside, nextProbeCheckAt(inside, unlisted(audioOnly, ['2026-11-05'])))).toBe(DAY);
    expect(after(closed, nextProbeCheckAt(closed, unlisted(audioOnly, ['2026-11-05'])))).toBe(3 * DAY);
  });

  it.each([
    ['2026-11-02T09:00:00.000Z', DAY],
    ['2026-11-01T09:00:00.000Z', 3 * DAY],
    ['2026-12-02T09:00:00.000Z', DAY],
    ['2026-12-03T09:00:00.000Z', 3 * DAY],
  ])('opens the sibling window 3 days before and closes it 28 days after the release (%s)', (at, expected) => {
    const now = new Date(at);
    expect(after(now, nextProbeCheckAt(now, unlisted(null, ['2026-11-05'])))).toBe(expected);
  });

  it("checks Cruelty's Antidote's audiobook weekly until a week before its window, then every 2 days", () => {
    const december = new Date('2026-12-09T09:00:00.000Z');
    const march = new Date('2027-03-05T09:00:00.000Z');
    expect(after(december, nextProbeCheckAt(december, unlisted(chrysalis10, ['2026-11-11'])))).toBe(7 * DAY);
    expect(after(march, nextProbeCheckAt(march, unlisted(chrysalis10, ['2026-11-11'])))).toBe(2 * DAY);
  });

  it('checks Chrysalis 8 weekly once its window has passed, and monthly half a year later', () => {
    const december = new Date('2026-12-09T09:00:00.000Z');
    const later = new Date('2027-06-01T09:00:00.000Z');
    expect(after(december, nextProbeCheckAt(december, unlisted(chrysalis8, ['2026-03-18'])))).toBe(7 * DAY);
    expect(after(later, nextProbeCheckAt(later, unlisted(chrysalis8, ['2026-03-18'])))).toBe(30 * DAY);
  });

  it.each([
    ['2027-01-20T09:00:00.000Z', 3 * DAY],
    ['2027-03-01T09:00:00.000Z', 7 * DAY],
    ['2027-07-01T09:00:00.000Z', 30 * DAY],
  ])('slows a same-day format down after its expected window (%s)', (at, expected) => {
    const now = new Date(at);
    expect(after(now, nextProbeCheckAt(now, unlisted(sameDay, ['2026-12-08'])))).toBe(expected);
  });

  it('pulls an ebook into the daily window from an owned audiobook catalog date', () => {
    const now = new Date('2026-12-09T09:00:00.000Z');
    expect(after(now, nextProbeCheckAt(now, unlisted(null, ['2026-12-01'])))).toBe(DAY);
  });

  it('keeps hint dates out of the sibling window', () => {
    const now = new Date('2026-12-09T09:00:00.000Z');
    expect(after(now, nextProbeCheckAt(now, unlisted(sameDay, [], ['2026-12-08'])))).toBe(3 * DAY);
  });

  it('leaves a dated format on the dated cadence whatever its pattern', () => {
    const now = new Date('2026-12-08T14:38:00.000Z');
    const next = nextProbeCheckAt(now, {
      ...unlisted(sameDay, ['2026-12-08']),
      status: 'dated',
      releaseDate: '2026-12-08',
      precision: 'day',
    });
    expect(after(now, next)).toBe(DAY);
  });

  it('reports the burst only for a same-day pattern', () => {
    const now = new Date('2026-12-08T14:38:00.000Z');
    expect(inSameDayBurst(now, sameDay, ['2026-12-08'])).toBe(true);
    expect(inSameDayBurst(now, chrysalis10, ['2026-12-08'])).toBe(false);
    expect(inSameDayBurst(now, null, ['2026-12-08'])).toBe(false);
  });
});
