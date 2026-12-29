import { describe, expect, it } from 'vitest';

import type { BookRecord } from './book-record';
import { formatRecordReport, summarizeRecords, type RecordReportEntry } from './record-report';

const baseRecord: BookRecord = {
  version: 2,
  kind: 'fiction',
  about: 'A farmer cultivates in peace.',
  subgenres: [],
  appeal: [],
  putOffs: [],
  tags: [],
  known: 'some',
  reviewsRead: 1,
};

const baseEntry: RecordReportEntry = {
  title: 'Beware of Chicken',
  verdict: 0.6,
  withSignals: 0.6,
  completedReads: 1,
  fast: false,
  record: null,
  weights: [],
};

describe('formatRecordReport', () => {
  it('prints one readable block per book', () => {
    const text = formatRecordReport([
      {
        title: 'Beware of Chicken',
        verdict: 0.8,
        withSignals: 0.9,
        completedReads: 2,
        fast: false,
        record: {
          version: 2,
          kind: 'fiction',
          about: 'A farmer cultivates in peace.',
          subgenres: [],
          appeal: [{ text: 'gentle humour', spread: 'many', letter: 'c' }],
          putOffs: [{ text: 'slow start', spread: 'few', letter: null }],
          tags: ['cozy', 'fantasy'],
          known: 'well',
          reviewsRead: 12,
        },
        weights: [1.5],
      },
    ]);
    expect(text).toBe(
      [
        'Beware of Chicken',
        '  enjoyed: 0.80 -> 0.90 (read 2 times)',
        '  known: well, 12 reviews, fiction',
        '  about: A farmer cultivates in peace.',
        '  liked: gentle humour (many, x1.5)',
        '  disliked: slow start (few)',
        '  tags: cozy, fantasy',
        '',
      ].join('\n'),
    );
  });

  it('says so when a book has no record yet', () => {
    expect(
      formatRecordReport([{ title: 'New', verdict: 0.6, withSignals: 0.6, completedReads: 1, fast: false, record: null, weights: [] }]),
    ).toContain('  no record yet');
  });

  it('prints fast reads and rereads even when the displayed verdict stays the same', () => {
    expect(
      formatRecordReport([
        { title: 'Fast', verdict: 1, withSignals: 1, completedReads: 1, fast: true, record: null, weights: [] },
        { title: 'Both', verdict: 1, withSignals: 1, completedReads: 2, fast: true, record: null, weights: [] },
        { title: 'Neither', verdict: 0.6, withSignals: 0.601, completedReads: 1, fast: false, record: null, weights: [] },
      ]),
    ).toBe(
      [
        'Fast',
        '  enjoyed: 1.00 (read fast)',
        '  no record yet',
        '',
        'Both',
        '  enjoyed: 1.00 (read 2 times, read fast)',
        '  no record yet',
        '',
        'Neither',
        '  enjoyed: 0.60',
        '  no record yet',
        '',
      ].join('\n'),
    );
  });

  it('joins phrases on one line, omits neutral weights and uses singular review', () => {
    expect(
      formatRecordReport([
        {
          title: 'One review',
          verdict: 0.6,
          withSignals: 0.6,
          completedReads: 1,
          fast: false,
          record: {
            version: 2,
            kind: 'fiction',
            about: 'A farmer cultivates in peace.',
            subgenres: [],
            appeal: [
              { text: 'gentle humour', spread: 'many', letter: 'c' },
              { text: 'quiet setting', spread: 'some', letter: 'w' },
            ],
            putOffs: [
              { text: 'slow start', spread: 'few', letter: null },
              { text: 'low stakes', spread: 'some', letter: null },
            ],
            tags: [],
            known: 'some',
            reviewsRead: 1,
          },
          weights: [1, 0.76],
        },
      ]),
    ).toBe(
      [
        'One review',
        '  enjoyed: 0.60',
        '  known: some, 1 review, fiction',
        '  about: A farmer cultivates in peace.',
        '  liked: gentle humour (many); quiet setting (some, x0.8)',
        '  disliked: slow start (few); low stakes (some)',
        '',
      ].join('\n'),
    );
  });

  it('prints each text field on one line', () => {
    const text = formatRecordReport([
      {
        title: ' A\n  Book ',
        verdict: 0.6,
        withSignals: 0.6,
        completedReads: 1,
        fast: false,
        record: {
          version: 2,
          kind: 'fiction',
          about: ' A farmer\n cultivates in peace. ',
          subgenres: [],
          appeal: [{ text: ' gentle\n humour ', spread: 'many', letter: 'c' }],
          putOffs: [{ text: ' slow\t\n start ', spread: 'few', letter: null }],
          tags: [' cozy ', ' found\n family '],
          known: 'some',
          reviewsRead: 1,
        },
        weights: [1],
      },
    ]);
    expect(text).toBe(
      [
        'A Book',
        '  enjoyed: 0.60',
        '  known: some, 1 review, fiction',
        '  about: A farmer cultivates in peace.',
        '  liked: gentle humour (many)',
        '  disliked: slow start (few)',
        '  tags: cozy, found family',
        '',
      ].join('\n'),
    );
  });

  it('names the sources the record was read from, in a fixed order, under how well known it is', () => {
    const lines = (from?: BookRecord['from']) =>
      formatRecordReport([
        { title: 'Read', verdict: 0.6, withSignals: 0.6, completedReads: 1, fast: false, record: { ...baseRecord, from }, weights: [] },
      ]).split('\n');
    const read = lines(['hardcover', 'audible', 'goodreads']);
    expect(read[read.findIndex((line) => line.startsWith('  known: ')) + 1]).toBe('  read from: audible, hardcover, goodreads');
    expect(lines().join()).not.toContain('read from');
    expect(lines([]).join()).not.toContain('read from');
  });

  it('prints the narration on its own line and says whose it is', () => {
    const narration = {
      points: [
        { text: ' warm\n narrator ', spread: 'many' as const },
        { text: 'odd accents', spread: 'few' as const },
      ],
      audibleId: 'B08G9PRS1K',
    };
    const printed = (audibleId?: string | null, saved: BookRecord['narration'] = narration) =>
      formatRecordReport([{ ...baseEntry, audibleId, record: { ...baseRecord, narration: saved } }]).split('\n');
    const phrases = 'warm narrator (many); odd accents (few)';
    expect(printed('B08G9PRS1K')).toContain(`  narration: ${phrases}`);
    for (const other of ['B01N48VJFJ', null, undefined]) {
      expect(printed(other)).toContain(`  narration of another or an unknown edition: ${phrases}`);
    }
    expect(printed('B08G9PRS1K', { ...narration, audibleId: null })).toContain(`  narration of another or an unknown edition: ${phrases}`);
    expect(formatRecordReport([{ ...baseEntry, record: baseRecord }])).not.toContain('narration');
  });

  it('prints the subgenres', () => {
    const record = { ...baseRecord, subgenres: ['litrpg', 'cozy fantasy'] };
    expect(formatRecordReport([{ ...baseEntry, record }])).toContain('  subgenres: litrpg, cozy fantasy\n');
  });

  it('omits empty liked and disliked lines', () => {
    expect(
      formatRecordReport([
        {
          title: 'Blurb only',
          verdict: 0.6,
          withSignals: 0.6,
          completedReads: 0,
          fast: false,
          record: {
            version: 2,
            kind: 'nonfiction',
            about: 'A guide to growing vegetables.',
            subgenres: [],
            appeal: [],
            putOffs: [],
            tags: ['gardening'],
            known: 'blurb',
            reviewsRead: 0,
          },
          weights: [],
        },
      ]),
    ).toBe(
      [
        'Blurb only',
        '  enjoyed: 0.60',
        '  known: blurb, 0 reviews, nonfiction',
        '  about: A guide to growing vegetables.',
        '  tags: gardening',
        '',
      ].join('\n'),
    );
  });
});

describe('summarizeRecords', () => {
  it('counts records by how well known they are', () => {
    const entry = (known: 'well' | 'some' | 'blurb' | null): RecordReportEntry => ({
      ...baseEntry,
      record: known ? { ...baseRecord, known } : null,
    });
    expect(summarizeRecords([entry('well'), entry('well'), entry('some'), entry('blurb'), entry(null)])).toBe(
      '5 books: 2 well known, 1 some reviews, 1 blurb only, 1 no record yet',
    );
    expect(summarizeRecords([])).toBe('0 books');
  });

  it('leaves out groups with no books', () => {
    expect(summarizeRecords([baseEntry])).toBe('1 book: 1 no record yet');
  });
});
