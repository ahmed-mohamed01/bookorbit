import { describe, expect, it } from 'vitest';
import {
  monitoredBulkSkipReason,
  monitoredFormatStatus,
  monitoredWorkIsAudiobookOnly,
  monitoredWorkReleaseDate,
  type MonitoredFormatRelease,
  type MonitoredReleasePattern,
  type MonitoredWork,
} from '@bookorbit/types';

const TODAY = '2026-12-09';

function pattern(patch: Partial<MonitoredReleasePattern>): MonitoredReleasePattern {
  return {
    class: 'unknown',
    basis: 'none',
    sample: null,
    share: null,
    expectedDate: null,
    expectedPrecision: null,
    expectedFrom: null,
    expectedTo: null,
    ...patch,
  };
}

function release(patch: Partial<MonitoredFormatRelease>): MonitoredFormatRelease {
  return {
    status: 'unlisted',
    releaseDate: null,
    precision: null,
    source: 'hardcover_edition',
    checkedAt: '2026-12-08T14:38:00.000Z',
    dateChangedAt: null,
    previousReleaseDate: null,
    previousPrecision: null,
    suggested: null,
    pattern: null,
    ...patch,
  };
}

function work(formatReleases: MonitoredWork['formatReleases'], patch: Partial<MonitoredWork> = {}): MonitoredWork {
  return {
    id: 'work-1',
    title: 'Work',
    subtitle: null,
    seriesName: null,
    seriesIndex: null,
    seriesMemberships: [],
    releaseYear: 2026,
    ebookReleaseDate: null,
    ebookDatePrecision: null,
    audioReleaseDate: null,
    audioDatePrecision: null,
    formatReleases,
    coverUrl: null,
    description: null,
    verdict: 'verified',
    flags: [],
    sources: ['hardcover', 'audible'],
    providerWorkIds: {},
    monitorState: 'monitoring',
    matchedBookId: null,
    ownedFormats: [],
    requestIds: {},
    ...patch,
  };
}

const audioDated = (date: string) => release({ status: 'dated', releaseDate: date, precision: 'day', source: 'audible' });

describe('monitoredWorkIsAudiobookOnly', () => {
  it('is false for Last Ride before and after its Kindle edition is listed', () => {
    const sameDay = pattern({ class: 'same_day', basis: 'series', sample: 6, share: 5, expectedDate: '2026-12-08', expectedPrecision: 'day' });
    const morning = work({ ebook: release({ pattern: sameDay }), audiobook: audioDated('2026-12-08') });
    const evening = work({
      ebook: release({ status: 'dated', releaseDate: '2026-12-08', precision: 'day', pattern: pattern({ class: 'same_day', basis: 'observed' }) }),
      audiobook: audioDated('2026-12-08'),
    });

    expect(monitoredWorkIsAudiobookOnly(morning)).toBe(false);
    expect(monitoredWorkIsAudiobookOnly(evening)).toBe(false);
    expect(monitoredBulkSkipReason(morning, 'ebook', TODAY)).toBeNull();
  });

  it('is true for Exoplanet, so a bulk ebook request skips it as no_ebook', () => {
    const exoplanet = work({
      ebook: release({ pattern: pattern({ class: 'audio_only', basis: 'audible_original' }) }),
      audiobook: audioDated('2026-11-05'),
    });

    expect(monitoredWorkIsAudiobookOnly(exoplanet)).toBe(true);
    expect(monitoredBulkSkipReason(exoplanet, 'ebook', TODAY)).toBe('no_ebook');
    expect(monitoredBulkSkipReason(exoplanet, 'audiobook', TODAY)).toBeNull();
  });

  it('is false for The Infinite Extent once its ebook is dated', () => {
    const extent = work({
      ebook: release({ status: 'dated', releaseDate: '2027-01-05', precision: 'day', pattern: pattern({ class: 'audio_first', basis: 'observed' }) }),
      audiobook: audioDated('2026-09-10'),
    });

    expect(monitoredWorkIsAudiobookOnly(extent)).toBe(false);
  });

  it("is false for a classified work whose ebook is merely not listed yet, like Cruelty's Antidote's audiobook side", () => {
    const classified = release({ pattern: pattern({ class: 'unknown', basis: 'none' }) });
    expect(monitoredWorkIsAudiobookOnly(work({ ebook: classified, audiobook: audioDated('2026-12-01') }))).toBe(false);
  });

  it('falls back to the older rule while the probe has not classified the ebook yet', () => {
    const unclassified = release({ pattern: null });
    const withoutPattern = release({});
    delete withoutPattern.pattern;
    expect(monitoredWorkIsAudiobookOnly(work({ ebook: unclassified, audiobook: audioDated('2026-12-01') }))).toBe(true);
    expect(monitoredWorkIsAudiobookOnly(work({ ebook: withoutPattern, audiobook: audioDated('2026-12-01') }))).toBe(true);
    expect(monitoredWorkIsAudiobookOnly(work(undefined, { audioReleaseDate: '2026-12-01', audioDatePrecision: 'day' }))).toBe(true);
    expect(monitoredBulkSkipReason(work({ ebook: unclassified, audiobook: audioDated('2026-12-01') }), 'ebook', TODAY)).toBe('no_ebook');
  });

  it('keeps the older rule false when the unclassified ebook has a date or the audiobook has none', () => {
    const datedEbook = release({ status: 'dated', releaseDate: '2026-12-01', precision: 'day', pattern: null });
    expect(monitoredWorkIsAudiobookOnly(work({ ebook: datedEbook, audiobook: audioDated('2026-12-01') }))).toBe(false);
    expect(monitoredWorkIsAudiobookOnly(work({ ebook: release({ pattern: null }) }))).toBe(false);
  });

  it('is false while the ebook is still pending, and once the owner gives it a date', () => {
    const audioOnly = pattern({ class: 'audio_only', basis: 'audible_original' });
    expect(monitoredWorkIsAudiobookOnly(work({ ebook: release({ status: 'pending', pattern: audioOnly }) }))).toBe(false);
    expect(
      monitoredWorkIsAudiobookOnly(
        work({ ebook: release({ status: 'dated', releaseDate: '2027-02-01', precision: 'day', source: 'user', pattern: audioOnly }) }),
      ),
    ).toBe(false);
  });
});

describe('a pattern expected date stays a guess', () => {
  const guessed = work({
    ebook: release({
      pattern: pattern({
        class: 'same_day',
        basis: 'series',
        expectedDate: '2026-12-08',
        expectedPrecision: 'day',
        expectedFrom: '2026-12-08',
        expectedTo: '2026-12-08',
      }),
    }),
    audiobook: release({ status: 'unlisted', pattern: pattern({ class: 'same_day', basis: 'series' }) }),
  });

  it('keeps the format unannounced', () => {
    expect(monitoredFormatStatus(guessed, 'ebook', TODAY)).toBe('unannounced');
  });

  it('never becomes the date the work is listed by', () => {
    expect(monitoredWorkReleaseDate(guessed)).toBe('2026-01-01');
  });
});
