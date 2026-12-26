import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';

export interface WikiCell {
  text: string;
  /** The text split at each line break, "and" or "&" that is outside every link, template and bracket. */
  names: string[];
  /** Whether a template this reader does not know left the cell empty. */
  unreadable: boolean;
}

/** Cells are plain text; header names are lower case. */
export interface WikiTable {
  header: string[];
  rows: WikiCell[][];
}

interface Span {
  start: number;
  end: number;
}

const MAX_COLUMNS = 20;
const MAX_NESTING = 8;
const NAME_SEPARATOR = /<br\b[^<>]*>|(?<=[\s>])(?:and|&amp;|&)(?=[\s<])/gi;
const EMPTY_CELL: WikiCell = { text: '', names: [], unreadable: false };

/** Drops comments and references. One that never ends takes the rest of the page with it. */
function removeNotes(wikitext: string): string {
  const opening = /<!--|<ref(?=[\s/>])/gi;
  const closing = /<\/ref\s*>/gi;
  let text = '';
  let position = 0;
  for (;;) {
    opening.lastIndex = position;
    const note = opening.exec(wikitext);
    if (!note) return text + wikitext.slice(position);
    text += wikitext.slice(position, note.index);

    if (note[0] === '<!--') {
      const end = wikitext.indexOf('-->', note.index + 4);
      if (end === -1) return text;
      position = end + 3;
      continue;
    }

    const tagEnd = wikitext.indexOf('>', note.index);
    if (tagEnd === -1) return text;
    position = tagEnd + 1;
    if (wikitext[tagEnd - 1] === '/') continue;
    closing.lastIndex = position;
    if (!closing.exec(wikitext)) return text;
    position = closing.lastIndex;
  }
}

/** Maps where each closed link or template starts to where it ends. Unclosed ones are left as text. */
function matchBrackets(text: string): Map<number, number> {
  const ends = new Map<number, number>();
  const open: { start: number; closing: string }[] = [];
  const waiting: Record<string, number> = { ']]': 0, '}}': 0 };
  for (const { 0: mark, index } of text.matchAll(/\[\[|\]\]|\{\{|\}\}/g)) {
    if (mark === '[[' || mark === '{{') {
      const closing = mark === '[[' ? ']]' : '}}';
      open.push({ start: index, closing });
      waiting[closing]++;
      continue;
    }
    if (!waiting[mark]) continue;
    for (let last = open.pop(); last; last = open.pop()) {
      waiting[last.closing]--;
      if (last.closing !== mark) continue;
      ends.set(last.start, index + 2);
      break;
    }
  }
  return ends;
}

class WikitextReader {
  private readonly ends: Map<number, number>;
  private unknownTemplate = false;

  constructor(private readonly text: string) {
    this.ends = matchBrackets(text);
  }

  /** Every table on the page, or none when one is malformed, since the page may then be cut off. */
  tables(): WikiTable[] {
    const tables: WikiTable[] = [];
    const tableStart = /^[ \t:]*\{\|/gm;
    while (tableStart.exec(this.text)) {
      const table = this.tableCells(tableStart.lastIndex);
      if (!table) return [];
      tableStart.lastIndex = table.end;
      const [header, ...rows] = table.rows;
      if (header) tables.push(this.readTable(header, rows));
    }
    return tables;
  }

  private tableCells(start: number): { rows: Span[][]; end: number } | null {
    const { text, ends } = this;
    const rows: Span[][] = [[]];
    let cellStart = -1;
    let headerLine = false;
    const closeCell = (end: number) => {
      if (cellStart !== -1) rows[rows.length - 1].push({ start: cellStart, end });
      cellStart = -1;
    };

    let index = start;
    while (index < text.length) {
      const end = ends.get(index);
      if (end !== undefined) {
        index = end;
        continue;
      }

      if (text[index] === '\n') {
        const lineEnd = index++;
        while (text[index] === ' ' || text[index] === '\t') index++;
        if (text.startsWith('{|', index)) return null;
        if (text[index] !== '|' && text[index] !== '!') continue;

        closeCell(lineEnd);
        if (text.startsWith('|}', index)) return { rows: rows.filter((row) => row.length), end: index + 2 };
        if (text.startsWith('|-', index)) rows.push([]);
        else if (!text.startsWith('|+', index)) cellStart = index + 1;
        headerLine = text[index] === '!';
        index++;
        continue;
      }

      if (cellStart !== -1 && (text.startsWith('||', index) || (headerLine && text.startsWith('!!', index)))) {
        closeCell(index);
        index += 2;
        cellStart = index;
        continue;
      }
      index++;
    }
    return null;
  }

  private readTable(headerCells: Span[], rowCells: Span[][]): WikiTable {
    const header = headerCells
      .slice(0, MAX_COLUMNS)
      .flatMap((span) => {
        const {
          cell: { text },
          columns,
        } = this.readCell(span);
        return Array<string>(Math.min(columns, MAX_COLUMNS)).fill(text.toLowerCase());
      })
      .slice(0, MAX_COLUMNS);

    const above = header.map(() => ({ cell: EMPTY_CELL, rows: 0 }));
    const rows = rowCells.map((cells) => {
      const row: WikiCell[] = [];
      let next = 0;
      while (row.length < header.length) {
        const carried = above[row.length];
        if (carried.rows > 0 || next === cells.length) {
          row.push(carried.rows > 0 ? carried.cell : EMPTY_CELL);
          carried.rows--;
          continue;
        }
        const { cell, ...spans } = this.readCell(cells[next++]);
        for (let column = 0; column < spans.columns && row.length < header.length; column++) {
          above[row.length] = { cell, rows: spans.rows - 1 };
          row.push(cell);
        }
      }
      return row;
    });
    return { header, rows };
  }

  private readCell({ start, end }: Span): { cell: WikiCell; rows: number; columns: number } {
    const separator = this.find('|', start, end);
    const attributes = separator === -1 ? '' : this.text.slice(start, separator);
    const span = (pattern: RegExp) => Math.max(1, Number(pattern.exec(attributes)?.[1] ?? 1));

    const content = { start: separator === -1 ? start : separator + 1, end };
    this.unknownTemplate = false;
    const text = this.shown(content);
    return {
      cell: { text, names: this.names(content, text), unreadable: this.unknownTemplate && !/[\p{L}\p{N}]/u.test(text) },
      rows: span(/\browspan\s*=\s*["']?(\d+)/i),
      columns: span(/\bcolspan\s*=\s*["']?(\d+)/i),
    };
  }

  private shown({ start, end }: Span): string {
    const text = this.plain(start, end)
      .replace(/\n[*#:;]+/g, '\n')
      .replace(/<br\b[^<>]*>/gi, ' ')
      .replace(/<[^<>]*>/g, '')
      .replace(/[<>]/g, '');
    return text.includes('&') ? htmlToPlainText(text) : text.replace(/\s+/g, ' ').trim();
  }

  private names({ start, end }: Span, whole: string): string[] {
    const parts: Span[] = [];
    let partStart = start;
    let position = start;
    let brackets = 0;
    for (const { 0: mark, index } of this.text.slice(start, end).matchAll(NAME_SEPARATOR)) {
      const separator = start + index;
      while (position < separator) {
        if (this.text[position] === '(') brackets++;
        else if (this.text[position] === ')' && brackets) brackets--;
        position = this.ends.get(position) ?? position + 1;
      }
      // Reading past the separator means it is part of a link or template, such as the name of a duo.
      if (position > separator || brackets) continue;
      parts.push({ start: partStart, end: separator });
      partStart = separator + mark.length;
    }
    if (!parts.length) return whole ? [whole] : [];

    const names: string[] = [];
    for (const part of [...parts, { start: partStart, end }]) {
      const name = this.shown(part).replace(/[,;]$/, '');
      // A note on its own line belongs to the name above it.
      if (name.startsWith('(') && names.length) names[names.length - 1] += ` ${name}`;
      else if (/\p{L}/u.test(name)) names.push(name);
    }
    return names;
  }

  /** The first mark outside every closed link and template. */
  private find(mark: string, start: number, end: number): number {
    for (let index = start; index < end; index = this.ends.get(index) ?? index + 1) {
      if (this.text[index] === mark) return index;
    }
    return -1;
  }

  private plain(start: number, end: number, depth = 0): string {
    if (depth > MAX_NESTING) return '';
    const { text, ends } = this;
    let shown = '';
    let index = start;
    while (index < end) {
      const close = ends.get(index);
      if (close !== undefined) {
        shown += text[index] === '[' ? this.link(index + 2, close - 2, depth + 1) : this.template(index + 2, close - 2, depth + 1);
        index = close;
      } else if (text.startsWith("''", index)) {
        const quotes = index;
        while (index < end && text[index] === "'") index++;
        // Four quotes are an apostrophe followed by bold.
        if (index - quotes === 4) shown += "'";
      } else {
        shown += text[index++];
      }
    }
    return shown;
  }

  private link(start: number, end: number, depth: number): string {
    const separator = this.find('|', start, end);
    return this.plain(separator === -1 ? start : separator + 1, end, depth);
  }

  private template(start: number, end: number, depth: number): string {
    const separator = this.find('|', start, end);
    const name = this.text.slice(start, separator === -1 ? end : separator).trim();
    switch (name.toLowerCase()) {
      case 'sortname': {
        const values = this.parameters(separator, end, depth);
        return [values.get('1') ?? values.get('first'), values.get('2') ?? values.get('last')].filter(Boolean).join(' ');
      }
      case 'sort': {
        const values = this.parameters(separator, end, depth);
        return values.get('2') ?? values.get('1') ?? '';
      }
      case 'lang':
        return this.parameters(separator, end, depth).get('2') ?? '';
      case 'ill':
      case 'interlanguage link': {
        const values = this.parameters(separator, end, depth);
        return values.get('lt') ?? values.get('1') ?? '';
      }
      case 'nobr':
      case 'nowrap':
      case 'sronly':
        return this.parameters(separator, end, depth).get('1') ?? '';
      case "'":
        return "'";
      case 'ndash':
        return '\u2013';
      case 'snd':
        return ' \u2013 ';
      case 'efn':
      case 'refn':
        return '';
      default:
        this.unknownTemplate = true;
        return '';
    }
  }

  private parameters(start: number, end: number, depth: number): Map<string, string> {
    const values = new Map<string, string>();
    let position = 0;
    for (let separator = start; separator !== -1;) {
      const from = separator + 1;
      separator = this.find('|', from, end);
      const to = separator === -1 ? end : separator;
      const equals = this.find('=', from, to);
      const name = equals === -1 ? '' : this.text.slice(from, equals).trim().toLowerCase();
      if (/^[\w-]+$/.test(name)) values.set(name, this.plain(equals + 1, to, depth).trim());
      else values.set(String(++position), this.plain(from, to, depth).trim());
    }
    return values;
  }
}

export function readWikiTables(wikitext: string): WikiTable[] {
  return new WikitextReader(removeNotes(wikitext)).tables();
}
