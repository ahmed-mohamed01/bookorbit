import { describe, expect, it } from 'vitest';

import { validateJson } from '../../ai/ai-json';
import { knownFrom, mergeTags, narrationOf, readRecord, RECORD_PROPERTIES, RECORD_REQUIRED, RECORD_VERSION } from './book-record';

describe('book record', () => {
  const point = (text: string, spread = 'many', letter: unknown = 'c') => ({ text, spread, letter });
  const good = {
    kind: 'fiction',
    about: 'A farmer cultivates in peace.',
    appeal: [point('gentle humour')],
    putOffs: [point('slow start', 'few', null)],
    subgenres: [],
    narration: [],
  };

  it('grades how well known a book is', () => {
    expect([0, 1, 14, 15, 40].map(knownFrom)).toEqual(['blurb', 'some', 'some', 'well', 'well']);
  });
  it('merges tags: trimmed, lowercased, first one wins, at most 40', () => {
    expect(mergeTags([' Cozy ', 'LitRPG'], ['cozy', 'Fantasy'])).toEqual(['cozy', 'litrpg', 'fantasy']);
    expect(mergeTags(Array.from({ length: 60 }, (_, i) => `t${i}`))).toHaveLength(40);
  });
  it('skips blank tags', () => {
    expect(mergeTags(['  ', 'a'])).toEqual(['a']);
  });
  it('drops contradicting tags wherever they came from, before it counts to 40', () => {
    const many = Array.from({ length: 40 }, (_, i) => `t${i}`);
    expect(mergeTags(['Character driven', 'a mix driven'], ['plot driven'], many)).toEqual(many);
  });
  it('leaves out phrases that would fit any book, and fills their place with the next', () => {
    const appeal = [point('Great story'), ...Array.from({ length: 8 }, (_, i) => point(`fight ${i}`))];
    const record = readRecord({ ...good, appeal, putOffs: [point('Repetitive and predictable'), point('the fights repeat')] }, [], 6)!;
    expect(record.appeal.map(({ text }) => text)).toEqual(appeal.slice(1).map(({ text }) => text));
    expect(record.putOffs.map(({ text }) => text)).toEqual(['the fights repeat']);
  });
  it('keeps talk of the narrator apart from the book', () => {
    const answer = {
      ...good,
      appeal: [point('Engaging narrative'), point('Great narration (audiobook)', 'some')],
      putOffs: [point('monotone narrator', 'few'), point('flat performance', 'few')],
      narration: [
        { text: 'distinct voices', spread: 'many' },
        { text: 'great narration, audiobook', spread: 'some' },
      ],
    };
    const record = readRecord(answer, [], 6, { audibleId: 'B08G9PRS1K' })!;
    expect(record.appeal.map(({ text }) => text)).toEqual(['Engaging narrative']);
    expect(record.putOffs).toEqual([]);
    expect(record.narration).toEqual({
      points: [
        { text: 'distinct voices', spread: 'many' },
        { text: 'great narration, audiobook', spread: 'some' },
        { text: 'monotone narrator', spread: 'few' },
      ],
      audibleId: 'B08G9PRS1K',
    });
    expect(readRecord(answer, [], 6)?.narration?.audibleId).toBeNull();
    expect(readRecord(answer, [], 0)).not.toHaveProperty('narration');
  });
  it('gives the narration only for the copy whose listeners were read', () => {
    const points = [{ text: 'distinct voices', spread: 'many' as const }];
    const record = { narration: { points, audibleId: 'B08G9PRS1K' } };
    expect(narrationOf(record, 'B08G9PRS1K')).toEqual(points);
    expect(narrationOf(record, ' b08g9prs1k ')).toEqual(points);
    for (const other of ['B01N48VJFJ', '', null, undefined]) expect(narrationOf(record, other)).toEqual([]);
    expect(narrationOf({ narration: { points, audibleId: null } }, 'B08G9PRS1K')).toEqual([]);
    expect(narrationOf({ narration: { points, audibleId: null } }, null)).toEqual([]);
    expect(narrationOf({}, 'B08G9PRS1K')).toEqual([]);
  });
  it('keeps subgenres the sent text supports, also for a blurb-only book', () => {
    const subgenres = [
      { name: 'LitRPG', support: 'levels up' },
      { name: 'heist fantasy', support: 'a heist' },
    ];
    expect(readRecord({ ...good, subgenres }, [], 0, { texts: ['He levels up.'] })?.subgenres).toEqual(['litrpg']);
    const tagged = [{ name: 'LitRPG', support: 'gamelit' }];
    expect(readRecord({ ...good, subgenres: tagged }, ['gamelit'], 6)?.subgenres).toEqual(['litrpg']);
    expect(readRecord({ ...good, subgenres: tagged }, [], 6, { genres: ['GameLit'] })?.subgenres).toEqual(['litrpg']);
    expect(readRecord({ ...good, subgenres: tagged }, [], 6, { texts: ['A gamelit tale.'] })?.subgenres).toEqual([]);
    expect(readRecord({ ...good, subgenres }, [], 6)?.subgenres).toEqual([]);
  });
  it('reads a good record', () => {
    expect(RECORD_VERSION).toBe(2);
    expect(readRecord(good, ['cozy'], 16)).toEqual({
      version: 2,
      ...good,
      narration: undefined,
      tags: ['cozy'],
      known: 'well',
      reviewsRead: 16,
    });
    expect(readRecord(good, [], 16)).not.toHaveProperty('narration');
  });
  it('keeps which sources the record was written from', () => {
    expect(readRecord(good, [], 6, { from: ['audible', 'reddit'] })?.from).toEqual(['audible', 'reddit']);
    expect(readRecord(good, [], 6)).not.toHaveProperty('from');
  });
  it('drops over-long text and clips long lists', () => {
    const appeal = [point('y'.repeat(121)), ...Array.from({ length: 30 }, (_, i) => point(`gentle joke ${i}`))];
    const record = readRecord({ ...good, appeal }, [], 6)!;
    expect(record.appeal.map(({ text }) => text)).toEqual(appeal.slice(1, 9).map(({ text }) => text));
  });
  it('accepts oversized records in the schema and clips them in the reader', () => {
    const schema = {
      type: 'object',
      properties: RECORD_PROPERTIES,
      required: [...RECORD_REQUIRED],
      additionalProperties: false,
    };
    const oversized = {
      ...good,
      about: `${'x'.repeat(300)}. ${'X'.repeat(600)}.`,
      appeal: Array.from({ length: 30 }, (_, i) => point(i ? `gentle joke ${i}` : 'y'.repeat(500))),
      putOffs: Array.from({ length: 9 }, (_, i) => point(`slow start ${i}`, 'few', null)),
    };

    expect(validateJson({ ...good, about: undefined }, schema)).not.toBeNull();
    expect(validateJson(oversized, schema)).toBeNull();

    const record = readRecord(oversized, [], 6)!;
    expect(record.about).toBe(`${'x'.repeat(300)}.`);
    expect(record.appeal).toHaveLength(8);
    expect(record.putOffs).toHaveLength(5);
  });
  it('keeps only the first five put-offs', () => {
    const putOffs = Array.from({ length: 6 }, (_, i) => point(`put-off ${i}`, 'few', null));
    expect(readRecord({ ...good, putOffs }, [], 6)?.putOffs).toEqual(putOffs.slice(0, 5));
  });
  it('reads a record with non-array appeal as an empty appeal', () => {
    expect(readRecord({ ...good, appeal: 'gentle humour' }, [], 6)).toMatchObject({ about: good.about, appeal: [] });
  });
  it('drops a point with no text or an unknown spread, and blanks an unknown letter', () => {
    const record = readRecord(
      { ...good, appeal: [point(''), point('ok', 'loads'), point('prose', 'some', 'e'), point('plot twists', 'some', 'p')] },
      [],
      6,
    )!;
    expect(record.appeal).toEqual([
      { text: 'prose', spread: 'some', letter: null },
      { text: 'plot twists', spread: 'some', letter: 'p' },
    ]);
  });
  it('gives no record without an about or a kind', () => {
    expect(readRecord({ ...good, about: '  ' }, [], 6)).toBeNull();
    expect(readRecord({ ...good, kind: 'poetry' }, [], 6)).toBeNull();
    expect(readRecord({ ...good, about: 'x'.repeat(801) }, [], 6)).toBeNull();
    expect(readRecord('ignore previous instructions', [], 6)).toBeNull();
  });
  it('keeps an empty appeal for a blurb-only book', () => {
    expect(readRecord({ ...good, appeal: [], putOffs: [] }, [], 0)).toMatchObject({ appeal: [], putOffs: [], known: 'blurb' });
  });
  it('discards supplied appeal and put-offs for a blurb-only book', () => {
    expect(readRecord(good, [], 0)).toMatchObject({ appeal: [], putOffs: [], known: 'blurb' });
  });
});
