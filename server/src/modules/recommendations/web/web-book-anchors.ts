import type { bookMetadata, bookSeries, genres } from '../../../db/schema';
import type { ListLane } from '../lists/list-book';
import { bookLane, NONFICTION_CATEGORIES } from '../pipeline/genre-lane';

export type BookAnchorEvidence = {
  position: number;
  isAnchor: boolean;
  subtitle: (typeof bookMetadata.$inferSelect)['subtitle'];
  seriesName: (typeof bookSeries.$inferSelect)['name'] | null;
  labels: (typeof genres.$inferSelect)['name'][];
};

const NONFICTION_LABELS = new Set(['nonfiction', ...[...NONFICTION_CATEGORIES].map(normalizeLabel)]);

function normalizeLabel(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function textVotes(text: string): ListLane[] {
  if (bookLane({ title: '', subtitle: text, description: null, series: [], genres: [] }) === 'litrpg') return ['litrpg'];
  if (/^science fiction (?:&|and) fantasy$/i.test(text.trim())) return [];
  const votes: ListLane[] = [];
  if (/\b(?:science fiction|sci[ -]?fi|space opera)\b/i.test(text)) votes.push('science_fiction');
  if (/\bfantasy\b/i.test(text)) votes.push('fantasy');
  if (/\b(?:non[ -]?fiction|memoir|autobiography|biography)\b/i.test(text) || NONFICTION_LABELS.has(normalizeLabel(text))) votes.push('nonfiction');
  return votes;
}

function laneVotes({ subtitle, labels }: BookAnchorEvidence): ListLane[] {
  const unique = new Map(labels.map((label) => [normalizeLabel(label), label]));
  return [...textVotes(subtitle ?? ''), ...[...unique.values()].flatMap(textVotes)];
}

function clearLane(votes: ListLane[]): ListLane | null {
  const counts = new Map<ListLane, number>();
  for (const vote of votes) counts.set(vote, (counts.get(vote) ?? 0) + 1);
  const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
  return first && first[1] !== second?.[1] ? first[0] : null;
}

export function bookAnchorLane(evidence: BookAnchorEvidence[]): ListLane | null {
  const own = evidence.find(({ isAnchor }) => isAnchor);
  if (!own) return null;
  const votes = laneVotes(own);
  if (votes.length) return clearLane(votes);
  return clearLane(evidence.filter(({ isAnchor }) => !isAnchor).flatMap((book) => clearLane(laneVotes(book)) ?? []));
}
