import { RECORD_SOURCES } from '../feel/reader-reviews';
import { narrationOf, type BookRecord, type RecordKnown } from './book-record';

export interface RecordReportEntry {
  title: string;
  verdict: number;
  withSignals: number;
  completedReads: number;
  fast: boolean;
  record: BookRecord | null;
  weights: number[];
  /** The reader's own copy. */
  audibleId?: string | null;
}

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function formatEntry({ title, verdict, withSignals, completedReads, fast, record, weights, audibleId }: RecordReportEntry): string {
  const before = verdict.toFixed(2);
  const after = withSignals.toFixed(2);
  const enjoyed = before === after ? before : `${before} -> ${after}`;
  const signals: string[] = [];
  if (completedReads >= 2) signals.push(`read ${completedReads} times`);
  if (fast) signals.push('read fast');

  const lines = [oneLine(title), `  enjoyed: ${enjoyed}${signals.length ? ` (${signals.join(', ')})` : ''}`];
  if (!record) return [...lines, '  no record yet', ''].join('\n');

  const { known, reviewsRead, kind, about, subgenres, appeal, putOffs, narration, tags, from } = record;
  lines.push(`  known: ${known}, ${reviewsRead} ${reviewsRead === 1 ? 'review' : 'reviews'}, ${kind}`);
  if (from?.length) lines.push(`  read from: ${RECORD_SOURCES.filter((source) => from.includes(source)).join(', ')}`);
  lines.push(`  about: ${oneLine(about)}`);
  if (subgenres.length) lines.push(`  subgenres: ${subgenres.join(', ')}`);
  if (appeal.length) {
    const liked = appeal.map(({ text, spread }, index) => {
      const weight = weights[index] ?? 1;
      return `${oneLine(text)} (${spread}${weight === 1 ? '' : `, x${weight.toFixed(1)}`})`;
    });
    lines.push(`  liked: ${liked.join('; ')}`);
  }
  if (putOffs.length) {
    const disliked = putOffs.map(({ text, spread }) => `${oneLine(text)} (${spread})`);
    lines.push(`  disliked: ${disliked.join('; ')}`);
  }
  if (narration) {
    const whose = narrationOf(record, audibleId).length ? '' : ' of another or an unknown edition';
    lines.push(`  narration${whose}: ${narration.points.map(({ text, spread }) => `${oneLine(text)} (${spread})`).join('; ')}`);
  }
  if (tags.length) lines.push(`  tags: ${tags.map(oneLine).join(', ')}`);
  return [...lines, ''].join('\n');
}

export function formatRecordReport(entries: RecordReportEntry[]): string {
  return entries.map(formatEntry).join('\n');
}

/** One line counting the entries by how well known their record is. */
export function summarizeRecords(entries: RecordReportEntry[]): string {
  const count = (known: RecordKnown | undefined) => entries.filter(({ record }) => record?.known === known).length;
  const groups = [
    { books: count('well'), label: 'well known' },
    { books: count('some'), label: 'some reviews' },
    { books: count('blurb'), label: 'blurb only' },
    { books: count(undefined), label: 'no record yet' },
  ]
    .filter(({ books }) => books > 0)
    .map(({ books, label }) => `${books} ${label}`);
  const total = `${entries.length} ${entries.length === 1 ? 'book' : 'books'}`;
  return groups.length ? `${total}: ${groups.join(', ')}` : total;
}
