import { BadRequestException } from '@nestjs/common';

export const MAX_TIER_FILE_BYTES = 20 * 1024 * 1024;
export const TIER_LISTS_CSV_LIMITS = { maxRows: 5_000, maxColumns: 5_000 };
export const SERIES_CSV_LIMITS = { maxRows: 100_000, maxColumns: 10 };
const MAX_CELL_LENGTH = 300;

export function* csvRows(bytes: Buffer, { maxRows, maxColumns }: { maxRows: number; maxColumns: number }): Generator<string[], undefined> {
  if (bytes.length > MAX_TIER_FILE_BYTES) throw new BadRequestException('Tier CSV exceeds the file size limit');
  let input: string;
  try {
    input = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BadRequestException('Tier CSV must be UTF-8');
  }

  let row: string[] = [];
  let cell = '';
  let rows = 0;
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  const endCell = () => {
    if (row.length >= maxColumns) throw new BadRequestException('Tier CSV has too many columns');
    row.push(cell);
    cell = '';
    state = 'start';
  };

  for (let i = 0; i < input.length; i++) {
    const character = input[i];
    if (state === 'quoted') {
      if (character === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (character === '"') {
        state = 'closed';
      } else {
        cell += character;
      }
    } else if (character === ',') {
      endCell();
    } else if (character === '\n' || character === '\r') {
      endCell();
      if (++rows > maxRows) throw new BadRequestException('Tier CSV has too many rows');
      yield row;
      row = [];
      if (character === '\r' && input[i + 1] === '\n') i++;
    } else if (state === 'start' && character === '"') {
      state = 'quoted';
    } else if (state === 'closed' || character === '"') {
      throw new BadRequestException('Tier CSV has invalid quoting');
    } else {
      state = 'plain';
      cell += character;
    }
    if (cell.length > MAX_CELL_LENGTH) throw new BadRequestException('Tier CSV cell exceeds the length limit');
  }

  if (state === 'quoted') throw new BadRequestException('Tier CSV has an unclosed quote');
  if (state !== 'start' || row.length) {
    endCell();
    if (rows >= maxRows) throw new BadRequestException('Tier CSV has too many rows');
    yield row;
  }
  return undefined;
}
