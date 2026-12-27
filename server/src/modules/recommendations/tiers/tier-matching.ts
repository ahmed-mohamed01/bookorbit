import { normalizeTitleText } from '../../../common/text-match/title-match';
import { parseAuthors } from '../lists/list-authors';
import type { PoolMember } from '../pipeline/taste-pool';
import { authorToken, seriesToken, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import type { TierSeries } from './tier-data';

export type SeriesWork = WorkRef & { seriesName?: string | null };

const BRACKETED_SUFFIX = /(?:\[[^[\]]*\]|\([^()]*\))$/;
const PARENT_SEPARATOR = /:|\s+-\s+|,\s*(?:era|book)\b/i;
const PARENT_SUFFIX = / (?:saga|series|trilogy|cycle|chronicles)$/;

export function tierWork(series: TierSeries): WorkRef {
  return { title: series.title, authors: parseAuthors(series.author) };
}

export function identityKeys({ title, authors, seriesName }: SeriesWork): string[] {
  const titles = new Set([seriesToken(title), seriesToken(workTitleParts(title).full), seriesToken(seriesName ?? '')]);
  return authorKeys([...titles], authors);
}

function authorKeys(names: string[], authors: string[]): string[] {
  const tokens = authors.map(authorToken).filter(Boolean);
  return names.filter(Boolean).flatMap((name) => tokens.map((author) => `${name}\0${author}`));
}

function seriesExclusionKeys(seriesName: string | null | undefined, authors: string[], includeParentAsFull = false): string[] {
  if (!seriesName) return [];
  let name = seriesName.trim();
  for (let suffix = BRACKETED_SUFFIX.exec(name); suffix; suffix = BRACKETED_SUFFIX.exec(name)) {
    name = name.slice(0, suffix.index).trimEnd();
  }
  const full = normalizeTitleText(name).replace(/^the /, '');
  const parent = normalizeTitleText(name.split(PARENT_SEPARATOR, 1)[0]).replace(/^the /, '');
  const parentToken = parent.replace(PARENT_SUFFIX, '');
  const keys = [full && `full\0${full}`, parentToken && `parent\0${parentToken}`];
  if (includeParentAsFull && parent !== full) keys.push(parent && `full\0${parent}`);
  return authorKeys(keys, authors);
}

export function tierMatches(series: TierSeries[]) {
  const index = new Map<string, number[]>();
  const works = series.map(tierWork);
  for (const [column, work] of works.entries()) {
    for (const key of [...identityKeys(work), ...seriesExclusionKeys(work.title, work.authors)]) {
      const columns = index.get(key) ?? [];
      columns.push(column);
      index.set(key, columns);
    }
  }
  return {
    works,
    match: (work: SeriesWork) => new Set(identityKeys(work).flatMap((key) => index.get(key) ?? [])),
    matchSeriesForExclusion: (work: SeriesWork) => seriesExclusionKeys(work.seriesName, work.authors, true).flatMap((key) => index.get(key) ?? []),
  };
}

export async function matchTierProfile(
  { match, matchSeriesForExclusion }: ReturnType<typeof tierMatches>,
  pool: PoolMember[],
  known: SeriesWork[],
  owned: AsyncIterable<SeriesWork> | Iterable<SeriesWork>,
) {
  const excluded = new Set<number>();
  const poolBySeries = new Map<string, PoolMember[]>();
  const matches = new Map<PoolMember, Set<number>>();
  const aliases = new Map<PoolMember, Set<number>>();
  for (const member of pool) {
    const direct = match({ ...member, title: '' });
    matches.set(member, direct.size ? direct : match(member));
    for (const column of match(member)) excluded.add(column);
    for (const column of matchSeriesForExclusion(member)) excluded.add(column);
    if (!member.seriesName || matches.get(member)!.size) continue;
    aliases.set(member, new Set());
    for (const key of identityKeys({ ...member, title: '' })) {
      const members = poolBySeries.get(key) ?? [];
      members.push(member);
      poolBySeries.set(key, members);
    }
  }

  for await (const work of owned) {
    const columns = match(work);
    for (const column of columns) excluded.add(column);
    for (const column of matchSeriesForExclusion(work)) excluded.add(column);
    if (!columns.size || !work.seriesName) continue;
    for (const key of identityKeys({ ...work, title: '' })) {
      for (const member of poolBySeries.get(key) ?? []) {
        for (const column of columns) aliases.get(member)!.add(column);
      }
    }
  }
  for (const work of known) for (const column of match(work)) excluded.add(column);

  const byColumn = new Map<number, PoolMember[]>();
  for (const [member, direct] of matches) {
    const columns = aliases.get(member) ?? direct;
    for (const column of columns) excluded.add(column);
    if (columns.size !== 1) continue;
    const [column] = columns;
    const members = byColumn.get(column) ?? [];
    members.push(member);
    byColumn.set(column, members);
  }

  const profile = [...byColumn].map(([column, members]) => ({
    column,
    verdict: members.reduce((sum, { verdict }) => sum + verdict, 0) / members.length,
  }));
  return { excluded, profile, anchors: byColumn };
}
