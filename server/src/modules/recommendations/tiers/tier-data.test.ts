import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { csvRows, MAX_TIER_FILE_BYTES, TIER_LISTS_CSV_LIMITS } from './tier-csv';
import { parseTierData } from './tier-data';

const tierlists = readFileSync(new URL('./__fixtures__/inkdrake-tierlists.csv', import.meta.url));
const catalog = readFileSync(new URL('./__fixtures__/inkdrake-series.csv', import.meta.url));

describe('tier CSV', () => {
  it('rejects a tier-list CSV with only the fixture headers', () => {
    const headerOnly = Buffer.from(tierlists.toString().split('\n').slice(0, 4).join('\n'));
    expect(() => parseTierData(headerOnly, catalog)).toThrow('no lists with at least five ratings');
  });

  it('reads BOMs, doubled quotes, quoted newlines, commas, CRLF and empty final cells', () => {
    const input = Buffer.from('\ufeffa,"b,b","c""c"\r\n"a\r\nb",,\r\n');
    expect([...csvRows(input, TIER_LISTS_CSV_LIMITS)]).toEqual([
      ['a', 'b,b', 'c"c'],
      ['a\r\nb', '', ''],
    ]);
  });

  it('preserves duplicate titles by ID and keeps only distinct lists with five or more ratings', () => {
    const data = parseTierData(tierlists, catalog);
    expect(data.series.slice(0, 2)).toEqual([
      { id: '01ABC', title: 'Twin, "Stars"', slug: 'twin-stars', author: 'Aria Vale' },
      { id: '01DEF', title: 'Twin, "Stars"', slug: 'twin-stars-two', author: 'Briar Vale' },
    ]);
    expect(data.lists.map((list) => [...list])).toEqual([
      [1, 2, 3, 4, 8, 0],
      [7, 6, 5, 1, 2, 0],
    ]);
    expect(data.ratings).toBe(10);
  });

  it.each([
    [Buffer.alloc(MAX_TIER_FILE_BYTES + 1), /file size/],
    [Buffer.from('a\n'.repeat(5001)), /too many rows/],
    [Buffer.from(','.repeat(5000)), /too many columns/],
    [Buffer.from(`"${'a'.repeat(301)}"`), /cell exceeds/],
    [Buffer.from([255]), /UTF-8/],
    [Buffer.from('"unclosed'), /unclosed quote/],
    [Buffer.from('"abc";DROP TABLE'), /invalid quoting/],
  ])('rejects invalid CSV input %#', (input, message) => {
    expect(() => [...csvRows(input, TIER_LISTS_CSV_LIMITS)]).toThrow(message);
  });

  it('rejects missing metadata, duplicate IDs, control characters and unknown rating cells', () => {
    const csv = tierlists.toString();
    for (const [changed, message] of [
      [csv.replace('\nauthor,', '\nreader,'), /requires slug, author and #/],
      [csv.replace('01DEF', '01ABC'), /series metadata/],
      [csv.replace('Aria Vale', 'Aria\0Vale'), /invalid characters/],
      [csv.replace('42,S,', '42,=EXEC(),'), /Invalid tier rating/],
    ] as const) {
      expect(() => parseTierData(Buffer.from(changed), catalog)).toThrow(message);
    }
  });
});
