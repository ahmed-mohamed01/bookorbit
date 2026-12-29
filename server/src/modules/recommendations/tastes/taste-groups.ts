import type { Likeness } from './book-match';
import type { RecordKind } from '../pipeline/book-record';
import { JOIN, JOIN_NEW, NEAREST, SECOND, SECOND_ON_SUBJECT, TRAIL, TRAIL_FROM_BOOKS } from './taste-constants';

/** A `total` of -Infinity keeps two books out of one taste for good. */
export type PairLikeness = Pick<Likeness, 'total' | 'moodless' | 'subject'>;

/** What grouping needs of a liked book. */
export interface GroupBook {
  key: string;
  verdict: number;
  weight: number;
  top: boolean;
  kind?: RecordKind;
}

export interface TasteGroup<T extends GroupBook> {
  /** The books that make the taste, nearest to the rest first. */
  core: T[];
  /** Books of another taste, or of none, that are as near to this one as its own. */
  also: T[];
  strength: number;
  /** Which saved taste it is, by number. Null for a new one. */
  from: number | null;
  /** By book key: the mean likeness to its nearest core books, 0 for a book alone. */
  nearness: Map<string, number>;
}

export interface TasteGroups<T extends GroupBook> {
  /** Strongest first. */
  tastes: TasteGroup<T>[];
  /** Books in no taste. */
  alone: T[];
  /** Books that are in no taste's core. */
  homeless: T[];
}

/** A saved taste to start from, by book key. */
export interface HeldTaste {
  core: readonly string[];
  also: readonly string[];
  /** Core books already found to belong here, which stay while what is known of them stays the same. */
  settled: ReadonlySet<string>;
}

/** Of a book's likeness to others: the mean of the highest few, or null for none. */
export function nearnessOf(likeness: readonly number[]): number | null {
  return meanOf([...likeness].sort((a, b) => b - a).slice(0, NEAREST));
}

export function lowerQuartile(values: readonly number[]): number | null {
  return [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 4)] ?? null;
}

/** As near as a book of another kind is, in standard scores: a number that can be saved. */
const FAR = -9;

/** A likeness for every pair, by book number. NaN where a part of it is not known. */
type Pairs = readonly Float64Array[];

interface PairTables {
  totals: Pairs;
  moodless: Pairs;
  subjects: Pairs;
}

/** A taste by book number, while it is worked out. */
interface Draft {
  core: number[];
  from: number | null;
  /** Of the taste itself, without the other kind of book it may hold. */
  own: number[];
  /** Books that left it, so they may not come back. */
  left: ReadonlySet<number>;
  /** Books that had a second place here. */
  before: ReadonlySet<number>;
}

/**
 * Joins the two most alike groups, by the average over their pairs, until none are alike enough. Then the books that
 * trail their group leave it, and any book near enough to another taste joins that one too. `likenessOf` must give the
 * same both ways round.
 */
export function groupTastes<T extends GroupBook>(books: readonly T[], likenessOf: (a: T, b: T) => PairLikeness): TasteGroups<T> {
  const tables = tablesOf(books, likenessOf);
  return finished(books, newTastes(books, [...books.keys()], tables, JOIN), tables);
}

/**
 * The reader's saved tastes with what has changed since: a taste keeps its books, so records that arrive do not reshuffle
 * the rest. `passedOver` holds the books an earlier build found no home for; they wait for a new book to join them, or a
 * taste would change on every build.
 */
export function carryTastes<T extends GroupBook>(
  books: readonly T[],
  held: readonly HeldTaste[],
  passedOver: ReadonlySet<string>,
  likenessOf: (a: T, b: T) => PairLikeness,
): TasteGroups<T> {
  const tables = tablesOf(books, likenessOf);
  const numbers = new Map(books.map(({ key }, book) => [key, book]));
  // Two saved volumes of one series may now be one book.
  const known = (keys: readonly string[]) => [...new Set(keys)].flatMap((key) => numbers.get(key) ?? []);

  const placed = new Set<number>();
  const left = new Set<number>();
  const aside = new Map<number, Draft>();
  const tastes: Draft[] = [];
  for (const [from, { core, also, settled }] of held.entries()) {
    const start = known(core).filter((book) => !placed.has(book));
    if (!start.length) continue;
    const kind = kindOfMost(start.map((book) => books[book].kind));
    const own = start.filter((book) => !kind || (books[book].kind ?? kind) === kind);
    const staying = new Set(withoutTrailing(own, tables.totals, tables.subjects));
    const stays = own.filter((book) => settled.has(books[book].key) || staying.has(book));
    const gone = new Set(own.filter((book) => !stays.includes(book)));
    const taste: Draft = { from, core: stays, own: stays, left: gone, before: new Set(known(also)) };
    tastes.push(taste);
    for (const book of stays) placed.add(book);
    for (const book of gone) left.add(book);
    for (const book of start) if (!own.includes(book)) aside.set(book, taste);
  }

  const free = () => [...books.keys()].filter((book) => !placed.has(book));
  const homes = tastes.map((taste) => ({ taste, core: taste.core, joins: joinsToo(taste.core, tables) }));
  for (const book of free()) {
    if (left.has(book) || passedOver.has(books[book].key)) continue;
    let nearest = -Infinity;
    let home: Draft | undefined;
    for (const { taste, core, joins } of homes) {
      const nearness = near(book, core, tables.totals) ?? -Infinity;
      if (nearness > nearest && joins(book)) [nearest, home] = [nearness, taste];
    }
    if (!home) continue;
    home.core = home.own = [...home.core, book];
    placed.add(book);
  }

  for (const taste of newTastes(books, free(), tables, JOIN_NEW)) {
    // One book of another kind is no reason to break up a taste, and books passed over together before still are.
    if (taste.core.length === 1 && aside.has(taste.core[0])) continue;
    if (taste.core.every((book) => passedOver.has(books[book].key))) continue;
    tastes.push(taste);
    for (const book of taste.core) placed.add(book);
  }
  for (const [book, taste] of aside) {
    if (placed.has(book)) continue;
    taste.core = [...taste.core, book];
    placed.add(book);
  }
  return finished(books, tastes, tables);
}

function tablesOf<T extends GroupBook>(books: readonly T[], likenessOf: (a: T, b: T) => PairLikeness): PairTables {
  const table = () => books.map(() => new Float64Array(books.length));
  const [totals, moodless, subjects] = [table(), table(), table()];
  for (let a = 0; a < books.length; a++) {
    for (let b = a + 1; b < books.length; b++) {
      const pair = likenessOf(books[a], books[b]);
      totals[a][b] = totals[b][a] = pair.total ?? 0;
      moodless[a][b] = moodless[b][a] = pair.moodless ?? NaN;
      subjects[a][b] = subjects[b][a] = pair.subject ?? NaN;
    }
  }
  return { totals, moodless, subjects };
}

function newTastes(books: readonly GroupBook[], among: readonly number[], { totals, subjects }: PairTables, join: number): Draft[] {
  const pairs = among.map((a) => Float64Array.from(among, (b) => totals[a][b]));
  return joined(pairs, join)
    .map((group) => group.map((index) => among[index]))
    .map((group) => ({ group, core: withoutTrailing(group, totals, subjects) }))
    .filter(({ core }) => core.length > 1 || (core.length === 1 && books[core[0]].top))
    .map(({ group, core }) => ({ from: null, core, own: core, left: new Set(group.filter((book) => !core.includes(book))), before: new Set() }));
}

/** The tastes with their second places, strongest first. */
function finished<T extends GroupBook>(books: readonly T[], drafts: readonly Draft[], tables: PairTables): TasteGroups<T> {
  const { totals } = tables;
  const found = drafts
    .map(({ core, own, left, before, from }) => {
      const joins = joinsToo(own, tables);
      const stays = (book: number) => before.has(book) && (near(book, own, totals) ?? 0) >= SECOND;
      const inCore = new Set(core);
      const also = own.length > 1 ? [...books.keys()].filter((book) => !inCore.has(book) && !left.has(book) && (joins(book) || stays(book))) : [];
      const nearness = new Map([...core, ...also].map((book) => [book, Math.max(near(book, own, totals) ?? 0, FAR)]));
      const byNearness = (a: number, b: number) => nearness.get(b)! - nearness.get(a)! || a - b;
      return {
        core: [...core].sort(byNearness),
        also: also.sort(byNearness),
        from,
        nearness,
        strength: core.reduce((sum, book) => sum + books[book].verdict * books[book].weight, 0),
      };
    })
    .sort((a, b) => b.strength - a.strength);
  const inCore = new Set(found.flatMap(({ core }) => core));
  const placed = new Set(found.flatMap(({ core, also }) => [...core, ...also]));
  return {
    tastes: found.map(({ core, also, nearness, ...taste }) => ({
      ...taste,
      core: core.map((book) => books[book]),
      also: also.map((book) => books[book]),
      nearness: new Map([...nearness].map(([book, value]) => [books[book].key, value])),
    })),
    alone: books.filter((_, book) => !placed.has(book)),
    homeless: books.filter((_, book) => !inCore.has(book)),
  };
}

/** Fiction when there are as many of each, and undefined when no book's kind is known. */
function kindOfMost(kinds: readonly (RecordKind | undefined)[]): RecordKind | undefined {
  const count = (kind: RecordKind) => kinds.filter((other) => other === kind).length;
  const [fiction, nonfiction] = [count('fiction'), count('nonfiction')];
  return fiction || nonfiction ? (nonfiction > fiction ? 'nonfiction' : 'fiction') : undefined;
}

/** The group without the books that are both less alike and further off its subject than its usual book. */
function withoutTrailing(group: number[], totals: Pairs, subjects: Pairs): number[] {
  if (group.length < TRAIL_FROM_BOOKS) return group;
  const behind = (values: (number | null)[]) => {
    const usual = median(values.filter((value) => value !== null));
    // A subject that is not known does not count against a book.
    return values.map((value) => (value === null || usual === null ? 0 : usual - value));
  };
  const nearness = behind(group.map((book) => near(book, group, totals)));
  const subject = behind(group.map((book) => meanOf(others(book, group, subjects))));
  return group.filter((_, i) => nearness[i] + subject[i] < TRAIL);
}

/** Whether a book of another taste, or of none, belongs to this one as well. */
function joinsToo(core: readonly number[], { totals, moodless, subjects }: PairTables): (book: number) => boolean {
  const quartile = (pairs: Pairs) => lowerQuartile(core.map((book) => near(book, core, pairs)).filter((value) => value !== null));
  const bar = Math.max(SECOND, quartile(totals) ?? SECOND);
  const moodlessBar = Math.max(SECOND, quartile(moodless) ?? SECOND);
  const subjectBar = quartile(subjects) ?? -Infinity;
  return (book) => {
    if (core.some((other) => totals[book][other] === -Infinity)) return false;
    const total = near(book, core, totals) ?? 0;
    if (total >= bar) return true;
    return (
      total >= SECOND * SECOND_ON_SUBJECT &&
      (near(book, core, moodless) ?? -Infinity) >= moodlessBar &&
      (near(book, core, subjects) ?? Infinity) >= subjectBar
    );
  };
}

function others(book: number, core: readonly number[], pairs: Pairs): number[] {
  return core.filter((other) => other !== book && !Number.isNaN(pairs[book][other])).map((other) => pairs[book][other]);
}

function near(book: number, core: readonly number[], pairs: Pairs): number | null {
  return nearnessOf(others(book, core, pairs));
}

function meanOf(values: readonly number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function median(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length ? (sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2) : null;
}

function joined(pairs: readonly Float64Array[], join: number): number[][] {
  const groups = pairs.map((_, book) => [book]);
  // The sum over the pairs of two groups, so joining adds two rows and no average is worked out from its books again.
  const totals = pairs.map((row) => Float64Array.from(row));
  const open = [...groups.keys()];
  for (;;) {
    let best = -Infinity;
    let first = -1;
    let second = -1;
    for (let i = 0; i < open.length; i++) {
      for (let j = i + 1; j < open.length; j++) {
        const [a, b] = [open[i], open[j]];
        const average = totals[a][b] / (groups[a].length * groups[b].length);
        if (average > best) [best, first, second] = [average, a, b];
      }
    }
    if (!(best >= join)) return open.map((group) => groups[group]);
    groups[first].push(...groups[second]);
    for (const other of open) {
      totals[first][other] += totals[second][other];
      totals[other][first] = totals[first][other];
    }
    open.splice(open.indexOf(second), 1);
  }
}
