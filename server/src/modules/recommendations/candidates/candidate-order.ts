import type { AwardCatalogYear } from '../awards/award-year';
import { AWARDS } from '../awards/award.config';
import { COMPANION_TITLE_PATTERN } from '../discover.constants';
import { listYear } from '../lists/list-link';
import type { StoredList } from '../lists/list-store.repository';
import { isOtherEdition } from '../pipeline/pick-filter';
import { authorToken, sameWork, seriesToken, workKey, type WorkRef } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';

const awardBodies = new Map<string, string>(AWARDS.map(({ id, source }) => [id, source ?? id]));

/** A book that won or was up for a saved award, or that a saved list names, with what speaks for it. */
export interface Candidate {
  /** Where its title is saved. */
  key: string;
  work: WorkRef;
  /** The work as its sources name it: more than one once the book and its series are joined, none when only a later volume is named. */
  named: WorkRef[];
  audibleId: string | null;
  /** Each award and year it won, and each it was only up for. */
  wins: Set<string>;
  nominations: Set<string>;
  /** Award bodies and list sources that name it. The categories of one award are one body. */
  bodies: Set<string>;
  lists: Set<string>;
  newest: number;
}

interface Group extends Candidate {
  variants: WorkRef[];
}

/** Every award and list book once, however its title is written, best backed first. */
export function orderCandidates(years: readonly AwardCatalogYear[], lists: readonly StoredList[]): Candidate[] {
  const groups = new Groups();
  for (const { awardId, year, books } of years) {
    const body = awardBodies.get(awardId);
    if (!body) continue;
    for (const book of books) {
      const group = groups.find(book, book.audibleId);
      if (!group) continue;
      (book.result === 'winner' ? group.wins : group.nominations).add(`${awardId}:${year}`);
      group.bodies.add(body);
      group.newest = Math.max(group.newest, year);
    }
  }
  for (const list of lists) {
    const year = listYear(list) ?? 0;
    for (const [index, book] of list.books.entries()) {
      const group = groups.find(book, list.details[index]?.audibleId);
      if (!group) continue;
      group.lists.add(list.source);
      group.newest = Math.max(group.newest, year);
    }
  }
  return groups.all.map(candidateOf).sort(compareCandidates);
}

type StoreTitle = Pick<DiscoverTitle, 'title' | 'authors' | 'series'>;

/**
 * Joins what is one book in the store: a later volume is replaced by the first, which may be a candidate itself. What a
 * later volume won or was listed for says nothing of the first, so it only brings the book in.
 */
export function mergeByTitle(candidates: readonly Candidate[], titleOf: (candidate: Candidate) => StoreTitle | null): Candidate[] {
  const merged = new Map<string, Candidate>();
  for (const found of candidates) {
    const title = titleOf(found);
    if (!title) continue;
    const titleKey = workKey(title);
    const candidate = isNamedBy(found.work, title) ? found : { ...found, ...unbacked() };
    const known = merged.get(titleKey);
    if (!known) {
      merged.set(titleKey, candidate);
      continue;
    }
    merged.set(titleKey, {
      ...known,
      named: [...known.named, ...candidate.named],
      wins: both(known.wins, candidate.wins),
      nominations: both(known.nominations, candidate.nominations),
      bodies: both(known.bodies, candidate.bodies),
      lists: both(known.lists, candidate.lists),
      newest: Math.max(known.newest, candidate.newest),
    });
  }
  return [...merged.values()].sort(compareCandidates);
}

/** Whether a source that names this work speaks for the title: it names that book, or its series as a whole. */
function isNamedBy(work: WorkRef, title: StoreTitle): boolean {
  if (sameWork(work, title)) return true;
  const authors = new Set(title.authors.map(authorToken).filter(Boolean));
  if (!work.authors.some((author) => authors.has(authorToken(author)))) return false;
  const series = seriesToken(work.title);
  return series !== '' && title.series.some(({ name }) => seriesToken(name) === series);
}

function unbacked(): Pick<Candidate, 'named' | 'wins' | 'nominations' | 'bodies' | 'lists'> {
  return { named: [], wins: new Set(), nominations: new Set(), bodies: new Set(), lists: new Set() };
}

function both(a: Set<string>, b: Set<string>): Set<string> {
  return new Set([...a, ...b]);
}

function compareCandidates(a: Candidate, b: Candidate): number {
  const mentions = ({ bodies, lists }: Candidate) => bodies.size + lists.size;
  return b.wins.size - a.wins.size || mentions(b) - mentions(a) || b.newest - a.newest || (a.key < b.key ? -1 : 1);
}

class Groups {
  readonly all: Group[] = [];
  private readonly byAuthor = new Map<string, Group[]>();
  private readonly byVariant = new Map<string, Group | null>();

  /** Null for what is not a book to offer: a box set, a dramatization, a study guide, or one without an author. */
  find({ title, authors }: WorkRef, audibleId: string | null | undefined): Group | null {
    const variant = JSON.stringify([title, authors]);
    let group = this.byVariant.get(variant);
    if (group === undefined) {
      group = this.groupOf({ title, authors });
      this.byVariant.set(variant, group);
    }
    if (group && !group.audibleId && audibleId) group.audibleId = audibleId;
    return group;
  }

  private groupOf(work: WorkRef): Group | null {
    const tokens = [...new Set(work.authors.map(authorToken).filter(Boolean))];
    if (!tokens.length || !work.title.trim() || isOtherEdition({ title: work.title, subtitle: null }) || COMPANION_TITLE_PATTERN.test(work.title)) {
      return null;
    }
    // A bare title can match two numbered volumes, so a work must match every title already in the group.
    const near = tokens.flatMap((token) => this.byAuthor.get(token) ?? []);
    let group = near.find(({ variants }) => variants.every((variant) => sameWork(variant, work)));
    if (!group) {
      group = {
        key: '',
        work,
        named: [],
        audibleId: null,
        wins: new Set(),
        nominations: new Set(),
        bodies: new Set(),
        lists: new Set(),
        newest: 0,
        variants: [],
      };
      this.all.push(group);
    }
    group.variants.push(work);
    for (const token of tokens) {
      const known = this.byAuthor.get(token) ?? [];
      if (!known.includes(group)) this.byAuthor.set(token, [...known, group]);
    }
    return group;
  }
}

/** The shortest title stands for the work whatever order its sources come in, so a new award year does not move its key. */
function candidateOf({ variants, ...group }: Group): Candidate {
  const [work] = variants
    .map((variant) => ({ variant, key: workKey(variant) }))
    .sort((a, b) => a.variant.title.length - b.variant.title.length || (a.key < b.key ? -1 : 1));
  return {
    ...group,
    key: work.key,
    work: work.variant,
    named: [work.variant],
    nominations: new Set([...group.nominations].filter((given) => !group.wins.has(given))),
  };
}
