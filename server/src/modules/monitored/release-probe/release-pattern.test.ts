import { describe, expect, it } from 'vitest';
import type { MonitoredFormat } from '@bookorbit/types';

import {
  classifyReleasePattern,
  summarizeReleaseHistory,
  type ReleaseHistoryRow,
  type ReleaseHistorySummary,
  type ReleasePatternInput,
} from './release-pattern';
import type { HardcoverEvidence, ProbeDecision } from './release-probe.types';

function pair(workId: string, ebook: string, audio: string, patch: Partial<ReleaseHistoryRow> = {}): ReleaseHistoryRow {
  return {
    workId,
    monitorAuthorId: 'monitor-1',
    title: workId,
    seriesName: null,
    seriesIndex: null,
    ebookReleaseDate: ebook,
    audioReleaseDate: audio,
    kind: null,
    flags: [],
    ...patch,
  };
}

const efPairs = (monitorAuthorId = 'monitor-1'): ReleaseHistoryRow[] =>
  [
    ['ef-14', '14', '2023-01-10', '2023-01-10'],
    ['ef-15', '15', '2023-07-11', '2023-07-11'],
    ['ef-16', '16', '2024-01-09', '2024-01-09'],
    ['ef-17', '17', '2024-07-09', '2024-07-09'],
    ['ef-18', '18', '2025-01-07', '2025-02-04'],
    ['ef-19', '19', '2025-07-08', '2025-07-10'],
  ].map(([workId, index, ebook, audio]) =>
    pair(`${monitorAuthorId}:${workId}`, ebook, audio, { monitorAuthorId, seriesName: 'Expeditionary Force', seriesIndex: index }),
  );

const chrysalisPairs = (): ReleaseHistoryRow[] =>
  [
    ['chrysalis-1', '1', '2021-01-01', '2021-03-27'],
    ['chrysalis-2', '2', '2021-06-01', '2021-09-27'],
    ['chrysalis-3', '3', '2022-01-01', '2022-05-13'],
    ['chrysalis-4', '4', '2022-06-01', '2023-02-08'],
    ['chrysalis-5', '5', '2023-03-01', '2024-02-20'],
  ].map(([workId, index, ebook, audio]) => pair(workId, ebook, audio, { seriesName: 'Chrysalis', seriesIndex: index }));

const bookOfTheDeadPairs = (): ReleaseHistoryRow[] =>
  [
    ['botd-1', '1', '2023-06-01', '2023-06-04'],
    ['botd-2', '2', '2024-01-01', '2024-07-22'],
    ['botd-3', '3', '2024-08-01', '2024-12-26'],
    ['botd-4', '4', '2025-03-01', '2025-03-29'],
  ].map(([workId, index, ebook, audio]) => pair(workId, ebook, audio, { seriesName: 'Book of the Dead', seriesIndex: index }));

function decision(status: ProbeDecision['status'], releaseDate: string | null = null, source: ProbeDecision['source'] = null): ProbeDecision {
  return { status, releaseDate, precision: releaseDate ? 'day' : null, source, asin: null, overlay: status === 'dated' ? 'set' : 'clear' };
}

function hardcover(
  patch: Partial<{ ebook: number; audiobook: number; physical: number; physicalDate: string | null; original: boolean }> = {},
): HardcoverEvidence {
  const evidence = (count: number) => ({ count, date: null, precision: null, strength: null, seeds: [] });
  return {
    ebook: evidence(patch.ebook ?? 0),
    audiobook: evidence(patch.audiobook ?? 1),
    physical: { count: patch.physical ?? 0, date: patch.physicalDate ?? null, precision: patch.physicalDate ? 'day' : null, seeds: [] },
    audibleOriginal: patch.original ?? false,
  };
}

function input(patch: Partial<ReleasePatternInput> = {}): ReleasePatternInput {
  return {
    decisions: { ebook: decision('unlisted'), audiobook: decision('unlisted') },
    ownedDates: { ebook: null, audiobook: null },
    audioProgram: null,
    hardcover: hardcover(),
    amazon: undefined,
    history: { series: null, author: null },
    today: '2026-12-09',
    ...patch,
  };
}

function history(rows: ReleaseHistoryRow[], seriesName: string | null, today: string, workId = 'target'): ReleaseHistorySummary {
  return summarizeReleaseHistory(rows, { workId, monitorAuthorId: 'monitor-1', seriesName }, today);
}

const NO_EXPECTATION = { expectedDate: null, expectedPrecision: null, expectedFrom: null, expectedTo: null };

describe('summarizeReleaseHistory', () => {
  it('reads Expeditionary Force as same day, 5 of 6, with a zero median gap', () => {
    expect(history(efPairs(), 'Expeditionary Force', '2026-12-08').series).toEqual({
      class: 'same_day',
      sample: 6,
      share: 5,
      medianGap: 0,
      lowGap: 0,
      highGap: 0,
    });
  });

  it('reads Chrysalis as ebook first, 5 of 5, median 132 with a nearest-rank window of 118 to 252', () => {
    expect(history([...chrysalisPairs(), ...bookOfTheDeadPairs()], 'Chrysalis', '2026-12-09').series).toEqual({
      class: 'ebook_first',
      sample: 5,
      share: 5,
      medianGap: 132,
      lowGap: 118,
      highGap: 252,
    });
  });

  it('lets exactly two thirds qualify, as Casualfarmer does with 4 of 6', () => {
    const gaps = [1, 0, 0, 28, 294, 0];
    const rows = gaps.map((gap, index) => {
      const ebook = `202${index + 1}-02-01`;
      const audio = new Date(Date.parse(`${ebook}T00:00:00Z`) + gap * 86_400_000).toISOString().slice(0, 10);
      return pair(`boc-${index}`, ebook, audio, { seriesName: 'Beware of Chicken', seriesIndex: String(index + 1) });
    });

    expect(history(rows, 'Beware of Chicken', '2026-12-09').series).toMatchObject({ class: 'same_day', sample: 6, share: 4 });
  });

  it('reports a history with no two-thirds class as mixed', () => {
    const rows = [
      pair('a', '2024-01-01', '2024-01-01'),
      pair('b', '2024-02-01', '2024-03-02'),
      pair('c', '2024-04-01', '2024-03-02'),
      pair('d', '2024-05-01', '2024-05-01'),
      pair('e', '2024-06-01', '2024-07-11'),
      pair('f', '2024-09-01', '2024-07-23'),
    ];

    expect(history(rows, null, '2026-12-09')).toEqual({
      series: null,
      author: { class: null, sample: 6, share: 2, medianGap: null, lowGap: null, highGap: null },
    });
  });

  it('keeps each monitor apart and counts a duplicate row inside one monitor once', () => {
    const duplicates = efPairs().map((row) => ({ ...row, workId: `${row.workId}-copy` }));
    const otherOwner = efPairs('monitor-2').map((row) => ({ ...row, audioReleaseDate: '2026-01-01' }));

    expect(history([...efPairs(), ...duplicates, ...otherOwner], 'Expeditionary Force', '2026-12-08').series).toMatchObject({ sample: 6, share: 5 });
  });

  it('leaves foreign editions, collections, placeholders, future pairs, old pairs and the work itself out of the sample', () => {
    const rows = [
      ...efPairs().slice(0, 3),
      pair('buch-der-toten', '2025-01-01', '2025-06-01', { seriesName: 'Expeditionary Force', seriesIndex: 'de', flags: ['foreign_language'] }),
      pair('box-set', '2025-01-01', '2025-06-01', { seriesName: 'Expeditionary Force', kind: 'collection' }),
      pair('placeholder', '2025-01-01', '2025-06-01', { flags: ['placeholder'] }),
      pair('future', '2026-11-01', '2027-02-01', { seriesName: 'Expeditionary Force', seriesIndex: '21' }),
      pair('ancient', '2019-01-01', '2019-09-01', { seriesName: 'Expeditionary Force', seriesIndex: '1' }),
      pair('month-only', '2025-03', '2025-09-01', { seriesName: 'Expeditionary Force', seriesIndex: '2' }),
      pair('target', '2025-01-01', '2025-09-01', { seriesName: 'Expeditionary Force', seriesIndex: '20' }),
    ];

    expect(history(rows, 'Expeditionary Force', '2026-12-08')).toMatchObject({
      series: { class: 'same_day', sample: 3, share: 3 },
      author: { class: 'same_day', sample: 3, share: 3 },
    });
  });

  it('uses only the last six pairs of a series and the last ten of the author, where 6 of 10 is short of two thirds', () => {
    const older = Array.from({ length: 6 }, (_, index) =>
      pair(`old-${index}`, `2021-0${index + 1}-01`, `2021-1${index % 3}-01`, { seriesName: 'Series', seriesIndex: `o${index}` }),
    );
    const recent = Array.from({ length: 6 }, (_, index) =>
      pair(`new-${index}`, `2024-0${index + 1}-01`, `2024-0${index + 1}-01`, { seriesName: 'Series', seriesIndex: `n${index}` }),
    );

    expect(history([...older, ...recent], 'Series', '2026-12-09')).toMatchObject({
      series: { class: 'same_day', sample: 6, share: 6 },
      author: { class: null, sample: 10, share: 6 },
    });
  });

  it('needs at least three pairs for a basis', () => {
    expect(history(efPairs().slice(0, 2), 'Expeditionary Force', '2026-12-08')).toEqual({ series: null, author: null });
  });
});

describe('classifyReleasePattern', () => {
  describe('Last Ride (Expeditionary Force 20)', () => {
    const lastRideHistory = history(efPairs(), 'Expeditionary Force', '2026-12-08');

    it('expects the ebook on the audio release day before the Kindle edition is listed', () => {
      const patterns = classifyReleasePattern(
        input({
          decisions: { ebook: decision('unlisted', null, 'hardcover_edition'), audiobook: decision('dated', '2026-12-08', 'audible') },
          history: lastRideHistory,
        }),
      );

      expect(patterns.ebook).toEqual({
        class: 'same_day',
        basis: 'series',
        sample: 6,
        share: 5,
        expectedDate: '2026-12-08',
        expectedPrecision: 'day',
        expectedFrom: '2026-12-08',
        expectedTo: '2026-12-08',
      });
      expect(patterns.audiobook).toEqual({ class: 'same_day', basis: 'series', sample: 6, share: 5, ...NO_EXPECTATION });
    });

    it('reads the class off the work itself once the Kindle edition is dated', () => {
      const patterns = classifyReleasePattern(
        input({
          decisions: { ebook: decision('dated', '2026-12-08', 'hardcover_edition'), audiobook: decision('dated', '2026-12-08', 'audible') },
          history: lastRideHistory,
        }),
      );

      expect(patterns.ebook).toEqual({ class: 'same_day', basis: 'observed', sample: null, share: null, ...NO_EXPECTATION });
    });
  });

  describe('Exoplanet (Audible Original)', () => {
    const exoplanet = {
      decisions: { ebook: decision('unlisted', null, 'hardcover_edition'), audiobook: decision('dated', '2026-11-05', 'audible') },
      hardcover: hardcover({ audiobook: 1 }),
    };

    it('is audio only from the Audible program flag, whatever its author usually does', () => {
      const patterns = classifyReleasePattern(
        input({ ...exoplanet, audioProgram: 'audible_original', history: history(efPairs(), null, '2026-12-09') }),
      );

      expect(patterns.ebook).toEqual({ class: 'audio_only', basis: 'audible_original', sample: null, share: null, ...NO_EXPECTATION });
    });

    it('is audio only from a Hardcover publisher of Audible Originals when Audible is not consulted', () => {
      const patterns = classifyReleasePattern(input({ ...exoplanet, hardcover: hardcover({ audiobook: 1, original: true }) }));

      expect(patterns.ebook).toMatchObject({ class: 'audio_only', basis: 'audible_original' });
    });

    it('is not audio only once Amazon shows an ebook swatch', () => {
      const patterns = classifyReleasePattern(
        input({
          ...exoplanet,
          audioProgram: 'audible_original',
          amazon: { listing: 'found', formats: { ebook: { asin: 'B0EBOOK001', date: null } } },
        }),
      );

      expect(patterns.ebook).toMatchObject({ class: 'unknown', basis: 'none' });
    });
  });

  describe('The Infinite Extent', () => {
    it('is audio first by 117 days, observed, once the misfiled Kindle edition dates the ebook', () => {
      const patterns = classifyReleasePattern(
        input({
          decisions: { ebook: decision('dated', '2027-01-05', 'hardcover_edition'), audiobook: decision('dated', '2026-09-10', 'audible') },
          audioProgram: 'audible_original',
          hardcover: hardcover({ ebook: 1 }),
        }),
      );

      expect(patterns.ebook).toMatchObject({ class: 'audio_first', basis: 'observed', expectedDate: null });
    });

    it('still expects the ebook from the print date when the Kindle edition is read as print', () => {
      const patterns = classifyReleasePattern(
        input({
          decisions: { ebook: decision('expected', '2027-01-10'), audiobook: decision('dated', '2026-09-10', 'audible') },
          audioProgram: 'audible_original',
          hardcover: hardcover({ physical: 1, physicalDate: '2027-01-05' }),
        }),
      );

      expect(patterns.ebook).toEqual({
        class: 'audio_first',
        basis: 'print_edition',
        sample: null,
        share: null,
        expectedDate: '2027-01-05',
        expectedPrecision: 'day',
        expectedFrom: '2027-01-05',
        expectedTo: '2027-01-05',
      });
    });

    it('reads a print edition within a week of the audio as same day', () => {
      const patterns = classifyReleasePattern(
        input({
          decisions: { ebook: decision('unlisted'), audiobook: decision('dated', '2026-09-10', 'audible') },
          hardcover: hardcover({ physical: 1, physicalDate: '2026-09-15' }),
        }),
      );

      expect(patterns.ebook).toMatchObject({ class: 'same_day', basis: 'print_edition', expectedDate: '2026-09-15' });
    });

    it('reads a print edition exactly a week before the audio as same day', () => {
      const patterns = classifyReleasePattern(
        input({
          decisions: { ebook: decision('unlisted'), audiobook: decision('dated', '2026-09-10', 'audible') },
          hardcover: hardcover({ physical: 1, physicalDate: '2026-09-03' }),
        }),
      );

      expect(patterns.ebook).toMatchObject({ class: 'same_day', basis: 'print_edition', expectedDate: '2026-09-03' });
    });
  });

  it('leaves an old print edition to the history rules instead of expecting the ebook from it', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('unlisted'), audiobook: decision('dated', '2026-06-16', 'audible') },
        hardcover: { ...hardcover({ physical: 1 }), physical: { count: 1, date: '2015', precision: 'year', seeds: [] } },
      }),
    );

    expect(patterns.ebook.basis).not.toBe('print_edition');
    expect(patterns.ebook).toMatchObject({ class: 'unknown', basis: 'none', ...NO_EXPECTATION });
  });

  it('expects the ebook from a print edition when the audiobook has no listed date', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('unlisted'), audiobook: decision('unlisted') },
        hardcover: hardcover({ physical: 1, physicalDate: '2026-11-09' }),
      }),
    );

    expect(patterns.ebook).toMatchObject({ class: 'same_day', basis: 'print_edition', expectedDate: '2026-11-09' });
  });

  it('ignores a print date more than 30 days old when the audiobook has no listed date, leaving it to history', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('unlisted'), audiobook: decision('unlisted') },
        hardcover: hardcover({ physical: 1, physicalDate: '2026-11-08' }),
        history: history(efPairs(), 'Expeditionary Force', '2026-12-09'),
      }),
    );

    expect(patterns.ebook.basis).not.toBe('print_edition');
    expect(patterns.ebook).toMatchObject({ class: 'same_day', basis: 'series', ...NO_EXPECTATION });
  });

  it("expects Cruelty's Antidote's audiobook around March 2027 from the Chrysalis history", () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('dated', '2026-11-11', 'hardcover_edition'), audiobook: decision('unlisted') },
        hardcover: hardcover({ ebook: 1, audiobook: 0 }),
        history: history([...chrysalisPairs(), ...bookOfTheDeadPairs()], 'Chrysalis', '2026-12-09'),
      }),
    );

    expect(patterns.audiobook).toEqual({
      class: 'ebook_first',
      basis: 'series',
      sample: 5,
      share: 5,
      expectedDate: '2027-03-23',
      expectedPrecision: 'month',
      expectedFrom: '2027-03-09',
      expectedTo: '2027-07-21',
    });
    expect(patterns.ebook).toMatchObject({ class: 'ebook_first', expectedDate: null });
  });

  it('expects Chrysalis 8 by the end of November 2026, a window already past', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('dated', '2026-03-18', 'amazon'), audiobook: decision('unlisted') },
        history: history(chrysalisPairs(), 'Chrysalis', '2026-12-09'),
      }),
    );

    expect(patterns.audiobook).toMatchObject({ expectedDate: '2026-07-28', expectedFrom: '2026-07-14', expectedTo: '2026-11-25' });
  });

  it('falls back to the author history when the series has too few pairs', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('dated', '2026-11-11', 'amazon'), audiobook: decision('unlisted') },
        history: history([...chrysalisPairs(), ...bookOfTheDeadPairs()], 'A New Series', '2026-12-09'),
      }),
    );

    expect(patterns.audiobook).toMatchObject({ class: 'ebook_first', basis: 'author', sample: 9 });
  });

  it('stores an ebook-first class without an expected date when the audio came first', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('unlisted'), audiobook: decision('dated', '2026-11-11', 'audible') },
        history: history(chrysalisPairs(), 'Chrysalis', '2026-12-09'),
      }),
    );

    expect(patterns.ebook).toEqual({ class: 'ebook_first', basis: 'series', sample: 5, share: 5, ...NO_EXPECTATION });
  });

  it('expects the ebook from an owned audiobook through its catalog date', () => {
    const patterns = classifyReleasePattern(
      input({
        decisions: { ebook: decision('unlisted'), audiobook: null },
        ownedDates: { ebook: null, audiobook: '2026-12-08' },
        history: history(efPairs(), 'Expeditionary Force', '2026-12-08'),
      }),
    );

    expect(patterns.ebook).toMatchObject({ class: 'same_day', basis: 'series', expectedDate: '2026-12-08' });
  });

  it('records a mixed history as unknown with no expected date', () => {
    const mixed: ReleaseHistorySummary = {
      series: null,
      author: { class: null, sample: 6, share: 2, medianGap: null, lowGap: null, highGap: null },
    };
    const patterns = classifyReleasePattern(
      input({ decisions: { ebook: decision('unlisted'), audiobook: decision('dated', '2026-11-11', 'audible') }, history: mixed }),
    );

    expect(patterns.ebook).toEqual({ class: 'unknown', basis: 'mixed', sample: 6, share: 2, ...NO_EXPECTATION });
  });

  it('is unknown with no basis when nothing applies', () => {
    expect(classifyReleasePattern(input()).ebook).toEqual({ class: 'unknown', basis: 'none', sample: null, share: null, ...NO_EXPECTATION });
  });

  it('never touches the decisions it reads', () => {
    const decisions: Record<MonitoredFormat, ProbeDecision | null> = {
      ebook: decision('unlisted', null, 'hardcover_edition'),
      audiobook: decision('dated', '2026-12-08', 'audible'),
    };
    const before = structuredClone(decisions);

    classifyReleasePattern(input({ decisions, history: history(efPairs(), 'Expeditionary Force', '2026-12-08') }));

    expect(decisions).toEqual(before);
  });
});
